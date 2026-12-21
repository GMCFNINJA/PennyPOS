import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createRestaurant, uuid, code } from './db.mjs';

let db, A, B, ref;
after(() => db.pg.close());
before(async () => {
  db = await createDb(); A = await createRestaurant(db, 'A'); B = await createRestaurant(db, 'B');
  ref = await db.admin(`select ref_key as key, name, price_cents, image_url from catalog_reference order by position`);
});

const catalog = async (r) => (await r.boss.rpc('load_catalog')).products;

test('catálogo Olá: 26 produtos, sem duplicar ao repetir', async () => {
  assert.equal(ref.length, 26);
  assert.equal((await catalog(A)).length, 26);
  const r = await A.boss.rpc('sync_ola_catalog', { p_items: ref });
  assert.deepEqual([r.added, r.updated, r.price_differences.length], [0, 0, 0]);
  assert.equal((await catalog(A)).length, 26);
});

test('preços por restaurante e preservação dos personalizados', async () => {
  const p = (await catalog(A)).find((x) => x.name === 'Fizz'); const gone = (await catalog(A)).find((x) => x.name === 'Rol');
  await A.boss.rpc('save_product', { p: { ...p, price_cents: 199 } });
  await A.boss.rpc('delete_product', { p_id: gone.id });
  assert.equal((await catalog(B)).find((x) => x.name === 'Fizz').price_cents, 150);
  const next = ref.map((x) => (x.name === 'Fizz' ? { ...x, price_cents: 170, name: 'Fizz Limão' } : x)).concat({ key: 'novo.jpg', name: 'Novo', price_cents: 300, image_url: null });
  const r = await A.boss.rpc('sync_ola_catalog', { p_items: next });
  assert.equal(r.added, 1); assert.equal(r.updated, 1);
  assert.deepEqual(r.price_differences.map((d) => [d.name, d.price_cents, d.ref_price_cents]), [['Fizz Limão', 199, 170]]);
  const after = await catalog(A);
  assert.equal(after.find((x) => x.id === p.id).price_cents, 199);
  assert.ok(!after.some((x) => x.name === 'Rol'), 'produto apagado não reaparece');
  assert.equal(await A.boss.rpc('apply_reference_prices', { p_products: [p.id] }), 1);
  assert.equal((await catalog(A)).find((x) => x.id === p.id).price_cents, 170);
  await assert.rejects(A.boss.rpc('sync_ola_catalog', { p_items: [{ key: 'x' }] }), code('INVALID'));
});

test('categorias: criar, ordenar, apagar só vazias', async () => {
  const id = await A.boss.rpc('save_category', { p_id: null, p_name: 'Sobremesas' });
  await assert.rejects(A.boss.rpc('save_category', { p_id: null, p_name: 'sobremesas' }), code('DUPLICATE'));
  await assert.rejects(A.boss.rpc('delete_category', { p_id: A.category['Olá'] }), code('NOT_EMPTY'));
  await A.boss.rpc('order_categories', { p_ids: [id, A.category['Olá']] });
  await A.boss.rpc('delete_category', { p_id: id });
  assert.ok(!(await A.boss.rpc('load_catalog')).categories.some((c) => c.id === id));
});

const flavours = { id: 'g1', name: 'Sabor', scope: 'section', min: 1, max: 1, repeat: false, options: [{ id: 'mo', name: 'Morango', price_cents: 0 }, { id: 'pi', name: 'Pistácio', price_cents: 50 }] };
const extras = { id: 'g2', name: 'Extras', scope: 'product', min: 0, max: 3, repeat: true, options: [{ id: 'ch', name: 'Chantilly', price_cents: 30 }] };

