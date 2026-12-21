import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createRestaurant, uuid, code } from './db.mjs';

let db, A, bife, agua, bridge;
after(() => db.pg.close());
before(async () => {
  db = await createDb(); A = await createRestaurant(db);
  bife = await A.product({ name: 'Bife', price_cents: 1000, kitchen: true }); agua = await A.product({ name: 'Água', price_cents: 150 });
});
const acc = (id) => A.boss.rpc('get_account', { p_account: id });
const jobs = () => A.boss.rpc('list_print_jobs');
const state = async (name) => (await A.boss.rpc('load_floor')).tables.find((t) => t.name === name);
const pay = (account, amount, x = {}) => A.boss.rpc('register_payment', { p_id: uuid(), p_account: account, p_method: 'cash', p_mode: 'amount', p_amount_cents: amount, p_items: null, p_session: uuid(), ...x });

test('bloqueio exclusivo: impede, renova, liberta e expira', async () => {
  const t = A.table['Mesa 3'], s1 = uuid(), s2 = uuid();
  await A.waiter.rpc('open_table', { p_table: t, p_session: s1 });
  await assert.rejects(A.boss.rpc('open_table', { p_table: t, p_session: s2 }), code('TABLE_LOCKED'));
  assert.equal((await state('Mesa 3')).lock.employee_name, 'Zé');
  assert.equal((await state('Mesa 3')).account, null, 'bloquear não ocupa a mesa');
  assert.equal(await A.waiter.rpc('renew_lock', { p_table: t, p_session: s1 }), true);
  assert.equal(await A.boss.rpc('renew_lock', { p_table: t, p_session: s1 }), false, 'outro funcionário não renova');
  await A.waiter.rpc('release_lock', { p_table: t, p_session: s1 });
  await A.boss.rpc('open_table', { p_table: t, p_session: s2 });
  await db.admin(`update edit_locks set expires_at = now() - interval '1 second' where table_id = $1`, [t]);
  await A.waiter.rpc('open_table', { p_table: t, p_session: s1 });
  await assert.rejects(A.boss.rpc('save_order', { p_table: t, p_session: s2, p_batch: uuid(), p_items: [{ id: uuid(), product_id: agua.id, qty: 1, unit_cents: 150 }] }), code('TABLE_LOCKED'));
  await A.waiter.rpc('release_lock', { p_table: t, p_session: s1 });
});

test('pedido: ordem, talão único só com cozinha, sem preços, repetição segura', async () => {
  const s = uuid(), batch = uuid(), t = A.table['Mesa 1'];
  const items = [[bife, 1, { notes: 'sem sal' }], [agua, 2], [bife]].map(([p, qty = 1, x]) => ({ id: uuid(), product_id: p.id, qty, unit_cents: p.unit, ...x }));
  const args = { p_table: t, p_session: s, p_batch: batch, p_items: items };
  await A.waiter.rpc('open_table', { p_table: t, p_session: s });
  const r1 = await A.waiter.rpc('save_order', args); const r2 = await A.waiter.rpc('save_order', args);
  assert.equal(r1.duplicate, false); assert.equal(r2.duplicate, true); assert.equal(r1.account_id, r2.account_id);
  const a = await acc(r1.account_id);
  assert.deepEqual(a.items.map((i) => i.id), items.map((i) => i.id)); assert.equal(a.total_cents, 2300);
  const j = await jobs(); assert.equal(j.length, 1); assert.equal(j[0].status, 'created', 'sem impressora não diz que está na fila');
  assert.deepEqual(j[0].payload.items.map((i) => [i.name, i.notes]), [['Bife', 'sem sal'], ['Bife', null]]);
  assert.match(j[0].payload.time, /^\d\d:\d\d:\d\d$/); assert.ok(!/cents|preço|price|logo/i.test(JSON.stringify(j[0].payload)));
  await A.order(A.waiter, t, [[agua]]); assert.equal((await jobs()).length, 1, 'só balcão: sem talão');
  await A.order(A.waiter, t, [[bife]]); assert.equal((await jobs())[0].payload.items.length, 1, 'só os novos itens');
  assert.equal((await A.boss.rpc('operation_status', { p_id: batch })).item_ids.length, 3);
  assert.equal(await A.boss.rpc('operation_status', { p_id: uuid() }), null);
  assert.equal((await state('Mesa 1')).account.status, 'open'); assert.equal((await state('Mesa 1')).lock, null);
});

