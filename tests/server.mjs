// Servidor local de testes: serve a aplicação e imita Auth, PostgREST (rpc) e a Edge Function
// sobre o SQL verdadeiro. Não imita o Realtime: aí a aplicação usa a reconciliação periódica.
//   node server.mjs   → http://127.0.0.1:5173 (dados em memória, perdem-se ao fechar)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createDb } from './db.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

export async function startServer(port = 0) {
  const db = await createDb(); const drops = []; const sigs = {};
  for (const r of await db.admin(`select proname, proargnames, (select array_agg(format_type(t, null) order by n) from unnest(proargtypes) with ordinality x(t, n)) types from pg_proc where pronamespace = 'public'::regnamespace`)) sigs[r.proname] = (r.types ?? []).map((t, i) => [r.proargnames[i], t]);
  const session = (u) => { const exp = Math.floor(Date.now() / 1000) + 3600; return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: u.id, role: 'authenticated', exp })}.c2ln`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: randomUUID(), user: { id: u.id, email: u.email, aud: 'authenticated', identities: [{}] } }; };
  const sub = (req) => { try { return JSON.parse(Buffer.from((req.headers.authorization ?? '').split('.')[1], 'base64url')).sub; } catch { return null; } };
  const addUser = async (email, password) => (await db.admin('insert into auth.users (email, password) values ($1, $2) returning id, email', [email, password]))[0];
  const rpc = async (user, role, fn, body) => {
    const args = sigs[fn].filter(([n]) => n in body); // como o PostgREST: os tipos vêm da assinatura
    const rows = await db.as(user, role).query(`select public.${fn}(${args.map(([n]) => `${n} => x.${n}`).join(', ')}) as r ${args.length ? `from jsonb_to_record($1) as x(${args.map(([n, t]) => `${n} ${t}`).join(', ')})` : ''}`, args.length ? [JSON.stringify(body)] : []);
    return rows[0].r;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'); const chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks).toString();
    const send = (status, body, type = 'application/json') => { res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }); res.end(type === 'application/json' && body !== undefined ? JSON.stringify(body) : body); };
    try {
      const p = url.pathname;
      if (p === '/auth/v1/health') return send(200, {});
      if (p === '/auth/v1/logout') return send(204);
      if (p === '/auth/v1/signup') { const b = JSON.parse(raw); if ((await db.admin('select 1 from auth.users where email=$1', [b.email])).length) return send(422, { code: 'user_already_exists', msg: 'exists' }); return send(200, session(await addUser(b.email, b.password))); }
      if (p === '/auth/v1/token') { const b = JSON.parse(raw); const [u] = await db.admin('select id, email from auth.users where email=$1 and password=$2', [b.email, b.password]); return u ? send(200, session(u)) : send(400, { code: 'invalid_credentials', msg: 'Invalid login credentials' }); }
      if (p.startsWith('/rest/v1/rpc/')) {
        const fn = p.slice(13); const user = sub(req); const drop = drops.findIndex((d) => d.fn === fn); const d = drop >= 0 ? drops.splice(drop, 1)[0] : null;
        if (d?.when === 'before') return send(502, { message: 'gateway' });
        if (!sigs[fn]) return send(404, { code: 'PGRST202', message: 'not found' });
        let r; try { r = await rpc(user, user ? 'authenticated' : 'anon', fn, raw ? JSON.parse(raw) : {}); } catch (e) { return send(e.code === '42501' ? 403 : 400, { code: e.code, message: e.message, hint: e.hint ?? null, details: null }); }
        if (d) { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 999 }); res.write('{'); setTimeout(() => res.destroy(), 50); return undefined; } // gravou, mas a resposta perdeu-se a meio
        return r === '' ? send(204) : send(200, r);
      }
      if (p === '/functions/v1/staff') { // mesma sequência de supabase/functions/staff/index.ts
        const b = JSON.parse(raw); const actor = sub(req);
        try {
          if (b.action === 'create') { await rpc(null, 'service_role', 'service_staff_check', { p_actor: actor }); const u = await addUser(`staff-${randomUUID()}@pennypos.invalid`, b.password); return send(200, { id: await rpc(null, 'service_role', 'service_staff_add', { p_actor: actor, p_user: u.id, p_email: u.email, p_name: b.name, p_role: b.role }) }); }
          const t = await rpc(null, 'service_role', 'service_staff_check', { p_actor: actor, p_employee: b.employee_id }); await db.admin('update auth.users set password=$1 where id=$2', [b.password, t]); return send(200, { ok: true });
        } catch (e) { return send(403, { error: e.message }); }
      }
      const file = normalize(join(root, p === '/' ? 'index.html' : decodeURIComponent(p))); if (!file.startsWith(normalize(root))) return send(403);
      let body = await readFile(file);
      if (p === '/js/config.js') body = body.toString().replace(/SUPABASE_URL = '[^']+'/, `SUPABASE_URL = 'http://${req.headers.host}'`);
      return send(200, body, MIME[extname(file)] ?? 'application/octet-stream');
    } catch (e) { return send(e.code === 'ENOENT' ? 404 : 500, { message: e.message }); }
  });
  server.on('upgrade', (_, s) => s.destroy());
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  return { url: `http://127.0.0.1:${server.address().port}`, db, addUser, drop: (fn, when) => drops.push({ fn, when }), close: async () => { server.closeAllConnections(); server.close(); await db.pg.close(); } };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log((await startServer(5173)).url);
