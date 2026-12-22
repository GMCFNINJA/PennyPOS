// Dashboard: produtos, personalizações, categorias e sincronização do catálogo Olá.
import { rpc } from './api.js';
import { h, fill, btn, action, field, input, money, select, check, formModal, modal, confirmBox, toast, showError, empty } from './ui.js';
import { eur, parseEur, toInput, uuid, byName, fold } from './util.js';
import { picture } from './order.js';
import { fetchOla } from './setup.js';

let filter = '';
export async function productsPage(el) {
  const c = await rpc('load_catalog'); c.products.sort(byName); const again = () => productsPage(el).catch(showError); const list = h('ul', { class: 'list products-list' });
  const q = input({ type: 'search', placeholder: 'Pesquisar produtos', 'aria-label': 'Pesquisar produtos', oninput: () => draw() }); const cat = select([['', 'Todas as categorias'], ...c.categories.map((x) => [x.id, x.name])], filter, (v) => { filter = v; draw(); }, { 'aria-label': 'Categoria' });
  const draw = () => { const found = c.products.filter((p) => (!filter || p.category_id === filter) && fold(p.name).includes(fold(q.value.trim())));
    fill(list, ...(found.length ? found.map((p) => h('li', null, picture(p), h('div', null, h('strong', null, p.name), h('span', null, `${c.categories.find((x) => x.id === p.category_id)?.name} — ${p.kitchen ? 'Cozinha' : 'Balcão'}${p.options.groups.length || p.options.sections ? ' — com personalizações' : ''}`)), h('span', { class: 'num' }, eur(p.price_cents)), btn('Editar', () => productModal(p, c, again)))) : [empty('Nenhum produto encontrado.')])); };
  fill(el, h('div', { class: 'bar' }, btn('Novo produto', () => productModal(null, c, again), 'primary'), action('Procurar novidades Olá', () => syncOla(again)), q, cat), list); draw();
}

async function syncOla(done) {
  const r = await rpc('sync_ola_catalog', { p_items: await fetchOla() }); const pick = new Set();
  toast(r.added || r.updated ? `Catálogo Olá: ${r.added} novo(s), ${r.updated} atualizado(s).` : 'O catálogo Olá já está atualizado.', 'ok'); done();
  if (!r.price_differences.length) return;
  const m = modal('Preços diferentes da referência', h('div', { class: 'stack' }, h('p', null, 'Os seus preços foram mantidos. Escolha apenas os que quer substituir pelo preço de referência.'), r.price_differences.map((d) => check(`${d.name}: ${eur(d.price_cents)} → ${eur(d.ref_price_cents)}`, false, (v) => { if (v) pick.add(d.product_id); else pick.delete(d.product_id); }))), { actions: [btn('Manter os meus preços', () => m.close()), action('Substituir selecionados', async () => { if (!pick.size) throw new Error('Selecione pelo menos um produto.'); const n = await rpc('apply_reference_prices', { p_products: [...pick] }); m.close(true); toast(`${n} preço(s) atualizado(s).`, 'ok'); done(); }, 'primary')] });
}