test('pedido inválido não deixa rasto', async () => {
  await assert.rejects(A.order(A.waiter, A.table['Mesa 2'], [[agua], [{ id: uuid(), unit: 1 }]]), code('PRODUCT_GONE'));
  await assert.rejects(A.order(A.waiter, A.table['Mesa 2'], [[agua, 0]]), code('INVALID'));
  assert.equal((await state('Mesa 2')).account, null);
});

test('pagamentos parciais, idempotência, itens, desconto e finalização', async () => {
  const s = uuid(); const o = await A.order(A.boss, A.table['Mesa 2'], [[bife, 2], [agua], [bife]], s); const id = o.account_id;
  const it = (await acc(id)).items;
  await A.boss.rpc('set_discount', { p_account: id, p_cents: 100, p_reason: 'amigo', p_session: s });
  const pid = uuid(); const once = { p_id: pid, p_method: 'cash' };
  const p1 = await pay(id, 500, once), p2 = await pay(id, 500, once);
  assert.equal(p2.duplicate, true); assert.equal(p1.account.paid_cents, 500); assert.equal(p2.account.payments.length, 1);
  await assert.rejects(pay(id, 600, once), code('CONFLICT'));
  assert.equal((await state('Mesa 2')).account.status, 'partial');
  await assert.rejects(A.boss.rpc('finalize_account', { p_account: id, p_session: s }), code('BALANCE_PENDING'));
  await assert.rejects(pay(id, 99999), code('EXCEEDS_BALANCE')); await assert.rejects(pay(id, 0), code('INVALID')); await assert.rejects(pay(id, 5, { p_method: 'mbway' }), code('INVALID'));
  // Total 3050 (3150 - 100). Itens não consecutivos: 1 Bife de 2 + último Bife.
  const v = Math.round(1000 * 3050 / 3150) * 2; const sel = [{ id: it[0].id, qty: 1 }, { id: it[2].id, qty: 1 }];
  await assert.rejects(pay(id, v + 1, { p_mode: 'items', p_items: sel }), code('BALANCE_CHANGED'));
  const r = await pay(id, v, { p_mode: 'items', p_items: sel, p_method: 'card' });
  assert.deepEqual(r.account.items.map((i) => Number(i.paid_qty)), [1, 0, 1]);
  await assert.rejects(pay(id, 100, { p_mode: 'items', p_items: [{ id: it[2].id, qty: 1 }] }), code('ITEM_ALREADY_PAID'));
  await assert.rejects(pay(id, 100, { p_mode: 'items', p_items: [{ id: it[1].id, qty: 1 }, { id: it[1].id, qty: 1 }] }), code('INVALID'));
  const rest = 3050 - 500 - v;
  await assert.rejects(pay(id, rest - 1, { p_mode: 'total' }), code('BALANCE_CHANGED'));
  const last = await pay(id, rest, { p_mode: 'items', p_items: [{ id: it[0].id, qty: 1 }, { id: it[1].id, qty: 1 }] });
  assert.equal(last.account.status, 'paid'); assert.equal(last.account.balance_cents, 0);
  assert.notEqual((await state('Mesa 2')).account, null, 'paga mas ocupada até finalizar');
  await A.boss.rpc('finalize_account', { p_account: id, p_session: s }); await A.boss.rpc('finalize_account', { p_account: id, p_session: s });
  assert.equal((await state('Mesa 2')).account, null);
  await assert.rejects(pay(id, 1), code('ACCOUNT_CLOSED'));
  await assert.rejects(A.boss.rpc('cancel_item', { p_id: uuid(), p_item: it[0].id, p_qty: 1, p_reason: '', p_session: s }), code('ACCOUNT_CLOSED'));
});

