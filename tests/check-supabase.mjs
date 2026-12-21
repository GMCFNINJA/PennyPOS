// Verificação do projeto Supabase real. Só lê e só usa a chave pública: não cria nem altera dados.
//   node check-supabase.mjs
import { readFileSync } from 'node:fs';

const conf = readFileSync(new URL('../js/config.js', import.meta.url), 'utf8');
const [U, K] = ['SUPABASE_URL', 'SUPABASE_KEY'].map((n) => conf.match(new RegExp(`${n} = '([^']+)'`))[1]);

const get = async (p, o = {}) => { const r = await fetch(U + p, { ...o, headers: { apikey: K, 'Content-Type': 'application/json', ...o.headers }, signal: AbortSignal.timeout(15000) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* texto */ } return { s: r.status, j, t }; };
const rpc = (f, b = {}) => get(`/rest/v1/rpc/${f}`, { method: 'POST', body: JSON.stringify(b) });
let bad = 0; const say = (ok, m) => { console.log(`${ok ? 'OK   ' : 'FALTA'} ${m}`); if (!ok) bad += 1; };

const [health, auth, pair, floor, tables, staff] = await Promise.all([get('/auth/v1/health'), get('/auth/v1/settings'), rpc('device_staff', { p_token: 'x' }), rpc('load_floor'),
  Promise.all(['restaurants', 'accounts', 'payments', 'employees', 'events', 'devices'].map((t) => get(`/rest/v1/${t}?select=*&limit=1`))),
  get('/functions/v1/staff', { method: 'POST', body: '{}' })]);
say(health.s === 200, 'Ligação ao projeto');
say(pair.j?.hint === 'DEVICE_REVOKED', `Migrações SQL instaladas (${pair.j?.hint ?? pair.j?.code ?? pair.s})`);
say(floor.j?.code === '42501', `Funções internas recusadas a anónimos (${floor.j?.code ?? floor.s})`);
say(tables.every((r) => r.j?.code === '42501'), `Tabelas recusadas a anónimos (${[...new Set(tables.map((r) => r.j?.code ?? r.s))].join(', ')})`);
say(staff.s === 401 && staff.j?.error === 'Sessão inválida.', `Edge Function «staff» publicada (${staff.s})`);
console.log(`INFO  Confirmação de email ${auth.j?.mailer_autoconfirm ? 'desligada' : 'ligada: exige envio de email a funcionar'}`);
process.exitCode = bad ? 1 : 0;
