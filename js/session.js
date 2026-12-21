// Estado da sessão, permissões, dispositivo e bloqueio por inatividade.
import { sb, rpc, startSync, stopSync, AppError } from './api.js';
import { uuid } from './util.js';

export const state = { restaurant: null, employee: null, permissions: [], login: null };
export const can = (p) => state.permissions.includes(p);
export const DASHBOARD = ['catalog.manage', 'floor.manage', 'printers.manage', 'settings.manage', 'staff.manage', 'history.view', 'reports.view'];
export const canDashboard = () => DASHBOARD.some(can);

// Identifica esta janela perante os bloqueios de mesa; sobrevive a um refrescar da página.
export const sessionId = sessionStorage.getItem('pp.session') ?? uuid();
sessionStorage.setItem('pp.session', sessionId);

export const device = {
  get token() { return localStorage.getItem('pp.device'); },
  set token(t) { if (t) localStorage.setItem('pp.device', t); else localStorage.removeItem('pp.device'); },
  get name() { return /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'Telemóvel' : /iPad|Tablet/i.test(navigator.userAgent) ? 'Tablet' : 'Computador'; },
};

export async function signIn(login, password) {
  const { error } = await sb.auth.signInWithPassword({ email: login, password });
  if (error) {
    if (!error.status || error.status >= 500) throw new AppError('NETWORK', 'Sem resposta do servidor. Verifique a ligação.');
    if (error.code === 'email_not_confirmed') throw new AppError('EMAIL', 'Confirme primeiro o email através da ligação que enviámos.');
    if (error.status === 429) throw new AppError('RATE', 'Demasiadas tentativas. Aguarde um momento.');
    throw new AppError('LOGIN', 'Palavra-passe incorreta.');
  }
}

export async function loadSession(login) {
  const b = await rpc('bootstrap');
  if (b.needs_setup) return false;
  Object.assign(state, { restaurant: b.restaurant, employee: b.employee, permissions: b.permissions, login });
  startSync(b.restaurant.id);
  return true;
}

export async function signOut() {
  stopSync(); stopIdle();
  Object.assign(state, { employee: null, permissions: [], login: null });
  await sb.auth.signOut({ scope: 'local' }).catch(() => {});
}

// Inatividade ------------------------------------------------------------------
let idleTimer; let onIdle; let last = 0;
const touch = () => { if (!onIdle || Date.now() - last < 1000) return; last = Date.now(); arm(); };
function arm() { clearTimeout(idleTimer); idleTimer = setTimeout(() => onIdle?.(), state.restaurant.idle_minutes * 60000); }
export function startIdle(fn) { onIdle = fn; last = Date.now(); arm(); }
export function stopIdle() { onIdle = null; clearTimeout(idleTimer); }
for (const e of ['pointerdown', 'keydown', 'pointermove', 'wheel']) addEventListener(e, touch, { passive: true, capture: true });
// Num portátil suspenso os temporizadores param: verifica o tempo real ao voltar.
document.addEventListener('visibilitychange', () => { if (!document.hidden && onIdle && Date.now() - last > state.restaurant.idle_minutes * 60000) onIdle(); });
