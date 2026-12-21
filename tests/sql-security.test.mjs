import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createRestaurant, uuid, code } from './db.mjs';

let db, A, B;
after(() => db.pg.close());
before(async () => { db = await createDb(); A = await createRestaurant(db, 'A'); B = await createRestaurant(db, 'B'); });

test('criação do restaurante é idempotente e transacional', async () => {
  const r = await A.boss.rpc('create_restaurant', { p: { name: 'Outro', rooms: [] } });
  assert.equal(r.already_existed, true);
  const u = await db.addUser('falha@t.pt');
  await assert.rejects(db.as(u).rpc('create_restaurant', { p: { name: 'X', rooms: [{ name: 'S', tables: [] }] } }), code('INVALID'));
  assert.equal((await db.admin(`select count(*)::int n from restaurants where name='X'`))[0].n, 0);
  assert.equal((await db.as(u).rpc('bootstrap')).needs_setup, true);
});

test('anónimo não acede a nada além das funções de dispositivo', async () => {
  const anon = db.as(null);
  await assert.rejects(anon.rpc('load_floor'), /permission denied/);
  await assert.rejects(anon.query('select * from accounts'), /permission denied/);
  await assert.rejects(anon.rpc('device_staff', { p_token: 'errado' }), code('DEVICE_REVOKED'));
});

test('nenhuma função pública ficou exposta por engano', async () => {
  const rows = await db.admin(`select p.proname n, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u
    from pg_proc p where pronamespace = 'public'::regnamespace`);
  assert.deepEqual(rows.filter((r) => r.a).map((r) => r.n).sort(), ['bridge_poll', 'bridge_report', 'device_staff', 'pair_device']);
  assert.deepEqual(rows.filter((r) => !r.u).map((r) => r.n).sort(), ['service_staff_add', 'service_staff_check', 'service_staff_password_changed']);
  const app = await db.admin(`select p.proname n from pg_proc p where pronamespace = 'app'::regnamespace and has_function_privilege('authenticated', p.oid, 'execute')`);
  assert.deepEqual(app.map((r) => r.n).sort(), ['can', 'my_restaurant']);
  const noRls = await db.admin(`select relname from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity`);
  assert.deepEqual(noRls, []);
});

test('utilizador autenticado não escreve diretamente em nenhuma tabela', async () => {
  const w = await db.admin(`select table_name, privilege_type from information_schema.role_table_grants where grantee in ('anon','authenticated') and table_schema='public' and privilege_type <> 'SELECT'`);
  assert.deepEqual(w, []);
  await assert.rejects(A.boss.query(`update products set price_cents = 1`), /permission denied/);
  await assert.rejects(A.boss.query(`select token_hash from devices`), /permission denied/);
});

test('isolamento entre restaurantes (RLS e funções)', async () => {
  const p = await A.product({ name: 'Bife', price_cents: 1000 });
  const o = await A.order(A.boss, A.table['Mesa 1'], [[p]]);
  assert.equal((await A.boss.query('select * from accounts')).length, 1);
  for (const t of ['accounts', 'order_items', 'payments', 'print_jobs', 'products', 'rooms', 'dining_tables', 'categories', 'edit_locks']) {
    const own = (await db.admin(`select restaurant_id from restaurants r join lateral (select r.id restaurant_id) x on true where name='B'`))[0].restaurant_id;
    const rows = await B.boss.query(`select restaurant_id from ${t}`);
    assert.ok(rows.every((r) => r.restaurant_id === own), t);
  }
  const s = uuid();
  const it = (await A.boss.rpc('get_account', { p_account: o.account_id })).items[0].id;
  await assert.rejects(B.boss.rpc('get_account', { p_account: o.account_id }), code('NOT_FOUND'));
  await assert.rejects(B.boss.rpc('open_table', { p_table: A.table['Mesa 1'], p_session: s }), code('NOT_FOUND'));
  await assert.rejects(B.boss.rpc('cancel_item', { p_id: uuid(), p_item: it, p_qty: 1, p_reason: '', p_session: s }), code('NOT_FOUND'));
  await assert.rejects(B.boss.rpc('register_payment', { p_id: uuid(), p_account: o.account_id, p_method: 'cash', p_mode: 'total', p_amount_cents: 1000, p_items: null, p_session: s }), code('NOT_FOUND'));
  await assert.rejects(B.boss.rpc('move_account', { p_account: o.account_id, p_table: B.table['Mesa 1'], p_merge: true, p_session: s }), code('NOT_FOUND'));
  await assert.rejects(A.boss.rpc('move_account', { p_account: o.account_id, p_table: B.table['Mesa 1'], p_merge: true, p_session: s }), code('NOT_FOUND'));
  await assert.rejects(B.boss.rpc('save_product', { p: { id: p.id, category_id: B.category.Carnes, name: 'x', price_cents: 1, options: {} } }), code('NOT_FOUND'));
  await assert.rejects(B.boss.rpc('retry_print', { p_job: uuid() }), code('NOT_FOUND'));
  await assert.rejects(B.order(B.boss, B.table['Mesa 1'], [[p]]), code('PRODUCT_GONE'));
  await assert.rejects(B.boss.rpc('get_document', { p_account: o.account_id }), code('NOT_FOUND'));
  await B.boss.rpc('delete_product', { p_id: p.id });
  assert.equal((await A.boss.query('select id from products where id=$1', [p.id])).length, 1);
});

