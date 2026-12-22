// Dashboard: relatórios e exportação.
import { rpc } from './api.js';
import { h, fill, btn, action, field, input, seg, showError, empty } from './ui.js';
import { state } from './session.js';
import { eur, localDay, addDays } from './util.js';
import { toCsv, toXlsx, download } from './export.js';
import { stat } from './dashboard.js';
import { STATUS } from './account.js';

const svg = (tag, attrs, ...kids) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.append(...kids); return e; };
const dm = (d) => d.split('-').reverse().slice(0, 2).join('/');

// Barras agrupadas: vendido e recebido, na mesma escala.
function seriesChart(s, hourly) {
  const W = 760; const H = 240; const L = 62; const B = 26; const T = 10; const max = Math.max(...s.flatMap((x) => [x.sold_cents, x.received_cents]), 100);
  const pow = 10 ** Math.floor(Math.log10(max / 4)); const step = [1, 2, 2.5, 5, 10].map((k) => k * pow).find((k) => k * 4 >= max); const top = step * 4; const y = (v) => T + (H - T - B) * (1 - Math.max(v, 0) / top); const slot = (W - L) / s.length; const w = Math.min(Math.max((slot - 4) / 2, 1), 22);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Evolução das vendas e dos recebimentos. Os valores estão na tabela abaixo.' }); const tip = h('div', { class: 'tip', hidden: true }); const every = Math.ceil(s.length / 12);
  for (let i = 0; i <= 4; i++) { const v = step * i; g.append(svg('line', { x1: L, x2: W, y1: y(v), y2: y(v), class: i ? 'grid' : 'axis' }), svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, `${(v / 100).toLocaleString('pt-PT')} €`)); }
  const bar = (x, v, c) => { const t = y(v); const hh = y(0) - t; if (hh <= 0) return null; const r = Math.min(4, w / 2, hh); return svg('path', { class: c, d: `M${x} ${y(0)}V${t + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y(0)}z` }); };
  s.forEach((p, i) => { const cx = L + slot * (i + 0.5); const name = hourly ? p.at : dm(p.at); const zone = svg('rect', { x: L + slot * i, y: T, width: slot, height: H - T - B, class: 'zone' });
    zone.addEventListener('pointerenter', () => { tip.hidden = false; fill(tip, h('strong', null, name), h('span', null, h('i', { class: 'k1' }), `Vendido ${eur(p.sold_cents)}`), h('span', null, h('i', { class: 'k2' }), `Recebido ${eur(p.received_cents)}`)); tip.style.left = `${Math.min(Math.max((cx / W) * 100, 12), 88)}%`; }); zone.addEventListener('pointerleave', () => { tip.hidden = true; });
    g.append(zone, ...[bar(cx - w - 1, p.sold_cents, 'b1'), bar(cx + 1, p.received_cents, 'b2')].filter(Boolean)); if (i % every === 0) g.append(svg('text', { x: cx, y: H - 8, 'text-anchor': 'middle' }, name)); });
  return h('figure', { class: 'chart' }, h('figcaption', null, h('span', null, h('i', { class: 'k1' }), 'Vendido'), h('span', null, h('i', { class: 'k2' }), 'Recebido')), h('div', { class: 'plot' }, g, tip));
}
const bars = (rows) => { const max = Math.max(...rows.map((r) => r.cents), 1); return h('ul', { class: 'hbars' }, rows.map((r) => h('li', null, h('span', null, r.name), h('span', { class: 'track' }, h('i', { style: `width:${(r.cents / max) * 100}%` })), h('span', { class: 'num' }, eur(r.cents))))); };
const table = (rows) => h('table', null, h('thead', null, h('tr', null, rows[0].map((x, i) => h('th', { class: typeof rows[1]?.[i] === 'number' ? 'num' : '' }, x)))), h('tbody', null, rows.slice(1).map((r) => h('tr', null, r.map((x) => h('td', { class: typeof x === 'number' ? 'num' : '' }, typeof x === 'number' ? x.toLocaleString('pt-PT', { minimumFractionDigits: Number.isInteger(x) ? 0 : 2 }) : x ?? ''))))));
const E = (c) => c / 100;

const KIND = { physical: 'Mesa', takeaway: 'Takeaway' };
const COLUMNS = { // ordem e cabeçalhos dos ficheiros exportados
  contas: { numero: 'Conta', mesa: 'Mesa', tipo: 'Tipo', estado: 'Estado', aberta_em: 'Aberta em', finalizada_em: 'Finalizada em', bruto: 'Subtotal (€)', desconto: 'Desconto (€)', total: 'Total (€)', pago: 'Pago (€)', saldo: 'Em dívida (€)', junta_a_conta: 'Junta à conta' },
  itens: { conta: 'Conta', ordem: 'Ordem', data: 'Data', produto: 'Produto', categoria: 'Categoria', quantidade: 'Quantidade', cancelada: 'Quantidade cancelada', preco_original: 'Preço original (€)', preco_unitario: 'Preço unitário (€)', subtotal: 'Subtotal (€)', personalizacoes: 'Personalizações', notas: 'Notas' },
  pagamentos: { conta: 'Conta', data: 'Data', tipo: 'Tipo', metodo: 'Método', montante: 'Montante (€)', saldo_apos: 'Saldo após (€)', id: 'Identificador' },
  produtos: { produto: 'Produto', categoria: 'Categoria', preco: 'Preço (€)', cozinha: 'Cozinha', imagem: 'Imagem' },
};

