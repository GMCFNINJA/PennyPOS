import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createRestaurant, uuid } from './db.mjs';

let db, A, day, acc1;
const S = uuid();
after(() => db.pg.close());
before(async () => {
  db = await createDb(); A = await createRestaurant(db);
  day = (await db.admin(`select to_char(now() at time zone 'Europe/Lisbon','YYYY-MM-DD') d`))[0].d;
  const x = await A.product({ name: 'X', price_cents: 1000, kitchen: true }), y = await A.product({ name: 'Y', price_cents: 250, category_id: A.category.Bebidas });
  const pay = (a, m, c, mode = 'amount') => A.boss.rpc('register_payment', { p_id: uuid(), p_account: a, p_method: m, p_mode: mode, p_amount_cents: c, p_items: null, p_session: S });
  // Conta 1: 2X + 1Y = 2250, paga em três vezes e finalizada.
  acc1 = (await A.order(A.boss, A.table['Mesa 1'], [[x, 2], [y]], S)).account_id;
  await pay(acc1, 'cash', 500); await pay(acc1, 'card', 750); await pay(acc1, 'cash', 1000, 'total'); await A.boss.rpc('finalize_account', { p_account: acc1, p_session: S });
  // Conta 2 (1X, 300 pagos) junta à conta 3 (2Y, desconto 100); cancela 1Y; muda X para 900.
  const a2 = (await A.order(A.boss, A.table['Mesa 2'], [[x]], S)).account_id; await pay(a2, 'card', 300);
  const a3 = (await A.order(A.boss, A.table['Mesa 3'], [[y, 2]], S)).account_id; await A.boss.rpc('set_discount', { p_account: a3, p_cents: 100, p_reason: '', p_session: S });
  const m = await A.boss.rpc('move_account', { p_account: a2, p_table: A.table['Mesa 3'], p_merge: true, p_session: S });
  const iy = m.items.find((i) => i.name === 'Y'), ix = m.items.find((i) => i.name === 'X');
  await A.boss.rpc('cancel_item', { p_id: uuid(), p_item: iy.id, p_qty: 1, p_reason: '', p_session: S });
  await A.boss.rpc('change_item_price', { p_id: uuid(), p_item: ix.id, p_unit_cents: 900, p_reason: '', p_session: S });
});

test('relatório não duplica vendas com parciais, junções e cancelamentos', async () => {
  const r = await A.boss.rpc('report', { p_from: day, p_to: day });
  // Conta 3 final: 900 + 250 - 100 = 1050, 300 pagos.
  assert.deepEqual([r.sold_cents, r.received_cents, r.outstanding_cents], [3300, 2550, 750]);
  assert.equal(r.sold_cents, r.received_cents + r.outstanding_cents);
  assert.deepEqual([r.cash_cents, r.card_cents], [1500, 1050]);
  assert.deepEqual([r.accounts, r.accounts_open, r.accounts_finalized], [2, 1, 1]);
  assert.deepEqual([r.partial_count, r.discount_cents, r.cancelled_count, r.cancelled_cents, r.price_change_count, r.price_change_cents], [3, 100, 1, 250, 1, -100]);
  assert.deepEqual(r.products.map((p) => [p.name, p.qty, p.cents]), [['X', 3, 2900], ['Y', 2, 500]]);
  assert.equal(r.series.length, 24); assert.equal(r.series.reduce((s, x) => s + x.sold_cents, 0), 3300); assert.equal(r.series.reduce((s, x) => s + x.received_cents, 0), 2550);
  const w = await A.boss.rpc('report', { p_from: '2026-01-01', p_to: '2026-01-31' });
  assert.equal(w.series.length, 31); assert.equal(w.sold_cents, 0);
});

test('histórico: filtros combinados e ordenação', async () => {
  const h = (p) => A.boss.rpc('list_history', { p });
  assert.equal((await h({ types: ['payment'] })).length, 4);
  assert.equal((await h({ payment: 'partial' })).length, 3); assert.equal((await h({ payment: 'total' })).length, 1);
  assert.deepEqual((await h({ types: ['payment'], sort: 'amount_asc' })).map((e) => e.amount_cents), [300, 500, 750, 1000]);
  assert.deepEqual((await h({ types: ['payment'], sort: 'amount_desc', min_cents: 400, max_cents: 800 })).map((e) => e.amount_cents), [750, 500]);
  const asc = (await h({ sort: 'at_asc', from: day, to: day })).map((e) => e.id); assert.deepEqual(asc, [...asc].sort((a, b) => a - b));
  assert.equal((await h({ from: '2020-01-01', to: '2020-01-02' })).length, 0); assert.equal((await h({ time_from: '00:00', time_to: '23:59' })).length, asc.length);
  assert.ok((await h({ account_state: 'finalized' })).every((e) => e.account_status === 'finalized')); assert.ok((await h({ account_state: 'open' })).length > 0);
  assert.equal((await h({ types: ['cancellation', 'discount', 'merge', 'price_change'] })).length, 4);
  assert.equal((await h({ limit: 2, offset: 1 })).length, 2);
});

test('documentos: consulta, pagamento, resumo e impressão idempotente', async () => {
  const doc = await A.boss.rpc('get_document', { p_account: acc1 }); assert.equal(doc.title, 'RESUMO DE PAGAMENTOS'); assert.equal(doc.payments.length, 3); assert.equal(doc.balance_cents, 0);
  const p = (await A.boss.rpc('get_account', { p_account: acc1 })).payments[0];
  const d2 = await A.boss.rpc('get_document', { p_account: acc1, p_payment: p.id }); assert.equal(d2.title, 'DOCUMENTO DE PAGAMENTO'); assert.equal(d2.payment.amount_cents, 500);
  const y = await A.product({ name: 'Z', price_cents: 1 }); const a = (await A.order(A.waiter, A.table['TA 1'], [[y]])).account_id;
  const d3 = await A.waiter.rpc('get_document', { p_account: a }); assert.equal(d3.title, 'DOCUMENTO DE CONSULTA — NÃO COMPROVA PAGAMENTO'); assert.match(d3.place, /^TAKEAWAY/);
  const id = uuid(); const j1 = await A.waiter.rpc('print_document', { p_id: id, p_account: a }), j2 = await A.waiter.rpc('print_document', { p_id: id, p_account: a }); assert.equal(j1.id, j2.id);
  assert.equal((await A.boss.rpc('list_history', { p: { types: ['document'] } })).length, 1);
});

test('exportação de dados com valores numéricos', async () => {
  const x = await A.boss.rpc('export_data', { p_from: day, p_to: day });
  assert.equal(x.pagamentos.length, 4); assert.equal(Number(x.contas[0].total), 22.5); assert.equal(x.contas.find((c) => c.estado === 'merged').junta_a_conta, 3); assert.equal(x.produtos.length, 29);
});
