// Atendimento de uma mesa: catálogo, personalização, carrinho e gravação.
import { rpc, on } from './api.js';
import { h, fill, show, btn, action, modal, confirmBox, input, field, stepper, seg, toast, showError, empty } from './ui.js';
import { state, can, sessionId } from './session.js';
import { eur, fold, byName, priceSelection, rule } from './util.js';
import { drafts, reconcile, saveDrafts } from './drafts.js';
import { topbar, floorScreen } from './floor.js';
import { openAccount } from './account.js';

let catalog = null; let catalogOf = null;
on('sync', (t) => { if (t.has('products') || t.has('categories')) catalog = null; });
export async function getCatalog() {
  if (!catalog || catalogOf !== state.restaurant.id) { const c = await rpc('load_catalog'); c.products.sort(byName); catalog = c; catalogOf = state.restaurant.id; }
  return catalog;
}

// Imagem do produto → logótipo do restaurante → inicial do nome.
export function picture(p) {
  const box = h('span', { class: 'pic' }); const urls = [p.image_url, state.restaurant.logo_url].filter(Boolean);
  const next = () => { const u = urls.shift(); if (!u) { fill(box, h('span', { class: 'initial', 'aria-hidden': 'true' }, p.name[0]?.toUpperCase())); return; } fill(box, h('img', { alt: '', loading: 'lazy', decoding: 'async', onerror: next, src: u })); };
  next(); return box;
}

