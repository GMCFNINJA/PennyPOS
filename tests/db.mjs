// Postgres real em memória (PGlite) com o mínimo do ambiente Supabase: papéis, auth.users e auth.uid().
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const dir = new URL('../supabase/migrations/', import.meta.url);
export const uuid = () => randomUUID();

export async function createDb() {
  const pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth to anon, authenticated, service_role;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, password text);
  `);
  await pg.exec(`
    create or replace function auth.uid() returns uuid language sql stable as
      $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    grant usage on schema public to anon, authenticated, service_role;
    -- Privilégios por defeito (permissivos) dos projetos Supabase: as migrações têm de os retirar.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  `);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    try { await pg.exec(readFileSync(new URL(f, dir), 'utf8')); } catch (e) { throw new Error(`${f}: ${e.message} ${e.where ?? ''} pos=${e.position ?? ''}`); }
  }

  // Cada chamada corre numa transação com o papel e o JWT indicados, como no PostgREST.
  const as = (user, role = user ? 'authenticated' : 'anon') => ({
    query: (sql, params = []) => pg.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [user ? JSON.stringify({ sub: user, role }) : '']);
      await tx.exec(`set local role ${role}`);
      return (await tx.query(sql, params)).rows;
    }),
    async rpc(fn, args = {}) {
      const k = Object.keys(args);
      const v = k.map((n) => (args[n] !== null && typeof args[n] === 'object' && !(Array.isArray(args[n]) && typeof args[n][0] === 'string') ? JSON.stringify(args[n]) : args[n]));
      const rows = await this.query(`select public.${fn}(${k.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, v);
      return rows[0]?.r;
    },
  });
  const addUser = async (email) => (await pg.query('insert into auth.users (email) values ($1) returning id', [email])).rows[0].id;
  return { pg, as, addUser, admin: (sql, p) => pg.query(sql, p).then((r) => r.rows) };
}

// Restaurante de teste com um ADM3 e um ADM2.
export async function createRestaurant(db, name = 'Tasca') {
  const boss = await db.addUser(`${uuid()}@teste.pt`);
  const b = db.as(boss);
  await b.rpc('create_restaurant', { p: { name, admin_name: 'Rita', timezone: 'Europe/Lisbon', rooms: [
    { name: 'Sala', tables: [{ name: 'Mesa 1' }, { name: 'Mesa 2' }, { name: 'Mesa 3' }] },
    { name: 'Takeaway', tables: [{ name: 'TA 1', kind: 'takeaway' }] }] } });
  const wmail = `${uuid()}@teste.pt`; const wu = await db.addUser(wmail);
  await db.as(null, 'service_role').rpc('service_staff_add', { p_actor: boss, p_user: wu, p_email: wmail, p_name: 'Zé', p_role: 'ADM2' });
  const w = db.as(wu);
  const floor = await b.rpc('load_floor');
  const cat = await b.rpc('load_catalog');
  const table = Object.fromEntries(floor.tables.map((t) => [t.name, t.id]));
  const category = Object.fromEntries(cat.categories.map((c) => [c.name, c.id]));
  const product = async (p) => {
    const id = await b.rpc('save_product', { p: { category_id: category.Carnes, kitchen: false, options: { sections: null, groups: [] }, ...p } });
    return { id, unit: p.price_cents };
  };
  // Abre a mesa e guarda itens: [[produto, qtd, extra], ...]
  const order = async (who, tableId, items, session = uuid(), batch = uuid()) => {
    await who.rpc('open_table', { p_table: tableId, p_session: session });
    return who.rpc('save_order', { p_table: tableId, p_session: session, p_batch: batch, p_items: items.map(([p, qty = 1, x = {}]) => ({ id: uuid(), product_id: p.id, qty, unit_cents: p.unit, ...x })) })
      .catch(async (e) => { await who.rpc('release_lock', { p_table: tableId, p_session: session }); throw e; });
  };
  return { boss: b, bossId: boss, waiter: w, waiterId: wu, table, category, product, order, catalog: cat };
}

export const code = (hint) => (e) => { if (e.hint !== hint) throw new Error(`esperava ${hint}, obtive ${e.hint}: ${e.message}`); return true; };