test('ADM2 atende mas não gere', async () => {
  const p = await A.product({ name: 'Sopa', price_cents: 200 });
  const s = uuid();
  const o = await A.order(A.waiter, A.table['Mesa 2'], [[p]], s);
  const item = (await A.waiter.rpc('get_account', { p_account: o.account_id })).items[0].id;
  const no = code('FORBIDDEN');
  const calls = {
    register_payment: { p_id: uuid(), p_account: o.account_id, p_method: 'cash', p_mode: 'total', p_amount_cents: 200, p_items: null, p_session: s },
    register_refund: { p_id: uuid(), p_account: o.account_id, p_method: 'cash', p_amount_cents: 1, p_session: s },
    finalize_account: { p_account: o.account_id, p_session: s }, change_item_price: { p_id: uuid(), p_item: item, p_unit_cents: 1, p_reason: '', p_session: s },
    cancel_item: { p_id: uuid(), p_item: item, p_qty: 1, p_reason: '', p_session: s }, move_account: { p_account: o.account_id, p_table: A.table['Mesa 3'], p_merge: false, p_session: s },
    set_discount: { p_account: o.account_id, p_cents: 1, p_reason: '', p_session: s }, save_product: { p: { name: 'x', options: {}, category_id: uuid(), price_cents: 1 } }, delete_product: { p_id: p.id },
    save_category: { p_id: null, p_name: 'z' }, save_room: { p_id: null, p_name: 'z' }, list_staff: {}, save_role_permissions: { p_role: 'ADM2', p_permissions: ['payments.register'] },
    load_printers: {}, save_printers: { p: [] }, list_history: { p: {} }, report: { p_from: '2026-01-01', p_to: '2026-01-01' }, export_data: { p_from: '2026-01-01', p_to: '2026-01-01' },
    register_device: { p_name: 'x' }, create_pairing_code: { p_kind: 'pos' }, save_restaurant: { p: {} }, list_devices: {}, sync_ola_catalog: { p_items: [] }, apply_reference_prices: { p_products: [p.id] },
  };
  for (const [fn, args] of Object.entries(calls)) await assert.rejects(A.waiter.rpc(fn, args), no, fn);
  await assert.rejects(A.waiter.rpc('service_staff_add', { p_actor: A.bossId, p_user: uuid(), p_email: 'a', p_name: 'a', p_role: 'ADM3' }), /permission denied/);
  await assert.rejects(db.as(null, 'service_role').rpc('service_staff_add', { p_actor: A.waiterId, p_user: uuid(), p_email: 'a', p_name: 'a', p_role: 'ADM3' }), no);
  await assert.rejects(db.as(null, 'service_role').rpc('service_staff_check', { p_actor: B.bossId, p_employee: (await A.boss.rpc('list_staff')).staff[0].id }), code('NOT_FOUND'));
});

test('permissões configuráveis dentro dos limites; inativos perdem o acesso', async () => {
  const staff = (await A.boss.rpc('list_staff')).staff; const ze = staff.find((s) => s.name === 'Zé'); const rita = staff.find((s) => s.name === 'Rita');
  await A.boss.rpc('save_role_permissions', { p_role: 'ADM2', p_permissions: ['accounts.view', 'history.view', 'staff.manage'] });
  assert.deepEqual((await A.waiter.rpc('bootstrap')).permissions, ['service.use', 'accounts.view', 'history.view']);
  await A.boss.rpc('save_employee', { p_id: ze.id, p_name: 'Zé', p_role: 'ADM2', p_active: true, p_overrides: { 'history.view': false, 'items.price': true, 'staff.manage': true } });
  assert.deepEqual((await A.waiter.rpc('bootstrap')).permissions, ['service.use', 'accounts.view', 'items.price']);
  await assert.rejects(A.boss.rpc('save_employee', { p_id: rita.id, p_name: 'Rita', p_role: 'ADM2', p_active: true, p_overrides: {} }), code('LAST_ADMIN'));
  await A.boss.rpc('save_employee', { p_id: ze.id, p_name: 'Zé', p_role: 'ADM2', p_active: false, p_overrides: {} });
  await assert.rejects(A.waiter.rpc('load_floor'), code('NOT_AUTHENTICATED'));
  assert.equal((await A.waiter.query('select * from products')).length, 0);
  await A.boss.rpc('save_employee', { p_id: ze.id, p_name: 'Zé', p_role: 'ADM2', p_active: true, p_overrides: {} });
});

test('associação de dispositivos', async () => {
  const c = await A.boss.rpc('create_pairing_code', { p_kind: 'pos' });
  const d = await db.as(null).rpc('pair_device', { p_code: c.code.toLowerCase(), p_name: 'Telemóvel' });
  await assert.rejects(db.as(null).rpc('pair_device', { p_code: c.code, p_name: 'x' }), code('INVALID_CODE'));
  const s = await db.as(null).rpc('device_staff', { p_token: d.token });
  assert.deepEqual(s.staff.map((x) => x.name), ['Rita', 'Zé']);
  await assert.rejects(db.as(null).rpc('bridge_poll', { p_token: d.token }), code('DEVICE_REVOKED'));
  const dev = (await A.boss.rpc('list_devices')).find((x) => x.name === 'Telemóvel');
  await B.boss.rpc('revoke_device', { p_id: dev.id });
  await db.as(null).rpc('device_staff', { p_token: d.token });
  await A.boss.rpc('revoke_device', { p_id: dev.id });
  await assert.rejects(db.as(null).rpc('device_staff', { p_token: d.token }), code('DEVICE_REVOKED'));
});