export async function orderScreen(table, nav) {
  const reopen = async () => {
    const r = await rpc('open_table', { p_table: table.id, p_session: sessionId });
    if (await reconcile(table.id)) { toast('O pedido anterior já estava guardado no servidor.', 'ok'); return rpc('open_table', { p_table: table.id, p_session: sessionId }); }
    return r;
  };
  let [{ account }, cat] = await Promise.all([reopen(), getCatalog()]);
  let category = null; let alive = true; let leaving = false; let suspended = false;

  const grid = h('div', { class: 'products' }); const chips = h('nav', { class: 'chips', 'aria-label': 'Categorias' });
  const search = input({ type: 'search', placeholder: 'Pesquisar', 'aria-label': 'Pesquisar produtos', oninput: () => drawProducts() });
  const cart = h('ol', { class: 'cart-items' }); const total = h('strong', { class: 'num' }); const count = h('span', { class: 'num' });
  const toFloor = () => floorScreen(nav);

  const drawProducts = () => {
    fill(chips, ...[{ id: null, name: 'Geral' }, ...cat.categories].map((c) => h('button', { type: 'button', 'aria-pressed': String(c.id === category), onclick: () => { category = c.id; drawProducts(); } }, c.name)));
    const q = fold(search.value.trim());
    const list = cat.products.filter((p) => (!category || p.category_id === category) && fold(p.name).includes(q));
    fill(grid, ...(list.length ? list.map((p) => h('button', { type: 'button', class: 'product', onclick: () => customize(p, (item) => { drafts.add(table.id, item); drawCart(); cart.lastElementChild?.scrollIntoView({ block: 'nearest' }); }) }, picture(p), h('span', null, p.name))) : [empty(q ? 'Nenhum produto corresponde à pesquisa.' : 'Esta categoria está vazia.')]));
  };

  const line = (i, draft) => {
    const live = i.qty - (i.cancelled_qty ?? 0); const opts = draft ? i.lines : i.options.map((o) => `${o.section ? `${o.section} - ` : ''}${o.group}: ${o.option}${o.qty > 1 ? ` x${o.qty}` : ''}`);
    return h('li', { class: `${draft ? 'draft' : 'saved'} ${i.status === 'cancelled' ? 'cancelled' : ''}` },
      h('div', { class: 'li-main' }, h('span', { class: 'qty num' }, `${draft ? i.qty : i.status === 'cancelled' ? i.qty : live}×`), h('span', { class: 'li-name' }, i.name), h('span', { class: 'num' }, eur((i.status === 'cancelled' ? i.qty : live || i.qty) * i.unit_cents))),
      i.notes && h('p', { class: 'note' }, i.notes), opts.map((o) => h('p', { class: 'opt' }, o)),
      h('div', { class: 'li-foot' }, h('span', { class: 'num' }, `${eur(i.unit_cents)} / un.`), i.status === 'cancelled' ? h('span', { class: 'tag' }, 'Cancelado') : i.cancelled_qty ? h('span', { class: 'tag' }, `${i.cancelled_qty} cancelado(s)`) : null,
        draft && btn('Remover', async () => { if (await confirmBox('Remover item', `Remover ${i.qty} × ${i.name} do pedido?`, 'Remover')) { drafts.remove(table.id, i.id); drawCart(); } }, 'link danger')));
  };
  const drawCart = () => {
    const d = drafts.get(table.id)?.items ?? []; const saved = account?.items ?? [];
    fill(cart, ...saved.map((i) => line(i, false)), ...d.map((i) => line(i, true)));
    if (!cart.children.length) cart.append(h('li', { class: 'empty' }, 'Escolha produtos para começar.'));
    const sum = (account?.total_cents ?? 0) + d.reduce((t, i) => t + i.qty * i.unit_cents, 0);
    total.textContent = eur(sum); count.textContent = `${d.length} por guardar`;
    save.textContent = d.length ? 'Guardar e sair' : 'Sair da mesa'; fill(mobile, h('span', null, d.length ? `Pedido (${d.length} novos)` : 'Pedido'), h('strong', { class: 'num' }, eur(sum)));
  };

  // Guardar é a única forma de sair com itens novos; se falhar, tudo permanece no ecrã.
  const store = async () => {
    if (!drafts.get(table.id)?.items.length) return null;
    const r = await saveDrafts(table.id);
    toast(!r.print_job_id ? 'Pedido guardado.' : r.print_status === 'created' ? 'Pedido guardado. Talão criado, mas não há impressora de cozinha configurada.' : 'Pedido guardado. Talão na fila de impressão.', r.print_status === 'created' ? 'warn' : 'ok');
    return r;
  };
  const exit = async () => { leaving = true; try { await store(); toFloor(); } finally { leaving = false; } };
  const account_ = async () => {
    if (drafts.get(table.id)?.items.length) { await store(); ({ account } = await reopen()); drawCart(); }
    if (!account) { toast('Esta mesa ainda não tem conta.', 'info'); return; }
    openAccount(account.id, { onchange: (a) => { account = a; drawCart(); }, ongone: toFloor });
  };
  const save = action('', exit, 'primary big');
  const mobile = h('button', { type: 'button', class: 'cart-toggle', onclick: () => el.classList.toggle('cart-open') });
  const el = h('main', { class: 'store order' }, topbar(nav, table.name, action('← Mesas', exit)),
    h('div', { class: 'order-body' },
      h('section', { class: 'catalog' }, h('div', { class: 'catalog-head' }, search, chips), grid),
      h('aside', { class: 'cart', 'aria-label': 'Pedido' }, h('div', { class: 'cart-head' }, h('h2', null, table.kind === 'takeaway' ? 'Takeaway' : 'Pedido'), count, btn('Produtos', () => el.classList.remove('cart-open'), 'only-mobile')), cart,
        h('footer', null, h('div', { class: 'total' }, h('span', null, 'Total'), total), h('div', { class: 'row' }, can('accounts.view') && action('Conta', account_), save)))), mobile);

  const resume = async () => { // após bloqueio de sessão, perda de ligação ou expiração do bloqueio
    try { ({ account } = await reopen()); cat = await getCatalog(); if (alive) { drawProducts(); drawCart(); } } catch (e) {
      if (!alive || e.code === 'NETWORK') return;
      showError(e); if (e.code === 'TABLE_LOCKED' && drafts.get(table.id)) toast('Os itens por guardar continuam neste dispositivo.', 'warn'); toFloor();
    }
  };
  const renew = setInterval(async () => { if (leaving || suspended) return; try { if (!(await rpc('renew_lock', { p_table: table.id, p_session: sessionId })) && alive && !leaving && !suspended) await resume(); } catch { /* sem ligação: o ecrã OFFLINE trata disso */ } }, 20000);
  const off = on('sync', async (t) => { if (t.has('products') || t.has('categories')) { cat = await getCatalog(); if (alive) drawProducts(); } });
  const release = () => rpc('release_lock', { p_table: table.id, p_session: sessionId }).catch(() => {});
  show(el, { destroy: () => { alive = false; clearInterval(renew); off(); if (state.employee) release(); }, suspend: () => { suspended = true; return release(); }, resume: () => { suspended = false; return resume(); } });
  drawProducts(); drawCart();
}