export async function reportsPage(el) {
  const today = localDay(state.restaurant.timezone); let mode = 'day'; const from = input({ type: 'date', value: today, max: today }); const to = input({ type: 'date', value: today }); const out = h('div', { class: 'stack' }); let r;
  const set = (k) => { mode = k; if (k === 'custom') { custom.hidden = false; return; } custom.hidden = true; const wd = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; from.value = k === 'day' ? today : k === 'week' ? addDays(today, -wd) : `${today.slice(0, 8)}01`; to.value = today; run(); };
  const custom = h('div', { class: 'row', hidden: true }, field('De', from), field('Até', to), action('Ver relatório', () => load(), 'primary'));
  const rows = () => ({
    Resumo: [['Indicador', 'Valor'], ['Período', `${from.value} a ${to.value}`], ['Total vendido (€)', E(r.sold_cents)], ['Pagamentos registados (€)', E(r.received_cents)], ['Dinheiro (€)', E(r.cash_cents)], ['Cartão (€)', E(r.card_cents)], ['Devoluções (€)', E(r.refund_cents)], ['Em dívida (€)', E(r.outstanding_cents)], ['Contas', r.accounts], ['Contas abertas', r.accounts_open], ['Contas finalizadas', r.accounts_finalized], ['Pagamentos parciais', r.partial_count], ['Pagamentos parciais (€)', E(r.partial_cents)], ['Descontos (€)', E(r.discount_cents)], ['Itens cancelados', r.cancelled_count], ['Itens cancelados (€)', E(r.cancelled_cents)], ['Alterações de preço', r.price_change_count], ['Efeito das alterações de preço (€)', E(r.price_change_cents)]],
    Produtos: [['Produto', 'Categoria', 'Quantidade', 'Valor antes de descontos (€)'], ...r.products.map((p) => [p.name, p.category, p.qty, E(p.cents)])], Categorias: [['Categoria', 'Quantidade', 'Valor antes de descontos (€)'], ...r.categories.map((c) => [c.name, c.qty, E(c.cents)])], Evolução: [[r.hourly ? 'Hora' : 'Data', 'Vendido (€)', 'Recebido (€)'], ...r.series.map((s) => [s.at, E(s.sold_cents), E(s.received_cents)])],
  });
  const file = () => `pennypos-relatorio-${from.value}-${to.value}`;
  const exportAll = async (csv) => { const d = await rpc('export_data', { p_from: from.value, p_to: to.value }); const sheets = Object.entries(d).map(([name, list]) => { const cols = Object.entries(COLUMNS[name]); return { name: name[0].toUpperCase() + name.slice(1), rows: [cols.map(([, l]) => l), ...list.map((x) => cols.map(([k]) => (k === 'estado' ? STATUS[x[k]] : k === 'tipo' ? KIND[x[k]] ?? x[k] : x[k])))] }; }); if (csv) sheets.forEach((s) => download(`pennypos-${s.name.toLowerCase()}-${from.value}-${to.value}.csv`, toCsv(s.rows))); else download(`pennypos-dados-${from.value}-${to.value}.xlsx`, toXlsx(sheets)); };
  const load = async () => {
    r = await rpc('report', { p_from: from.value, p_to: to.value }); const t = rows();
    fill(out, h('div', { class: 'stats' }, stat('Total vendido', eur(r.sold_cents), `${r.accounts} conta(s): ${r.accounts_open} aberta(s), ${r.accounts_finalized} finalizada(s)`), stat('Pagamentos registados', eur(r.received_cents), r.refund_cents ? `Já sem ${eur(r.refund_cents)} devolvidos` : 'Pela data do pagamento'), stat('Em dívida', eur(r.outstanding_cents)), stat('Dinheiro', eur(r.cash_cents)), stat('Cartão', eur(r.card_cents)), stat('Pagamentos parciais', r.partial_count, eur(r.partial_cents)), stat('Descontos', eur(r.discount_cents), `${r.discount_count} conta(s)`), stat('Cancelamentos', r.cancelled_count, eur(r.cancelled_cents)), stat('Alterações de preço', r.price_change_count, eur(r.price_change_cents))),
      h('p', { class: 'muted' }, 'Vendas, descontos e dívida referem-se às contas abertas no período. Os pagamentos contam pela data em que foram registados.'),
      h('div', { class: 'bar' }, btn('Relatório em Excel', () => download(`${file()}.xlsx`, toXlsx(Object.entries(rows()).map(([name, x]) => ({ name, rows: x }))))), btn('Relatório em CSV', () => download(`${file()}.csv`, toCsv(Object.entries(rows()).flatMap(([n, x]) => [[n], ...x, []])))), action('Dados completos em Excel', () => exportAll(false)), action('Dados completos em CSV', () => exportAll(true))),
      h('h2', null, 'Evolução'), seriesChart(r.series, r.hourly), h('details', null, h('summary', null, 'Ver valores em tabela'), table(t.Evolução)),
      h('h2', null, 'Categorias'), r.categories.length ? bars(r.categories) : empty('Sem vendas neste período.'), h('h2', null, 'Produtos mais vendidos'), r.products.length ? table(t.Produtos) : empty('Sem vendas neste período.'));
  };
  const run = () => load().catch(showError);
  fill(el, h('div', { class: 'bar' }, seg([['day', 'Hoje'], ['week', 'Esta semana'], ['month', 'Este mês'], ['custom', 'Intervalo']], mode, set, 'Período'), custom), out); await load();
}
