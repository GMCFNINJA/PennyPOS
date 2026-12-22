// Conta: consulta, correções, desconto, pagamentos, divisão, transferência e finalização.
import { rpc, on } from './api.js';
import { h, fill, btn, action, modal, formModal, confirmBox, field, input, money, seg, select, stepper, toast, showError, loading } from './ui.js';
import { state, can, sessionId } from './session.js';
import { eur, parseEur, toInput, uuid, openQty, quoteItems, fmtTime } from './util.js';
import { showDocument } from './prints.js';

export const METHOD = { cash: 'Dinheiro', card: 'Cartão' };
export const STATUS = { open: 'Aberta', partial: 'Parcialmente paga', paid: 'Paga, por finalizar', finalized: 'Finalizada', merged: 'Junta a outra conta' };
const S = { p_session: sessionId };

export function openAccount(id, { onchange = () => {}, ongone = () => {}, readonly = false } = {}) {
  const body = h('div', { class: 'account' }, loading()); let a;
  const m = modal('Conta', body, { wide: true, onclose: () => off() });
  const apply = (next) => { a = next; draw(); onchange(a); };
  const load = async () => { try { a = await rpc('get_account', { p_account: id }); if (m.el.isConnected) draw(); } catch (e) { if (!a) m.close(); if (e.code !== 'NETWORK') showError(e); } };
  const off = on('sync', (t) => { if (t.has('accounts')) load(); });
  const gone = () => { m.close(true); off(); ongone(); };

  const draw = () => {
    const live = !readonly && ['open', 'partial', 'paid'].includes(a.status); const balance = a.balance_cents;
    m.el.querySelector('h2').textContent = `Conta n.º ${a.number} — ${a.table_name}`;
    fill(body, 
      h('ol', { class: 'cart-items' }, a.items.map((i) => { const left = i.qty - i.cancelled_qty; const paid = Number(i.paid_qty);
        return h('li', { class: i.status === 'cancelled' ? 'cancelled' : '' }, h('div', { class: 'li-main' }, h('span', { class: 'qty num' }, `${left || i.qty}×`), h('span', { class: 'li-name' }, i.name), h('span', { class: 'num' }, eur((left || i.qty) * i.unit_cents))),
          i.notes && h('p', { class: 'note' }, i.notes), i.options.map((o) => h('p', { class: 'opt' }, `${o.section ? `${o.section} - ` : ''}${o.group}: ${o.option}${o.qty > 1 ? ` x${o.qty}` : ''}`)),
          h('div', { class: 'li-foot' }, h('span', { class: 'num' }, `${eur(i.unit_cents)} / un.`), i.unit_cents !== i.original_unit_cents && h('span', { class: 'tag' }, `Original ${eur(i.original_unit_cents)}`), i.cancelled_qty > 0 && h('span', { class: 'tag' }, i.status === 'cancelled' ? 'Cancelado' : `${i.cancelled_qty} cancelado(s)`), paid > 0 && h('span', { class: 'tag ok' }, paid >= left ? 'Pago' : `${paid} pago(s)`),
            live && left > 0 && can('items.price') && btn('Preço', () => priceModal(i), 'link'), live && left > 0 && can('items.cancel') && btn('Cancelar', () => cancelModal(i), 'link danger'))); })),
      h('aside', { class: 'account-side' }, h('p', { class: `status s-${a.status}` }, STATUS[a.status]),
        h('dl', { class: 'totals' }, a.gross_cents !== a.total_cents && [h('dt', null, 'Subtotal'), h('dd', null, eur(a.gross_cents)), h('dt', null, 'Desconto'), h('dd', null, eur(a.total_cents - a.gross_cents))], h('dt', null, 'Total'), h('dd', null, eur(a.total_cents)), h('dt', null, 'Pago'), h('dd', null, eur(a.paid_cents)), h('dt', { class: 'big' }, balance < 0 ? 'A devolver' : 'Em dívida'), h('dd', { class: 'big' }, eur(Math.abs(balance)))),
        a.payments.length > 0 && h('ul', { class: 'payments' }, a.payments.map((p) => h('li', null, h('span', null, `${fmtTime(p.created_at, state.restaurant.timezone)} ${p.kind === 'refund' ? 'Devolução ' : ''}${METHOD[p.method]}`), h('span', { class: 'num' }, eur(p.kind === 'refund' ? -p.amount_cents : p.amount_cents)), btn('Documento', () => showDocument(a.id, p.id), 'link')))),
        h('div', { class: 'stack' },
          live && balance > 0 && can('payments.register') && btn('Receber pagamento', () => payModal(a, apply), 'primary big'),
          live && balance < 0 && can('payments.register') && btn('Registar devolução', refundModal, 'primary big'),
          live && balance === 0 && can('accounts.finalize') && action('Finalizar conta', async () => {
            if (!(await confirmBox('Finalizar conta', `A conta está paga (${eur(a.total_cents)}). Ao finalizar, a mesa fica livre.`, 'Finalizar', 'primary'))) return;
            await rpc('finalize_account', { p_account: a.id, ...S }); toast('Conta finalizada. A mesa está livre.', 'ok'); gone();
          }, 'primary big'),
          live ? btn(a.customer_nif ? `NIF do cliente: ${a.customer_nif}` : 'NIF do cliente', nifModal) : a.customer_nif && h('p', null, `NIF do cliente: ${a.customer_nif}`),
          btn('Mostrar ao cliente', () => showDocument(a.id)),
          live && can('discounts.apply') && btn('Desconto', discountModal), live && can('accounts.move') && btn('Transferir ou juntar', moveModal))));
  };

  const nifModal = () => { const v = input({ value: a.customer_nif ?? '', inputMode: 'numeric', maxLength: 15, autofocus: true });
    formModal('NIF do cliente', field('NIF do cliente', v, 'Aparece nos documentos desta conta. Deixe vazio para remover. Depois de finalizar a conta já não pode ser alterado.'), 'Guardar NIF', async (x) => { apply(await rpc('set_customer_nif', { p_account: a.id, p_nif: v.value, ...S })); x.close(true); toast('NIF atualizado.', 'ok'); }); };
  const cancelModal = (i) => { const op = uuid(); const left = i.qty - i.cancelled_qty; let q = left; const why = input({ maxLength: 200 });
    formModal('Cancelar item', [h('p', null, `${i.name}${i.print_job_id ? ' — já foi enviado para a cozinha: será criado um talão de cancelamento.' : ''}`), left > 1 && field('Quantidade a cancelar', stepper(left, (v) => { q = v; }, { max: left })), field('Motivo (opcional)', why)], 'Cancelar item', async (x) => { apply(await rpc('cancel_item', { p_id: op, p_item: i.id, p_qty: q, p_reason: why.value, ...S })); x.close(true); toast('Item cancelado.', 'ok'); }, { cls: 'danger' }); };
  const priceModal = (i) => { const op = uuid(); const v = money({ value: toInput(i.unit_cents), autofocus: true }); const why = input({ maxLength: 200 });
    formModal('Alterar preço', [h('p', null, `${i.name}. Só afeta esta venda; o catálogo não muda.`), field('Preço unitário (€)', v), field('Motivo (opcional)', why)], 'Alterar preço', async (x) => { const c = parseEur(v.value); if (c === null) throw new Error('Preço inválido.'); apply(await rpc('change_item_price', { p_id: op, p_item: i.id, p_unit_cents: c, p_reason: why.value, ...S })); x.close(true); toast('Preço alterado.', 'ok'); }); };
  const discountModal = () => { let mode = 'eur'; const v = money({ value: a.discount_cents ? toInput(a.discount_cents) : '', autofocus: true }); const why = input({ maxLength: 200 });
    formModal('Desconto na conta', [seg([['eur', 'Euros'], ['pct', 'Percentagem']], 'eur', (k) => { mode = k; v.value = ''; v.focus(); }, 'Tipo de desconto'), field('Valor', v, `Sobre ${eur(a.gross_cents)}. Use 0 para remover.`), field('Motivo (opcional)', why)], 'Aplicar', async (x) => { const n = parseEur(v.value); if (n === null || (mode === 'pct' && n > 10000)) throw new Error('Valor inválido.'); apply(await rpc('set_discount', { p_account: a.id, p_cents: mode === 'pct' ? Math.round((a.gross_cents * n) / 10000) : n, p_reason: why.value, ...S })); x.close(true); toast('Desconto atualizado.', 'ok'); }); };
  const refundModal = () => { const op = uuid(); let method = 'cash';
    formModal('Registar devolução', [h('p', null, `O valor pago excede o total. Devolva ${eur(-a.balance_cents)} ao cliente e registe aqui.`), seg(Object.entries(METHOD), method, (k) => { method = k; }, 'Método')], 'Registar devolução', async (x) => { const r = await rpc('register_refund', { p_id: op, p_account: a.id, p_method: method, p_amount_cents: -a.balance_cents, ...S }); x.close(true); apply(r.account); toast('Devolução registada.', 'ok'); }); };
  const moveModal = async () => { let f; try { f = await rpc('load_floor'); } catch (e) { showError(e); return; }
    const s = select(f.tables.filter((t) => t.id !== a.table_id).map((t) => [t.id, `${t.name}${t.account ? ' (ocupada)' : ''}`]));
    formModal('Transferir ou juntar', field('Mesa de destino', s), 'Continuar', async (x) => {
      const t = f.tables.find((y) => y.id === s.value); if (!t) throw new Error('Não existe outra mesa.');
      const go = (merge) => rpc('move_account', { p_account: a.id, p_table: t.id, p_merge: merge, ...S });
      try { await go(false); toast(`Conta transferida para ${t.name}.`, 'ok'); } catch (e) {
        if (e.code !== 'TARGET_OCCUPIED') throw e;
        if (!(await confirmBox('Mesa ocupada', `${e.message} Pretende juntar as duas contas? Todos os itens e pagamentos são preservados.`, 'Juntar contas', 'primary'))) return;
        await go(true); toast(`Contas juntas em ${t.name}.`, 'ok');
      }
      x.close(true); gone();
    }); };
  load();
  return m;
}