function productModal(p, c, done) {
  if (!c.categories.length) { toast('Crie primeiro uma categoria.', 'warn'); return; }
  const f = { name: input({ value: p?.name ?? '', required: true, maxLength: 80, autofocus: true }), price: money({ value: p ? toInput(p.price_cents) : '', required: true }), cat: select(c.categories.map((x) => [x.id, x.name]), p?.category_id ?? (filter || c.categories[0].id)), img: input({ type: 'url', value: p?.image_url ?? '', placeholder: 'https://…', oninput: () => prev() }) };
  let kitchen = p?.kitchen ?? false; const pic = h('div', { class: 'preview' }); const prev = () => fill(pic, picture({ name: f.name.value || '?', image_url: /^https?:\/\//.test(f.img.value) ? f.img.value : null })); prev();
  const opt = structuredClone(p?.options ?? { sections: null, groups: [] });
  formModal(p ? 'Editar produto' : 'Novo produto', [h('div', { class: 'row top' }, pic, h('div', { class: 'stack grow' }, field('Nome', f.name), h('div', { class: 'row' }, field('Preço base (€)', f.price), field('Categoria', f.cat)))), field('URL da imagem', f.img), check('Cozinha', kitchen, (v) => { kitchen = v; }), h('small', null, 'Quando ativa, o produto sai no talão da cozinha ao guardar o pedido.'), optionsEditor(opt)], 'Guardar produto', async (m) => {
    const cents = parseEur(f.price.value); if (cents === null) throw new Error('Preço inválido. Exemplo: 2,50');
    await rpc('save_product', { p: { id: p?.id ?? null, name: f.name.value, price_cents: cents, category_id: f.cat.value, image_url: f.img.value, kitchen, options: readOptions(opt) } }); m.close(true); toast('Produto guardado.', 'ok'); done();
  }, { wide: true, extra: p && action('Apagar produto', async () => { if (await confirmBox('Apagar produto', `Apagar «${p.name}» do catálogo? As vendas já registadas não mudam.`, 'Apagar')) { await rpc('delete_product', { p_id: p.id }); document.querySelectorAll('.modal-wrap').forEach((x) => x.remove()); toast('Produto apagado.', 'ok'); done(); } }, 'danger') });
}

// Editor de personalizações: cada produto tem a sua própria configuração.
function optionsEditor(opt) {
  const box = h('div', { class: 'stack' }); const num = (o, k, min, max) => input({ type: 'number', min, max, value: o[k], oninput: (e) => { o[k] = Number(e.target.value); } }); const price = (v, set) => money({ value: toInput(v ?? 0), 'data-price': '1', oninput: (e) => { const c = parseEur(e.target.value || '0'); e.target.setCustomValidity(c === null ? 'Preço inválido' : ''); set(c ?? 0); } });
  const draw = () => fill(box, h('h3', null, 'Personalizações'),
    check('Tem secções repetidas, como as bolas de um gelado', !!opt.sections, (v) => { opt.sections = v ? { label: 'Bola', prices: [0, 0, 0] } : null; if (!v) opt.groups.forEach((g) => { g.scope = 'product'; }); draw(); }),
    opt.sections && h('div', { class: 'card stack' }, h('div', { class: 'row' }, field('Nome da secção', input({ value: opt.sections.label, oninput: (e) => { opt.sections.label = e.target.value; } })), field('Máximo', select([[1, '1'], [2, '2'], [3, '3']], opt.sections.prices.length, (v) => { opt.sections.prices = Array.from({ length: Number(v) }, (_, i) => opt.sections.prices[i] ?? 0); draw(); }))), h('div', { class: 'row' }, opt.sections.prices.map((c, i) => field(`Acréscimo com ${i + 1} (€)`, price(c, (x) => { opt.sections.prices[i] = x; }))))),
    opt.groups.map((g, gi) => h('div', { class: 'card stack group-ed' }, h('div', { class: 'row' }, field('Grupo', input({ value: g.name, placeholder: 'Ex.: Sabor', oninput: (e) => { g.name = e.target.value; } })), opt.sections && field('Aplica-se a', select([['product', 'Produto'], ['section', `Cada ${opt.sections.label.toLowerCase() || 'secção'}`]], g.scope, (v) => { g.scope = v; })), field('Mínimo', num(g, 'min', 0, 50), '0 = opcional'), field('Máximo', num(g, 'max', 1, 50))), check('Permitir repetir a mesma opção', g.repeat, (v) => { g.repeat = v; }),
      g.options.map((o, oi) => h('div', { class: 'row opt-ed' }, input({ value: o.name, placeholder: 'Opção', 'aria-label': 'Nome da opção', oninput: (e) => { o.name = e.target.value; } }), price(o.price_cents, (x) => { o.price_cents = x; }), move(g.options, oi), btn('✕', () => { g.options.splice(oi, 1); draw(); }, 'icon', { 'aria-label': 'Remover opção' }))),
      h('div', { class: 'row' }, btn('Adicionar opção', () => { g.options.push({ id: uuid().slice(0, 8), name: '', price_cents: 0 }); draw(); }), move(opt.groups, gi), btn('Remover grupo', () => { opt.groups.splice(gi, 1); draw(); }, 'link danger')))),
    btn('Adicionar grupo de opções', () => { opt.groups.push({ id: uuid().slice(0, 8), name: '', scope: opt.sections ? 'section' : 'product', min: 0, max: 1, repeat: false, options: [{ id: uuid().slice(0, 8), name: '', price_cents: 0 }] }); draw(); }));
  const move = (arr, i) => h('span', { class: 'move' }, btn('↑', () => { arr.splice(i - 1, 0, arr.splice(i, 1)[0]); draw(); }, 'icon', { disabled: i === 0, 'aria-label': 'Subir' }), btn('↓', () => { arr.splice(i + 1, 0, arr.splice(i, 1)[0]); draw(); }, 'icon', { disabled: i === arr.length - 1, 'aria-label': 'Descer' }));
  draw(); return box;
}
const readOptions = (o) => ({ sections: o.sections, groups: o.groups.map((g) => ({ ...g, options: g.options.filter((x) => x.name.trim()) })) });

export async function categoriesPage(el) {
  const c = await rpc('load_catalog'); const again = () => categoriesPage(el).catch(showError); const cats = c.categories;
  const edit = (x) => { const n = input({ value: x?.name ?? '', required: true, maxLength: 40, autofocus: true }); formModal(x ? 'Renomear categoria' : 'Nova categoria', field('Nome', n), 'Guardar', async (m) => { await rpc('save_category', { p_id: x?.id ?? null, p_name: n.value }); m.close(true); again(); }); };
  const swap = async (i, j) => { [cats[i], cats[j]] = [cats[j], cats[i]]; await rpc('order_categories', { p_ids: cats.map((x) => x.id) }); again(); };
  fill(el, h('div', { class: 'bar' }, btn('Nova categoria', () => edit(null), 'primary')), h('ul', { class: 'list' }, cats.map((x, i) => { const n = c.products.filter((p) => p.category_id === x.id).length; return h('li', null, h('div', null, h('strong', null, x.name), h('span', null, n ? `${n} produto(s)` : 'Vazia')), h('div', { class: 'row' }, action('↑', () => swap(i, i - 1), 'icon', { disabled: !i, 'aria-label': `Subir ${x.name}` }), action('↓', () => swap(i, i + 1), 'icon', { disabled: i === cats.length - 1, 'aria-label': `Descer ${x.name}` }), btn('Renomear', () => edit(x)), !n && action('Apagar', async () => { if (await confirmBox('Apagar categoria', `Apagar «${x.name}»?`, 'Apagar')) { await rpc('delete_category', { p_id: x.id }); again(); } }, 'danger'))); })));
}
