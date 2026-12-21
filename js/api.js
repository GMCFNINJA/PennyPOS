// Acesso ao Supabase: chamadas, erros, Realtime e deteção de ligação.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

// A sessão vive só em memória: cada abertura da aplicação exige a palavra-passe do funcionário.
export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false },
});

export class AppError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const networkError = () => new AppError('NETWORK', 'Sem resposta do servidor. O resultado da operação é desconhecido.');

export async function rpc(fn, args = {}) {
  let res;
  try { res = await sb.rpc(fn, args).abortSignal(AbortSignal.timeout(15000)); } catch { res = { error: {}, status: 0 }; }
  if (!res.error) return res.data;
  // Estado 0 ou 5xx de gateway: não se sabe se o servidor concluiu a operação.
  if (!res.status || (res.status >= 502 && res.status <= 504)) { checkConnection(); throw networkError(); }
  const { hint, message, code } = res.error;
  if (code === 'PGRST301' || code === 'PGRST303') { emit('auth-lost'); throw new AppError('NOT_AUTHENTICATED', 'A sessão expirou. Entre novamente.'); }
  if (code === 'P0001') { if (hint === 'NOT_AUTHENTICATED') emit('auth-lost'); throw new AppError(hint, message); }
  if (code === 'PGRST202') throw new AppError('NOT_INSTALLED', 'A base de dados da PennyPOS ainda não está instalada neste projeto Supabase.');
  if (code === '42501') throw new AppError('FORBIDDEN', 'Não tem permissão para esta operação.');
  console.error(fn, res.error);
  throw new AppError(code || 'ERROR', code === '23514' || code === '23502' || code === '22P02' ? 'Dados inválidos. Verifique os campos.' : `Erro do servidor: ${message}`);
}

// Edge Function "staff": única operação que precisa de privilégios de servidor.
export async function staffFunction(body) {
  const { data, error } = await sb.functions.invoke('staff', { body });
  if (!error) return data;
  if (error.context instanceof Response) {
    const j = await error.context.json().catch(() => ({}));
    throw new AppError('STAFF', j.error || (error.context.status === 404 ? 'A Edge Function «staff» ainda não foi publicada no Supabase.' : 'Não foi possível concluir a operação.'));
  }
  checkConnection();
  throw networkError();
}

// Eventos internos -------------------------------------------------------------
const bus = new EventTarget();
export const on = (name, fn) => { const l = (e) => fn(e.detail); bus.addEventListener(name, l); return () => bus.removeEventListener(name, l); };
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

// Realtime ---------------------------------------------------------------------
let channel; let poll; const pending = new Set(); let timer;
const TABLES = ['rooms', 'dining_tables', 'categories', 'products', 'edit_locks', 'accounts', 'order_items', 'payments', 'print_jobs'];
function changed(table) {
  pending.add(table); clearTimeout(timer);
  timer = setTimeout(() => { const t = new Set(pending); pending.clear(); emit('sync', t); }, 200);
}
export function startSync(restaurantId) {
  stopSync();
  channel = sb.channel(`pennypos-${restaurantId}`);
  for (const table of TABLES) channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: `restaurant_id=eq.${restaurantId}` }, () => changed(table));
  channel.subscribe((s) => { if (s === 'SUBSCRIBED') changed('accounts'); });
  // Reconciliação periódica: cobre eventos perdidos e bloqueios que expiram.
  poll = setInterval(() => { if (!document.hidden && !isOffline) changed('accounts'); }, 15000);
}
export function stopSync() { clearInterval(poll); clearTimeout(timer); pending.clear(); if (channel) sb.removeChannel(channel); channel = null; }

// Ligação ----------------------------------------------------------------------
export let isOffline = false;
let probing = null;
async function probe() {
  if (!navigator.onLine) return false;
  try { await fetch(`${SUPABASE_URL}/auth/v1/health`, { headers: { apikey: SUPABASE_KEY }, cache: 'no-store', signal: AbortSignal.timeout(6000) }); return true; } catch { return false; }
}
export function checkConnection() {
  probing ??= (async () => {
    let ok = await probe();
    if (!ok && !isOffline) { isOffline = true; emit('offline'); }
    while (!ok) { await new Promise((r) => setTimeout(r, 2500)); ok = await probe(); }
    if (isOffline) { isOffline = false; emit('online'); }
  })().finally(() => { probing = null; });
  return probing;
}
addEventListener('offline', checkConnection);
addEventListener('online', checkConnection);