// Todos os produtos passam por aqui, mesmo sem opções configuradas.
export function customize(p, done) {
  const { sections, groups = [] } = p.options ?? {}; const sel = { sections: 1, choices: [] }; let qty = 1;
  const notes = h('textarea', { rows: 2, maxLength: 300, placeholder: 'Ex.: sem sal' }); const body = h('div', { class: 'stack' }); const err = h('p', { class: 'form-error', role: 'alert' });
  const get = (g, s, o) => sel.choices.find((c) => c.group === g.id && c.section === s && c.option === o.id);
  const set = (g, s, o, q) => { sel.choices = sel.choices.filter((c) => !(c.group === g.id && c.section === s && c.option === o.id)); if (q) sel.choices.push({ group: g.id, section: s, option: o.id, qty: q }); update(); };
  const count = (g, s) => sel.choices.filter((c) => c.group === g.id && c.section === s).reduce((t, c) => t + c.qty, 0);
  const add = h('button', { type: 'button', class: 'btn primary big', onclick: () => {
    const r = priceSelection(p, sel); if (r.errors.length) { err.textContent = r.errors.join('. '); return; }
    m.close(true); done({ product_id: p.id, name: p.name, qty, unit_cents: r.cents, selections: sections ? sel : { choices: sel.choices }, lines: r.lines, notes: notes.value.trim() || null });
  } });
  const update = () => { const r = priceSelection(p, sel); add.textContent = `Adicionar por ${eur(r.cents * qty)}`; if (!r.errors.length) err.textContent = ''; };
  const group = (g, s) => {
    const box = h('fieldset', null); const single = g.max === 1 && !g.repeat;
    const draw = () => fill(box, h('legend', null, g.name, h('small', null, ` ${rule(g)}`)), h('div', { class: 'opts' }, g.options.map((o) => {
      const c = get(g, s, o); const label = [o.name, o.price_cents ? h('small', { class: 'num' }, `+${eur(o.price_cents)}`) : null];
      if (g.repeat) return h('div', { class: `opt-row ${c ? 'on' : ''}` }, h('span', null, label), stepper(c?.qty ?? 0, (q) => { set(g, s, o, q); draw(); }, { min: 0, max: (c?.qty ?? 0) + g.max - count(g, s), label: o.name }));
      return h('button', { type: 'button', class: 'opt-btn', 'aria-pressed': String(!!c), onclick: () => {
        if (single && !c) sel.choices = sel.choices.filter((x) => !(x.group === g.id && x.section === s));
        else if (!c && count(g, s) >= g.max) { toast(`${g.name}: no máximo ${g.max}.`, 'warn'); return; }
        set(g, s, o, c ? 0 : 1); draw();
      } }, label);
    })));
    draw(); return box;
  };
  const draw = () => {
    const kids = [];
    if (sections) {
      if (sections.prices.length > 1) kids.push(h('fieldset', null, h('legend', null, `${sections.label}s`), seg(sections.prices.map((c, i) => [i + 1, `${i + 1}${c ? ` (+${eur(c)})` : ''}`]), sel.sections, (n) => { sel.sections = n; sel.choices = sel.choices.filter((c) => c.section <= n); draw(); }, sections.label)));
      for (let s = 1; s <= sel.sections; s++) kids.push(h('section', { class: 'section' }, h('h3', null, `${sections.label} ${s}`), groups.filter((g) => g.scope === 'section').map((g) => group(g, s))));
    }
    kids.push(...groups.filter((g) => g.scope === 'product').map((g) => group(g, 0)));
    fill(body, ...kids); update();
  };
  const m = modal(p.name, h('div', { class: 'stack' }, body, field('Notas (opcional)', notes), err), { actions: [stepper(1, (q) => { qty = q; update(); }), add] });
  draw();
}