test('gelados com uma, duas e três bolas; opções obrigatórias, repetição e limites', async () => {
  const p = await A.product({ name: 'Gelado', price_cents: 200, options: { sections: { label: 'Bola', prices: [0, 100, 180] }, groups: [flavours, extras] } });
  const go = (sel, unit) => A.order(A.boss, A.table['Mesa 1'], [[{ id: p.id, unit }, 1, { selections: sel, notes: '  ' }]]);
  const c = (section, option, group = 'g1', qty = 1) => ({ group, section, option, qty });
  await go({ sections: 1, choices: [c(1, 'mo')] }, 200);
  await go({ sections: 2, choices: [c(1, 'mo'), c(2, 'pi')] }, 350);
  const o = await go({ sections: 3, choices: [c(1, 'pi'), c(2, 'pi'), c(3, 'mo'), c(0, 'ch', 'g2', 2)] }, 540);
  const items = (await A.boss.rpc('get_account', { p_account: o.account_id })).items;
  assert.deepEqual(items.map((i) => i.unit_cents), [200, 350, 540]);
  assert.equal(items[0].notes, null);
  assert.deepEqual(items[2].options.map((l) => `${l.section ?? ''}|${l.option}|${l.qty}`), ['|3|1', '|Chantilly|2', 'Bola 1|Pistácio|1', 'Bola 2|Pistácio|1', 'Bola 3|Morango|1']);
  const bad = code('INVALID_OPTIONS');
  await assert.rejects(go({ sections: 2, choices: [c(1, 'mo')] }, 300), bad, 'falta a segunda bola');
  await assert.rejects(go({ sections: 4, choices: [] }, 200), bad);
  await assert.rejects(go({ sections: 1, choices: [c(1, 'mo'), c(2, 'mo')] }, 200), bad, 'bola a mais');
  await assert.rejects(go({ sections: 1, choices: [c(1, 'mo', 'g1', 2)] }, 200), bad, 'não repetível');
  await assert.rejects(go({ sections: 1, choices: [c(1, 'mo'), c(0, 'ch', 'g2', 4)] }, 320), bad, 'acima do máximo');
  await assert.rejects(go({ sections: 1, choices: [c(1, 'pi')] }, 200), code('PRICE_CHANGED'));
});

test('itens guardados não mudam quando o produto muda', async () => {
  const p = await A.product({ name: 'Bitoque', price_cents: 900, kitchen: true });
  const o = await A.order(A.boss, A.table['Mesa 2'], [[p, 2, { notes: 'mal passado' }]]);
  await A.boss.rpc('save_product', { p: { id: p.id, category_id: A.category.Peixes, name: 'Outro', price_cents: 1, kitchen: false, options: {} } });
  await A.boss.rpc('delete_product', { p_id: p.id });
  const i = (await A.boss.rpc('get_account', { p_account: o.account_id })).items[0];
  assert.deepEqual([i.name, i.category_name, i.unit_cents, i.qty, i.kitchen, i.notes], ['Bitoque', 'Carnes', 900, 2, true, 'mal passado']);
});

test('configuração de personalizações inválida é recusada', async () => {
  for (const g of [{ ...flavours, scope: 'product', min: 3, max: 3 }, { ...flavours }, { ...extras, options: [] }, { ...extras, min: 4 }, { ...extras, name: '' }])
    await assert.rejects(A.product({ name: 'X', price_cents: 1, options: { sections: null, groups: [g] } }), code('INVALID'));
});

test('salas e mesas: posições, nomes e proteção de contas ativas', async () => {
  const room = await B.boss.rpc('save_room', { p_id: null, p_name: 'Esplanada' });
  const t = await B.boss.rpc('save_table', { p_id: null, p_room: room, p_name: 'E1', p_kind: 'physical' });
  await B.boss.rpc('move_tables', { p_positions: [{ id: t, x: 33.5, y: 140 }] });
  const f = (await B.boss.rpc('load_floor')).tables.find((x) => x.id === t);
  assert.deepEqual([Number(f.x), Number(f.y)], [33.5, 100]);
  const p = await B.product({ name: 'Água', price_cents: 100 });
  const s = uuid(); const o = await B.order(B.boss, t, [[p]], s);
  await assert.rejects(B.boss.rpc('delete_table', { p_id: t }), code('IN_USE'));
  await assert.rejects(B.boss.rpc('delete_room', { p_id: room }), code('IN_USE'));
  await B.boss.rpc('register_payment', { p_id: uuid(), p_account: o.account_id, p_method: 'cash', p_mode: 'total', p_amount_cents: 100, p_items: null, p_session: s });
  await B.boss.rpc('finalize_account', { p_account: o.account_id, p_session: s });
  await B.boss.rpc('delete_room', { p_id: room });
  assert.equal((await B.boss.rpc('get_account', { p_account: o.account_id })).table_name, 'E1');
});
