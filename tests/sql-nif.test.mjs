// NIF: validação, permissões, isolamento, junção de contas e conta fechada.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createRestaurant, uuid, code } from './db.mjs';

let db, A, B; const s = uuid();
before(async () => { db = await createDb(); A = await createRestaurant(db); B = await createRestaurant(db, 'Outro'); });
after(() => db.pg.close());
const set = (who, a, nif) => who.rpc('set_customer_nif', { p_account: a, p_nif: nif, p_session: s });

test('valida, normaliza e remove o NIF; respeita restaurante, sessão e anónimos', async () => {
  const x = await A.product({ name: 'X', price_cents: 100 }); const a = (await A.order(A.waiter, A.table['Mesa 1'], [[x]])).account_id;
  assert.equal((await set(A.waiter, a, 'PT 123 456 789')).customer_nif, '123456789');
  for (const bad of ['12345678', '1234567890', '123456780', '000000000', 'abc']) await assert.rejects(set(A.boss, a, bad), code('INVALID'));
  await assert.rejects(set(B.boss, a, '123456789'), code('NOT_FOUND')); await assert.rejects(set(db.as(null), a, '123456789'), (e) => e.code === '42501');
  await A.boss.rpc('open_table', { p_table: A.table['Mesa 1'], p_session: uuid() }); await assert.rejects(set(A.waiter, a, ''), code('TABLE_LOCKED')); await db.admin('update edit_locks set expires_at = now()');
  assert.equal((await set(A.waiter, a, ' ')).customer_nif, null);
});

test('juntar contas conserva o NIF; conta finalizada não muda', async () => {
  const x = await A.product({ name: 'Y', price_cents: 100 }); const a2 = (await A.order(A.boss, A.table['Mesa 2'], [[x]])).account_id, a3 = (await A.order(A.boss, A.table['Mesa 3'], [[x]])).account_id; await set(A.boss, a2, '123456789');
  await db.admin('update edit_locks set expires_at = now()'); const j = await A.boss.rpc('move_account', { p_account: a2, p_table: A.table['Mesa 3'], p_merge: true, p_session: s }); assert.equal(j.id, a3); assert.equal(j.customer_nif, '123456789');
  await A.boss.rpc('register_payment', { p_id: uuid(), p_account: a3, p_method: 'cash', p_mode: 'total', p_amount_cents: 200, p_items: null, p_session: s }); await A.boss.rpc('finalize_account', { p_account: a3, p_session: s });
  await assert.rejects(set(A.boss, a3, ''), code('ACCOUNT_CLOSED')); assert.equal((await A.boss.rpc('get_document', { p_account: a3 })).customer_nif, '123456789');
});

test('NIF do restaurante: guardado, no documento, e preservado por páginas antigas', async () => {
  const p = { name: 'Tasca', timezone: 'Europe/Lisbon', idle_minutes: 10 }; await A.boss.rpc('save_restaurant', { p: { ...p, nif: '500000000' } }); await A.boss.rpc('save_restaurant', { p });
  assert.equal((await A.boss.rpc('bootstrap')).restaurant.nif, '500000000'); await assert.rejects(A.boss.rpc('save_restaurant', { p: { ...p, nif: '500000001' } }), code('INVALID')); await assert.rejects(A.waiter.rpc('save_restaurant', { p: { ...p, nif: '' } }), code('FORBIDDEN'));
  const [a] = await db.admin(`select id from accounts where status = 'open' limit 1`); const d = await A.waiter.rpc('get_document', { p_account: a.id }); assert.equal(d.restaurant.nif, '500000000'); assert.equal(d.customer_nif, null); assert.equal(d.restaurant.name, 'Tasca'); assert.equal(d.version, '1.1.0');
});
