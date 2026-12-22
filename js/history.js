// Dashboard: histórico cronológico com filtros combináveis.
import { rpc } from './api.js';
import { h, fill, btn, action, field, input, money, select, showError, empty } from './ui.js';
import { state, can } from './session.js';
import { eur, parseEur, fmtDay, fmtTime } from './util.js';
import { openAccount, STATUS } from './account.js';

const TYPES = { account_opened: 'Abertura de conta', order: 'Pedido', payment: 'Pagamento', refund: 'Devolução', account_finalized: 'Finalização', cancellation: 'Cancelamento', price_change: 'Alteração de preço', discount: 'Desconto', transfer: 'Transferência', merge: 'Junção de contas', document: 'Documento', reprint: 'Reimpressão', print_retry: 'Nova tentativa de impressão', settings: 'Configuração' };
const PAGE = 50; const label = (k) => k[0].toUpperCase() + k.slice(1);

function details(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
  if (Array.isArray(v)) return v.length ? h('ul', null, v.map((x) => h('li', null, typeof x === 'object' ? Object.values(x).flat().filter((y) => y !== null && y !== '').join(' · ') : x))) : null;
  if (typeof v === 'object') return h('dl', null, Object.entries(v).flatMap(([k, x]) => { const d = details(x); return d === null ? [] : [h('dt', null, label(k)), h('dd', null, d)]; }));
  return String(v);
}

export async function historyPage(el) {
  const tz = state.restaurant.timezone; const feed = h('div', { class: 'feed' }); let rows = [];
  const f = { from: input({ type: 'date' }), to: input({ type: 'date' }), time_from: input({ type: 'time' }), time_to: input({ type: 'time' }), min: money(), max: money(), type: select([['', 'Todos'], ...Object.entries(TYPES)]), account_state: select([['', 'Todos'], ['open', 'Aberta'], ['finalized', 'Finalizada']]), payment: select([['', 'Todos'], ['total', 'Que liquidam a conta'], ['partial', 'Parciais']]), sort: select([['at_desc', 'Mais recente primeiro'], ['at_asc', 'Mais antigo primeiro'], ['amount_desc', 'Valor mais alto'], ['amount_asc', 'Valor mais baixo']]) };
  const query = () => ({ from: f.from.value, to: f.to.value, time_from: f.time_from.value, time_to: f.time_to.value, min_cents: parseEur(f.min.value), max_cents: parseEur(f.max.value), types: f.type.value ? [f.type.value] : [], account_state: f.account_state.value, payment: f.payment.value, sort: f.sort.value, limit: PAGE });
  const more = action('Carregar mais', () => load(false)); const byDate = () => f.sort.value.startsWith('at_');
  const load = async (reset = true) => {
    const next = await rpc('list_history', { p: { ...query(), offset: reset ? 0 : rows.length } }); rows = reset ? next : rows.concat(next); more.hidden = next.length < PAGE; let day = null;
    fill(feed, ...(rows.length ? rows.flatMap((e) => { const d = fmtDay(e.at, tz); const head = byDate() && d !== day ? [h('h3', null, d)] : []; day = d;
      return [...head, h('details', { class: `ev e-${e.type}` }, h('summary', null, h('time', { class: 'num', dateTime: e.at }, byDate() ? fmtTime(e.at, tz) : `${d}, ${fmtTime(e.at, tz)}`), h('span', { class: 'ev-type' }, TYPES[e.type] ?? e.type), h('span', { class: 'ev-sum' }, e.summary), h('span', { class: 'num' }, e.amount_cents === null ? '' : eur(e.amount_cents))),
        h('div', { class: 'ev-body' }, h('p', null, `Por ${e.employee_name ?? 'sistema'}${e.account_number ? ` — conta n.º ${e.account_number} (${STATUS[e.account_status].toLowerCase()})` : ''}`), details(e.details), e.account_id && can('accounts.view') && btn('Abrir conta', () => openAccount(e.account_id, { readonly: true }))))]; }) : [empty('Nenhum registo corresponde aos filtros.')]));
  };
  const run = () => load().catch(showError); Object.values(f).forEach((x) => x.addEventListener('change', run));
  fill(el, h('details', { class: 'card filters' }, h('summary', null, 'Filtros e ordenação'), h('div', { class: 'filter-grid' }, field('De', f.from), field('Até', f.to), field('Hora inicial', f.time_from), field('Hora final', f.time_to), field('Valor mínimo (€)', f.min), field('Valor máximo (€)', f.max), field('Operação', f.type), field('Estado da conta', f.account_state), field('Pagamentos', f.payment), field('Ordenar por', f.sort)), btn('Limpar filtros', () => { Object.values(f).forEach((x) => { x.value = x.tagName === 'SELECT' ? x.options[0].value : ''; }); run(); }, 'link')), feed, more);
  await load();
}