// Pagamento -----------------------------------------------------------------------
const PENDING = 'pp.payment';
const pending = { get: () => { try { return JSON.parse(localStorage.getItem(PENDING)); } catch { return null; } }, set: (p) => localStorage.setItem(PENDING, JSON.stringify(p)), clear: () => localStorage.removeItem(PENDING) };

async function submitPayment(args, place) {
  pending.set({ args, place, restaurant: state.restaurant.id });
  try { const r = await rpc('register_payment', { ...args, ...S }); pending.clear(); return r; } catch (e) { if (e.code !== 'NETWORK') pending.clear(); throw e; }
}

function payModal(a, apply) {
  let mode = 'total'; let method = 'cash'; let people = 2; let id = uuid(); let amount = a.balance_cents; let items = null; const picked = new Map();
  const area = h('div', { class: 'stack' }); const sum = h('dl', { class: 'totals' }); const change = h('p', { class: 'change', role: 'status' });
  const free = money({ 'aria-label': 'Montante', oninput: () => update() }); const got = money({ oninput: () => update() }); const cash = h('div', null, field('Recebido em dinheiro (opcional)', got), change);
  const ok = action('', async () => {
    if (!amount || amount > a.balance_cents) throw new Error('Montante inválido.');
    if (method === 'card' && !(await confirmBox('Pagamento com cartão', `Confirma que o terminal aprovou ${eur(amount)}? A PennyPOS não comunica com o terminal.`, 'Sim, foi aprovado', 'primary'))) return;
    const args = { p_id: id, p_account: a.id, p_method: method, p_mode: mode, p_amount_cents: amount, p_items: items };
    let r;
    try { r = await submitPayment(args, a.table_name); } catch (e) { if (e.code === 'NETWORK') { m.close(true); toast('Pagamento sem confirmação. Será verificado assim que houver ligação.', 'warn'); checkPendingPayment(); return; } throw e; }
    a = r.account; apply(a); id = uuid(); picked.clear(); free.value = ''; got.value = ''; toast(`Pagamento de ${eur(amount)} registado.`, 'ok');
    if (a.balance_cents <= 0) { m.close(true); paidModal(a, r.payment_id); return; }
    if (mode === 'people' && people > 1) people -= 1; if (mode === 'total') mode = 'amount';
    draw();
  }, 'primary big');
  const update = () => {
    items = null;
    if (mode === 'total') amount = a.balance_cents;
    if (mode === 'amount') amount = parseEur(free.value) ?? 0;
    if (mode === 'people') amount = people === 1 ? a.balance_cents : Math.floor(a.balance_cents / people);
    if (mode === 'items') { amount = quoteItems(a, picked); items = [...picked].map(([k, qty]) => ({ id: k, qty })); }
    const over = amount > a.balance_cents;
    fill(sum, ...[['Total original', a.total_cents], ['Já pago', a.paid_cents], ['Este pagamento', amount], ['Saldo restante', a.balance_cents - amount]].flatMap(([l, v]) => [h('dt', null, l), h('dd', null, eur(v))]));
    cash.hidden = method !== 'cash'; const g = parseEur(got.value); change.textContent = g !== null && amount ? (g >= amount ? `Troco: ${eur(g - amount)}` : `Faltam ${eur(amount - g)}`) : '';
    ok.disabled = !amount || over; ok.textContent = over ? 'Excede o saldo' : `Registar ${eur(amount)}`;
  };
  const draw = () => {
    const units = a.items.filter((i) => openQty(i) > 0);
    fill(area, ...{
      total: () => [h('p', null, 'Paga todo o saldo em dívida.')],
      amount: () => [field('Montante (€)', free)],
      people: () => [field('Dividir o saldo por quantas pessoas?', stepper(people, (v) => { people = v; update(); }, { max: 50, label: 'Pessoas' }), 'Registe um pagamento por pessoa. O último acerta os cêntimos.')],
      items: () => [h('p', null, 'Escolha os itens deste pagamento.'), h('ul', { class: 'pick' }, units.map((i) => h('li', null, h('span', { class: 'li-name' }, i.name, h('small', { class: 'num' }, ` ${eur(i.unit_cents)}`)), stepper(picked.get(i.id) ?? 0, (q) => { if (q) picked.set(i.id, q); else picked.delete(i.id); update(); }, { min: 0, max: openQty(i), label: i.name })))), !units.length && h('p', null, 'Todos os itens já foram associados a pagamentos. Use «Total» ou «Montante».')],
    }[mode]());
    fill(tabs, seg([['total', 'Total'], ['amount', 'Montante'], ['people', 'Pessoas'], ['items', 'Itens']], mode, (k) => { mode = k; draw(); }, 'Forma de divisão')); update();
  };
  const tabs = h('div');
  const m = modal('Receber pagamento', h('div', { class: 'stack' }, tabs, area, field('Método', seg(Object.entries(METHOD), method, (k) => { method = k; update(); }, 'Método')), cash, sum), { actions: [ok] });
  draw();
}