test('cancelamento: talão só para cozinha, quantidade parcial, original preservado, excedente devolvido', async () => {
  const s = uuid(); const o = await A.order(A.boss, A.table['Mesa 2'], [[bife, 3], [agua]], s); const it = (await acc(o.account_id)).items; const n = (await jobs()).length;
  const c = { p_id: uuid(), p_item: it[0].id, p_qty: 2, p_reason: 'engano', p_session: s };
  await A.boss.rpc('cancel_item', c); const a = await A.boss.rpc('cancel_item', c);
  assert.deepEqual([a.items[0].qty, a.items[0].cancelled_qty, a.items[0].status, a.total_cents], [3, 2, 'saved', 1150]);
  const j = await jobs(); assert.equal(j.length, n + 1); assert.equal(j[0].kind, 'cancellation'); assert.equal(j[0].payload.items[0].qty, 2);
  await assert.rejects(A.boss.rpc('cancel_item', { ...c, p_id: uuid() }), code('INVALID'));
  await pay(o.account_id, 1150);
  const b = await A.boss.rpc('cancel_item', { p_id: uuid(), p_item: it[1].id, p_qty: 1, p_reason: '', p_session: s });
  assert.equal((await jobs()).length, n + 1, 'balcão não gera talão'); assert.equal(b.balance_cents, -150); assert.equal(b.items.length, 2);
  await assert.rejects(A.boss.rpc('finalize_account', { p_account: o.account_id, p_session: s }), code('BALANCE_PENDING'));
  const rf = { p_id: uuid(), p_account: o.account_id, p_method: 'cash', p_session: s };
  await assert.rejects(A.boss.rpc('register_refund', { ...rf, p_amount_cents: 151 }), code('INVALID'));
  await A.boss.rpc('register_refund', { ...rf, p_amount_cents: 150 }); const again = await A.boss.rpc('register_refund', { ...rf, p_amount_cents: 150 });
  assert.equal(again.duplicate, true); assert.equal(again.account.balance_cents, 0);
  await A.boss.rpc('finalize_account', { p_account: o.account_id, p_session: s });
});

test('alteração de preço afeta só a venda e fica registada', async () => {
  const s = uuid(); const o = await A.order(A.boss, A.table['Mesa 2'], [[bife]], s); const it = (await acc(o.account_id)).items[0];
  const a = await A.boss.rpc('change_item_price', { p_id: uuid(), p_item: it.id, p_unit_cents: 700, p_reason: 'cortesia', p_session: s });
  assert.deepEqual([a.total_cents, a.items[0].original_unit_cents], [700, 1000]);
  assert.equal((await A.boss.rpc('load_catalog')).products.find((p) => p.id === bife.id).price_cents, 1000);
  assert.deepEqual((await db.admin('select old_unit_cents o, new_unit_cents n from price_changes where item_id=$1', [it.id])), [{ o: 1000, n: 700 }]);
  await pay(o.account_id, 700); await A.boss.rpc('finalize_account', { p_account: o.account_id, p_session: s });
});

test('transferir e juntar preserva tudo e protege mesas bloqueadas', async () => {
  const s = uuid(); const o = await A.order(A.boss, A.table['Mesa 2'], [[bife], [agua]], s); await pay(o.account_id, 300);
  await A.boss.rpc('set_discount', { p_account: o.account_id, p_cents: 50, p_reason: '', p_session: s });
  const t3 = A.table['Mesa 3'], ta = A.table['TA 1'], s2 = uuid();
  await A.waiter.rpc('open_table', { p_table: t3, p_session: s2 });
  await assert.rejects(A.boss.rpc('move_account', { p_account: o.account_id, p_table: t3, p_merge: false, p_session: s }), code('TABLE_LOCKED'));
  await A.waiter.rpc('release_lock', { p_table: t3, p_session: s2 });
  await A.boss.rpc('move_account', { p_account: o.account_id, p_table: t3, p_merge: false, p_session: s });
  assert.equal((await state('Mesa 2')).account, null); assert.equal((await state('Mesa 3')).account.id, o.account_id);
  const o2 = await A.order(A.boss, ta, [[bife, 2]]); assert.match((await jobs())[0].payload.place, /^TAKEAWAY/);
  await assert.rejects(A.boss.rpc('move_account', { p_account: o.account_id, p_table: ta, p_merge: false, p_session: s }), code('TARGET_OCCUPIED'));
  const mv = { p_account: o.account_id, p_table: ta, p_merge: true, p_session: s };
  await A.boss.rpc('move_account', mv); const m = await A.boss.rpc('move_account', mv);
  assert.equal(m.id, o2.account_id); assert.equal(m.items.length, 3); assert.equal(m.payments.length, 1);
  assert.deepEqual([m.gross_cents, m.total_cents, m.paid_cents], [3150, 3100, 300]);
  assert.deepEqual(m.items.map((i) => i.seq), [...m.items.map((i) => i.seq)].sort((x, y) => x - y));
  assert.equal((await state('Mesa 3')).account, null); assert.equal((await acc(o.account_id)).status, 'merged');
  assert.ok((await A.boss.rpc('list_print_jobs', { p_account: m.id })).length >= 2);
  await pay(m.id, 2800, { p_mode: 'total' }); await A.boss.rpc('finalize_account', { p_account: m.id, p_session: s });
});

