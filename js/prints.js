// Documentos de conta no ecrã e acompanhamento dos trabalhos de impressão.
import { rpc, on } from './api.js';
import { h, fill, btn, action, modal, showError, loading, empty, toast } from './ui.js';
import { state, can } from './session.js';
import { eur, uuid, fmtDay, fmtTime } from './util.js';

const METHOD = { cash: 'Dinheiro', card: 'Cartão' };
export const JOB_STATUS = { created: 'Criado, sem impressora configurada', queued: 'Na fila', repeated: 'Reimpressão na fila', sent: 'Enviado à impressora (sem confirmação)', confirmed: 'Impressão confirmada pela impressora', failed: 'Falhou' };
const KIND = { kitchen: 'Talão de cozinha', cancellation: 'Talão de cancelamento', document: 'Documento de conta', test: 'Teste' };

export function renderDocument(d) {
  const r = d.restaurant; const row = (a, b, cls = '') => h('div', { class: `r ${cls}` }, h('span', null, a), h('span', { class: 'num' }, b));
  return h('article', { class: 'receipt' },
    r.logo_url && h('img', { class: 'r-logo', src: r.logo_url, alt: '', onerror: (e) => e.target.remove() }), h('h3', null, r.name), h('p', { class: 'c' }, 'Gerido por PennyPOS'), [r.nif && `NIF: ${r.nif}`, r.phone, r.email, r.address].filter(Boolean).map((x) => h('p', { class: 'c' }, x)),
    h('p', { class: 'doc-title' }, d.title), row(d.place, `Conta n.º ${d.number}`), row(d.date, d.time), d.customer_nif && row('NIF do cliente', d.customer_nif), h('hr'),
    d.items.map((i) => h('div', { class: 'r-item' }, h('strong', null, i.name), i.notes && h('p', { class: 'note' }, i.notes), i.options.map((o) => h('p', { class: 'opt' }, o)), row(`${i.qty} × ${eur(i.unit_cents)}`, eur(i.subtotal_cents)))), h('hr'),
    d.discount_cents > 0 && [row('Subtotal', eur(d.gross_cents)), row('Desconto', eur(-d.discount_cents))], row('Total', eur(d.total_cents), 'big'),
    d.payment && [h('hr'), row(`${d.payment.kind === 'refund' ? 'Devolução' : 'Este pagamento'} (${METHOD[d.payment.method]})`, eur(d.payment.amount_cents), 'b'), h('p', null, d.payment.time), (d.payment.items ?? []).map((i) => row(`${i.qty} × ${i.name}`, eur(i.amount_cents)))],
    d.payments.length > 0 && [h('hr'), d.payments.map((p) => row(`${p.time} ${p.kind === 'refund' ? 'Devolução ' : ''}${METHOD[p.method]}`, eur(p.kind === 'refund' ? -p.amount_cents : p.amount_cents)))],
    row('Pago', eur(d.paid_cents)), row('Saldo pendente', eur(d.balance_cents), 'b'), h('hr'), h('p', { class: 'c' }, 'Documento sem valor fiscal'), h('p', { class: 'c' }, `PennyPOS v${d.version}`));
}

export async function showDocument(account, payment = null) {
  let d; try { d = await rpc('get_document', { p_account: account, p_payment: payment }); } catch (e) { showError(e); return; }
  const id = uuid(); const doc = renderDocument(d);
  modal('Documento', doc, { cls: 'doc', actions: [
    btn('Imprimir neste dispositivo', () => { fill(document.querySelector('#print'), doc.cloneNode(true)); print(); }),
    action('Imprimir no balcão', async () => { const j = await rpc('print_document', { p_id: id, p_account: account, p_payment: payment }); toast(j.status === 'created' ? 'Não há impressora de balcão configurada. O documento ficou registado em «Impressões».' : `Documento: ${JOB_STATUS[j.status].toLowerCase()}.`, j.status === 'created' ? 'warn' : 'info'); }, 'primary')] });
}

export function printPanel() {
  const list = h('ul', { class: 'jobs' }, loading()); const tz = state.restaurant.timezone;
  const load = async () => {
    let jobs; try { jobs = await rpc('list_print_jobs'); } catch (e) { showError(e); return; }
    fill(list, ...(jobs.length ? jobs.map((j) => {
      const again = ['sent', 'confirmed'].includes(j.status); const waiting = ['queued', 'repeated'].includes(j.status); const late = waiting && Date.now() - Date.parse(j.updated_at) > 30000;
      return h('li', { class: `job j-${late ? 'failed' : j.status}` }, h('div', null, h('strong', null, `${KIND[j.kind]}${j.payload.place ? ` — ${j.payload.place}` : ''}`), h('span', null, `${fmtDay(j.created_at, tz)}, ${fmtTime(j.created_at, tz)}`),
        h('span', { class: 'js' }, late ? 'Na fila há mais de 30 segundos. A ponte de impressão está ligada?' : JOB_STATUS[j.status]), j.last_error && h('span', { class: 'js' }, j.last_error),
        ['kitchen', 'cancellation'].includes(j.kind) && h('details', null, h('summary', null, 'Ver talão'), j.payload.items.map((i) => h('p', null, `${i.qty} × ${i.name}`, i.notes && h('em', null, ` — ${i.notes}`), i.options.map((o) => h('small', null, ` · ${o}`)))))),
        !waiting && (!again || can('print.reprint')) && action(again ? 'Reimprimir' : 'Tentar novamente', async () => { await rpc('retry_print', { p_job: j.id }); toast('Talão colocado na fila.', 'ok'); await load(); }));
    }) : [empty('Ainda não há trabalhos de impressão.')]));
  };
  const off = on('sync', load); modal('Impressões', list, { wide: true, onclose: off }); load();
}