function paidModal(a, paymentId) {
  const m = modal('Conta paga', h('p', null, 'O saldo é zero. A mesa continua ocupada até a conta ser finalizada.'), { actions: [btn('Documento do pagamento', () => showDocument(a.id, paymentId)), btn('Continuar', () => m.close(), 'primary')] });
}

// Depois de uma falha de rede: confirma no servidor antes de permitir repetir.
let checking = false;
export async function checkPendingPayment() {
  const p = pending.get(); if (!p || checking || !state.employee || p.restaurant !== state.restaurant.id || !can('payments.register')) return;
  checking = true;
  try {
    const r = await rpc('operation_status', { p_id: p.args.p_id }); const text = `${p.place}: ${eur(p.args.p_amount_cents)} em ${METHOD[p.args.p_method].toLowerCase()}`;
    if (r) { pending.clear(); toast(`O pagamento (${text}) ficou registado.`, 'ok'); return; }
    const m = modal('Pagamento por confirmar', h('div', { class: 'stack' }, h('p', null, `${text} não chegou ao servidor.`), h('p', null, 'Se recebeu o dinheiro ou o terminal aprovou o cartão, registe-o agora. Não volte a cobrar ao cliente.')), { dismissable: false, actions: [
      btn('Não foi cobrado', async () => { if (await confirmBox('Descartar pagamento', `Confirma que ${eur(p.args.p_amount_cents)} não foi cobrado ao cliente?`, 'Descartar')) { pending.clear(); m.close(true); } }),
      action('Registar agora', async () => { try { await submitPayment(p.args, p.place); } catch (e) { m.close(true); if (e.code !== 'NETWORK') modal('Pagamento não registado', h('p', null, `${text}. ${e.message} Abra a conta e registe o valor cobrado.`)); return; } m.close(true); toast('Pagamento registado.', 'ok'); }, 'primary')] });
  } catch (e) { if (e.code === 'NETWORK') setTimeout(checkPendingPayment, 4000); else showError(e); } finally { checking = false; }
}