test('impressão: fila, tentativas, falha, reimpressão e resultado desconhecido', async () => {
  await A.boss.rpc('save_printers', { p: [{ target: 'kitchen', connection: 'network', address: '10.0.0.5', columns: 42 }] });
  const c = await A.boss.rpc('create_pairing_code', { p_kind: 'bridge' }); const br = db.as(null); const { token } = await br.rpc('pair_device', { p_code: c.code, p_name: 'ponte' });
  const poll = async () => (await br.rpc('bridge_poll', { p_token: token })).jobs; const rep = (j, st, e = null) => br.rpc('bridge_report', { p_token: token, p_job: j.id, p_attempt: j.attempt, p_status: st, p_error: e });
  assert.deepEqual(await poll(), [], 'talões antigos sem impressora não saem sozinhos');
  await A.order(A.waiter, A.table['Mesa 1'], [[bife]]); let [j] = await poll(); assert.equal(j.attempt, 1); assert.deepEqual(await poll(), []);
  const st = async () => (await jobs()).find((x) => x.id === j.id).status; const total = (await db.admin('select count(*)::int n from order_items'))[0].n;
  await rep(j, 'failed', 'sem papel'); assert.equal(await st(), 'failed');
  await A.waiter.rpc('retry_print', { p_job: j.id }); await A.waiter.rpc('retry_print', { p_job: j.id });
  const old = j;[j] = await poll(); assert.equal(j.attempt, 2); assert.equal(j.reprint, false);
  await rep(old, 'confirmed'); assert.equal(await st(), 'sent', 'relatório atrasado não conta'); await rep(j, 'confirmed'); assert.equal(await st(), 'confirmed');
  await assert.rejects(A.waiter.rpc('retry_print', { p_job: j.id }), code('FORBIDDEN'));
  assert.equal(await A.boss.rpc('retry_print', { p_job: j.id }), 'repeated');[j] = await poll(); assert.equal(j.reprint, true);
  await db.admin(`update print_jobs set updated_at = now() - interval '3 minutes' where id = $1`, [j.id]); assert.deepEqual(await poll(), []); assert.equal(await st(), 'failed');
  assert.equal((await db.admin('select count(*)::int n from order_items'))[0].n, total);
  assert.equal((await db.admin('select count(*)::int n from print_attempts where job_id=$1', [j.id]))[0].n, 3);
  await assert.rejects(A.boss.rpc('test_print', { p_id: uuid(), p_target: 'counter' }), code('NO_PRINTER'));
});

test('histórico imutável mesmo para o dono da base de dados', async () => {
  for (const q of [`update events set summary='x'`, `delete from events`, `update payments set amount_cents=1`, `delete from payments`, `update order_items set name='x'`, `delete from order_items`, `update item_cancellations set qty=1`, `delete from price_changes`, `delete from accounts`, `update accounts set total_cents=0 where status='finalized'`])
    await assert.rejects(db.admin(q), (e) => ['IMMUTABLE', 'ACCOUNT_CLOSED'].includes(e.hint), q);
});
