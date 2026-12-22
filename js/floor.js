// Modo Loja: salas e mesas. O estado é sempre calculado pelo servidor.
import { rpc, on } from './api.js';
import { h, fill, show, btn, modal, showError, appLogo, loading, empty, toast } from './ui.js';
import { state, can, canDashboard, sessionId } from './session.js';
import { eur, fmtTime } from './util.js';
import { drafts } from './drafts.js';
import { orderScreen } from './order.js';
import { openAccount } from './account.js';
import { printPanel } from './prints.js';

let room = null; let lastAlerts = 0;

export function topbar(nav, title, ...extra) {
  return h('header', { class: 'topbar' }, appLogo('sm'), h('div', { class: 'who' }, h('strong', null, title ?? state.restaurant.name), h('span', null, state.employee.name)), h('div', { class: 'top-actions' }, extra,
    btn('Bloquear', nav.lock), btn('Sair', nav.logout)));
}

export function floorScreen(nav) {
  const tabs = h('nav', { class: 'chips', 'aria-label': 'Salas' }); const map = h('div', { class: 'map' }, loading());
  const badge = h('span', { class: 'badge', hidden: true }); const printBtn = btn(['Impressões', badge], () => printPanel());
  let data;
  const draw = () => {
    if (!data.rooms.some((r) => r.id === room)) room = data.rooms[0]?.id;
    fill(tabs, ...data.rooms.map((r) => h('button', { type: 'button', 'aria-pressed': String(r.id === room), onclick: () => { room = r.id; draw(); } }, r.name)));
    const list = data.tables.filter((t) => t.room_id === room);
    fill(map, ...(list.length ? list.map(card) : [empty('Esta sala ainda não tem mesas.')]));
    badge.hidden = !data.print_alerts; badge.textContent = data.print_alerts;
    if (data.print_alerts > lastAlerts && !document.querySelector('.toast.warn')) toast('Há talões por imprimir. Abra «Impressões».', 'warn');
    lastAlerts = data.print_alerts;
  };
  const card = (t) => {
    const a = t.account; const lock = t.lock && t.lock.session_id !== sessionId ? t.lock : null; const pending = drafts.get(t.id)?.items.length;
    return h('button', { type: 'button', class: `table ${t.kind} ${a ? 'busy-t' : 'free'}`, style: `--x:${t.x}%;--y:${t.y}%`, onclick: (e) => open(t, e.currentTarget), 'data-table': t.name },
      h('strong', null, t.name), h('span', { class: 'st' }, a ? (a.status === 'paid' ? 'Paga, por finalizar' : a.status === 'partial' ? 'Pagamento parcial' : 'Ocupada') : 'Livre'),
      a && h('span', { class: 'num' }, a.total_cents === undefined ? `Desde ${fmtTime(a.opened_at, state.restaurant.timezone)}` : eur(a.total_cents - a.paid_cents)),
      lock && h('span', { class: 'tag' }, `Em edição: ${lock.employee_name}`), pending ? h('span', { class: 'tag warn' }, `${pending} por guardar`) : null);
  };
  const open = async (t, el) => {
    el.disabled = true;
    try { await orderScreen(t, nav); } catch (e) {
      el.disabled = false;
      if (e.code !== 'TABLE_LOCKED') { showError(e); return; }
      const m = modal(`${t.name} em edição`, h('p', null, e.message), { actions: [t.account && can('accounts.view') && btn('Ver conta', () => { m.close(true); openAccount(t.account.id, { onchange: load, readonly: true }); }), btn('Fechar', () => m.close(), 'primary')].filter(Boolean) });
    }
  };
  const load = async () => { try { data = await rpc('load_floor'); if (el.isConnected) draw(); } catch (e) { if (e.code !== 'NETWORK') showError(e); } };
  const off = on('sync', load);
  const el = h('main', { class: 'store' }, topbar(nav, null, printBtn, canDashboard() && btn('Dashboard', nav.dashboard)), tabs,
    h('div', { class: 'legend' }, h('span', { class: 'dot free' }), 'Livre', h('span', { class: 'dot busy-t' }), 'Ocupada'), map);
  show(el, { destroy: off, resume: load });
  load();
}
