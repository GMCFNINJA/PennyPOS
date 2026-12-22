// Modo Dashboard: navegação, visão geral, equipa, impressoras e configurações.
import { rpc, staffFunction, on } from './api.js';
import { h, fill, show, btn, action, field, input, select, check, seg, formModal, modal, confirmBox, toast, showError, loading, empty } from './ui.js';
import { state, can, loadSession } from './session.js';
import { eur, localDay, uuid, fmtDay, fmtTime } from './util.js';
import { topbar } from './floor.js';
import { timezones } from './setup.js';
import { themePicker } from './theme.js';
import { productsPage, categoriesPage } from './catalog.js';
import { roomsPage } from './rooms.js';
import { historyPage } from './history.js';
import { reportsPage } from './reports.js';
import { printPanel, JOB_STATUS } from './prints.js';

const PAGES = [
  ['overview', 'Visão geral', () => true, overview], ['products', 'Produtos', () => can('catalog.manage'), productsPage], ['categories', 'Categorias', () => can('catalog.manage'), categoriesPage],
  ['rooms', 'Salas e mesas', () => can('floor.manage'), roomsPage], ['staff', 'Funcionários', () => can('staff.manage'), staffPage], ['roles', 'Perfis e permissões', () => can('staff.manage'), rolesPage],
  ['printers', 'Impressoras', () => can('printers.manage'), printersPage], ['history', 'Histórico', () => can('history.view'), historyPage], ['reports', 'Relatórios', () => can('reports.view'), reportsPage], ['settings', 'Configurações', () => can('settings.manage'), settingsPage],
];
let page = 'overview';

export function dashboardScreen(nav) {
  const side = h('nav', { class: 'side', 'aria-label': 'Dashboard' }); const main = h('section', { class: 'dash-main' }); let cleanup;
  const go = async (id) => {
    page = id; cleanup?.(); cleanup = null; const p = PAGES.find((x) => x[0] === id && x[2]()) ?? PAGES[0];
    fill(side, ...PAGES.filter((x) => x[2]()).map(([k, l]) => h('button', { type: 'button', 'aria-current': k === p[0] ? 'page' : null, onclick: () => go(k) }, l)));
    const body = h('div', { class: 'stack' }, loading()); fill(main, h('h1', null, p[1]), body);
    try { const c = await p[3](body, go); if (page === id) cleanup = c; else c?.(); } catch (e) { showError(e); fill(body, empty(e.message, btn('Tentar novamente', () => go(id)))); }
  };
  show(h('main', { class: 'store dash' }, topbar(nav, null, btn('Modo Loja', nav.store)), h('div', { class: 'dash-body' }, side, main)), { destroy: () => cleanup?.(), resume: () => go(page) });
  go(page);
}

export const stat = (label, value, note) => h('div', { class: 'stat' }, h('span', null, label), h('strong', null, value), note && h('small', null, note));

async function overview(el) {
  const draw = async () => {
    const [f, r] = await Promise.all([rpc('load_floor'), can('reports.view') ? rpc('report', { p_from: localDay(state.restaurant.timezone), p_to: localDay(state.restaurant.timezone) }) : null]);
    const open = f.tables.filter((t) => t.account);
    fill(el, h('div', { class: 'stats' }, r && [stat('Vendido hoje', eur(r.sold_cents), `${r.accounts} conta(s)`), stat('Recebido hoje', eur(r.received_cents), `Dinheiro ${eur(r.cash_cents)}, cartão ${eur(r.card_cents)}`), stat('Em dívida', eur(r.outstanding_cents))], stat('Mesas ocupadas', `${open.length} de ${f.tables.length}`)),
      f.print_alerts > 0 && h('div', { class: 'notice warn' }, h('span', null, `${f.print_alerts} trabalho(s) de impressão por resolver.`), btn('Ver impressões', printPanel)),
      h('h2', null, 'Contas abertas'), open.length ? h('table', null, h('thead', null, h('tr', null, ['Mesa', 'Conta', 'Aberta às', 'Total', 'Em dívida'].map((x, i) => h('th', { class: i > 2 ? 'num' : '' }, x)))), h('tbody', null, open.map((t) => h('tr', null, h('td', null, t.name), h('td', null, t.account.number), h('td', null, fmtTime(t.account.opened_at, state.restaurant.timezone)), h('td', { class: 'num' }, t.account.total_cents === undefined ? '' : eur(t.account.total_cents)), h('td', { class: 'num' }, t.account.total_cents === undefined ? '' : eur(t.account.total_cents - t.account.paid_cents)))))) : empty('Nenhuma conta aberta neste momento.'));
  };
  await draw(); return on('sync', () => draw().catch(() => {}));
}

// Funcionários e permissões ------------------------------------------------------------
const PERM = { 'service.use': 'Atender mesas e takeaway', 'accounts.view': 'Consultar contas', 'print.reprint': 'Reimprimir talões', 'payments.register': 'Registar pagamentos e devoluções', 'accounts.finalize': 'Finalizar contas', 'items.price': 'Alterar preços numa venda', 'items.cancel': 'Cancelar itens guardados', 'discounts.apply': 'Aplicar descontos', 'accounts.move': 'Transferir e juntar contas', 'catalog.manage': 'Gerir produtos e categorias', 'floor.manage': 'Configurar salas e mesas', 'printers.manage': 'Configurar impressoras', 'settings.manage': 'Configurações do restaurante', 'staff.manage': 'Gerir funcionários e permissões', 'history.view': 'Consultar histórico', 'reports.view': 'Consultar relatórios e exportar' };
const fixed = (role, p) => p === 'service.use' || p === 'staff.manage';
const ROLES = [['ADM2', 'ADM2 (atendimento)'], ['ADM3', 'ADM3 (atendimento e gestão)']];

async function staffPage(el) {
  const { staff, roles } = await rpc('list_staff'); const again = () => staffPage(el).catch(showError);
  const pw = () => input({ type: 'password', minLength: 6, maxLength: 72, required: true, autocomplete: 'new-password' });
  const create = () => { const n = input({ required: true, maxLength: 60, autofocus: true }); const r = select(ROLES, 'ADM2'); const p = pw();
    formModal('Novo funcionário', [field('Nome', n), field('Perfil', r), field('Palavra-passe', p, 'Mínimo de 6 caracteres.')], 'Criar funcionário', async (m) => { await staffFunction({ action: 'create', name: n.value, role: r.value, password: p.value }); m.close(true); toast('Funcionário criado.', 'ok'); again(); }); };
  const password = (s) => { const p = pw(); formModal(`Palavra-passe de ${s.name}`, field('Nova palavra-passe', p, 'Mínimo de 6 caracteres.'), 'Alterar palavra-passe', async (m) => { await staffFunction({ action: 'password', employee_id: s.id, password: p.value }); m.close(true); toast('Palavra-passe alterada.', 'ok'); }); };
  const edit = (s) => {
    const n = input({ value: s.name, required: true, maxLength: 60 }); let active = s.active; const ov = { ...s.overrides }; const box = h('div', { class: 'perm' });
    const r = select(ROLES, s.role, () => draw());
    const draw = () => fill(box, ...Object.entries(PERM).filter(([p]) => !fixed(r.value, p)).map(([p, l]) => { const base = roles[r.value].includes(p); return field(l, select([['', `Do perfil (${base ? 'sim' : 'não'})`], ['1', 'Permitir'], ['0', 'Negar']], p in ov ? (ov[p] ? '1' : '0') : '', (v) => { if (v) ov[p] = v === '1'; else delete ov[p]; })); }));
    draw();
    formModal('Editar funcionário', [field('Nome', n), field('Perfil', r), check('Ativo', active, (v) => { active = v; }), h('details', null, h('summary', null, 'Exceções às permissões do perfil'), box)], 'Guardar', async (m) => { await rpc('save_employee', { p_id: s.id, p_name: n.value, p_role: r.value, p_active: active, p_overrides: ov }); m.close(true); toast('Funcionário guardado.', 'ok'); again(); });
  };
  fill(el, h('div', { class: 'bar' }, btn('Novo funcionário', create, 'primary')), h('ul', { class: 'list' }, staff.map((s) => h('li', { class: s.active ? '' : 'off' }, h('div', null, h('strong', null, s.name), h('span', null, `${s.role}${s.active ? '' : ', inativo'}${Object.keys(s.overrides).length ? ', com exceções' : ''}`)), h('div', { class: 'row' }, btn('Palavra-passe', () => password(s)), btn('Editar', () => edit(s)))))));
}

async function rolesPage(el) {
  const { roles, all } = await rpc('list_staff');
  fill(el, h('p', null, 'Aplica-se a todos os funcionários do perfil. O servidor valida cada operação.'), h('div', { class: 'cols' }, ROLES.map(([role, label]) => {
    const set = new Set(roles[role]);
    return h('div', { class: 'card stack' }, h('h2', null, label), all.map((p) => check(PERM[p], fixed(role, p) ? p === 'service.use' || role === 'ADM3' : set.has(p), (v) => { if (v) set.add(p); else set.delete(p); }, { disabled: fixed(role, p) })), action('Guardar permissões', async () => { await rpc('save_role_permissions', { p_role: role, p_permissions: [...set] }); await loadSession(state.login); toast('Permissões guardadas.', 'ok'); }, 'primary'));
  })));
}

// Impressoras --------------------------------------------------------------------------------
async function printersPage(el) {
  const { printers, bridge_seen_at: seen } = await rpc('load_printers'); const get = (t) => printers.find((p) => p.target === t) ?? { target: t, connection: 'network', address: '', columns: 42 };
  const conf = { kitchen: { ...get('kitchen') }, counter: { ...get('counter') } }; let same = !!conf.kitchen.address && conf.kitchen.address === conf.counter.address && conf.kitchen.connection === conf.counter.connection;
  const form = (t, title) => { const c = conf[t]; const hint = h('small'); const addr = input({ value: c.address, oninput: () => { c.address = addr.value; } });
    const draw = () => { hint.textContent = c.connection === 'network' ? 'Endereço IP, por exemplo 192.168.1.50' : 'Nome exato da impressora em Definições do Windows'; }; draw();
    return h('div', { class: 'card stack' }, h('h2', null, title), seg([['network', 'Rede (IP)'], ['windows', 'Windows (USB)']], c.connection, (k) => { c.connection = k; draw(); }, 'Ligação'), h('label', { class: 'field' }, h('span', null, 'Endereço'), addr, hint), field('Largura do papel', select([[42, '80 mm (42 colunas)'], [48, '80 mm (48 colunas)'], [32, '58 mm (32 colunas)']], c.columns, (v) => { c.columns = Number(v); })),
      action('Imprimir teste', async () => { const id = await rpc('test_print', { p_id: uuid(), p_target: t }); watch(id); })); };
  const watch = async (id) => { const out = h('p', { role: 'status' }, JOB_STATUS.queued); const m = modal('Teste de impressão', out);
    for (let i = 0; i < 40 && m.el.isConnected; i++) { const j = (await rpc('list_print_jobs').catch(() => [])).find((x) => x.id === id); if (j) { out.textContent = `${JOB_STATUS[j.status]}${j.last_error ? `: ${j.last_error}` : ''}`; if (['confirmed', 'failed'].includes(j.status)) return; } if (i === 12 && j?.status === 'queued') out.textContent = 'Continua na fila. Verifique se a ponte de impressão está a correr no computador do restaurante.'; await new Promise((r) => { setTimeout(r, 1500); }); } };
  const cards = h('div', { class: 'cols' }); const draw = () => fill(cards, form('kitchen', same ? 'Cozinha e balcão' : 'Cozinha'), ...(same ? [] : [form('counter', 'Balcão')])); draw();
  const online = seen && Date.now() - Date.parse(seen) < 60000;
  fill(el, h('div', { class: `notice ${online ? 'ok' : 'warn'}` }, h('span', null, online ? 'Ponte de impressão ligada.' : seen ? `Ponte de impressão desligada. Última ligação: ${fmtDay(seen, state.restaurant.timezone)}, ${fmtTime(seen, state.restaurant.timezone)}.` : 'Ainda não há ponte de impressão associada. É um pequeno programa que corre num computador do restaurante.'),
    action('Associar ponte', async () => { const c = await rpc('create_pairing_code', { p_kind: 'bridge' }); modal('Associar ponte de impressão', h('div', { class: 'stack' }, h('p', null, 'No computador do restaurante, abra «bridge/iniciar-ponte.cmd» e escreva este código. É válido durante 10 minutos.'), h('p', { class: 'pair-code' }, c.code))); })),
  check('Usar a mesma impressora para cozinha e balcão', same, (v) => { same = v; draw(); }), cards,
  h('div', { class: 'bar' }, action('Guardar impressoras', async () => { if (same) conf.counter = { ...conf.kitchen, target: 'counter' }; await rpc('save_printers', { p: Object.values(conf) }); toast('Impressoras guardadas.', 'ok'); }, 'primary'), btn('Ver trabalhos de impressão', printPanel)));
}

// Configurações ---------------------------------------------------------------------------------
// Prepara o logótipo a 1 bit para impressoras térmicas (384 px de largura máxima).
async function logoBitmap(url) {
  const img = new Image(); img.crossOrigin = 'anonymous'; img.src = url; await img.decode();
  const k = Math.min(384 / img.naturalWidth, 200 / img.naturalHeight, 1); const w = Math.max(8, Math.floor((img.naturalWidth * k) / 8) * 8); const hh = Math.max(1, Math.round(img.naturalHeight * k));
  const c = h('canvas', { width: w, height: hh }); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, hh); x.drawImage(img, 0, 0, w, hh);
  const px = x.getImageData(0, 0, w, hh).data; const out = new Uint8Array((w / 8) * hh);
  for (let i = 0; i < w * hh; i++) if (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11 < 140) out[i >> 3] |= 0x80 >> (i & 7);
  return { width: w, height: hh, data: btoa(String.fromCharCode(...out)) };
}

async function settingsPage(el) {
  const devices = await rpc('list_devices'); const r = state.restaurant;
  const f = { name: input({ value: r.name, required: true, maxLength: 80 }), logo: input({ type: 'url', value: r.logo_url ?? '', placeholder: 'https://…' }), nif: input({ value: r.nif ?? '', inputMode: 'numeric', maxLength: 15 }), phone: input({ type: 'tel', value: r.phone ?? '' }), mail: input({ type: 'email', value: r.contact_email ?? '' }), addr: input({ value: r.address ?? '' }), tz: select(timezones(), r.timezone), idle: input({ type: 'number', min: 1, max: 240, value: r.idle_minutes, required: true }) };
  const prev = h('img', { class: 'logo-prev', alt: 'Pré-visualização do logótipo', hidden: true, onload: () => { prev.hidden = false; }, onerror: () => { prev.hidden = true; } }); const see = () => { prev.hidden = true; if (f.logo.value) prev.src = f.logo.value; }; f.logo.addEventListener('change', see); see();
  const ok = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar');
  const save = async () => {
    let bmp = null; if (f.logo.value) { try { bmp = await logoBitmap(f.logo.value); } catch { toast('O logótipo não pôde ser preparado para a impressora térmica (o site da imagem não o permite). Aparecerá só no ecrã.', 'warn'); } }
    await rpc('save_restaurant', { p: { name: f.name.value, logo_url: f.logo.value, logo_bitmap: bmp, nif: f.nif.value, phone: f.phone.value, contact_email: f.mail.value, address: f.addr.value, timezone: f.tz.value, idle_minutes: Number(f.idle.value) } });
    await loadSession(state.login); toast('Configurações guardadas.', 'ok');
  };
  const dev = h('ul', { class: 'list' }, devices.map((d) => { const li = h('li', null, h('div', null, h('strong', null, d.name), h('span', null, `${d.kind === 'bridge' ? 'Ponte de impressão' : 'Atendimento'}, última utilização: ${fmtDay(d.last_seen_at, r.timezone)}, ${fmtTime(d.last_seen_at, r.timezone)}`)), action('Desassociar', async () => { if (await confirmBox('Desassociar dispositivo', `«${d.name}» deixa de ter acesso ao ecrã de entrada.`, 'Desassociar')) { await rpc('revoke_device', { p_id: d.id }); li.remove(); } }, 'link danger')); return li; }));
  fill(el, h('form', { class: 'form card', onsubmit: async (e) => { e.preventDefault(); ok.disabled = true; try { await save(); } catch (x) { showError(x); } ok.disabled = false; } }, field('Nome do restaurante', f.name), field('NIF', f.nif, 'NIF do restaurante, impresso nos documentos de conta.'), field('URL do logótipo', f.logo, 'Usado nos documentos de conta, nunca nos talões de cozinha.'), prev, h('div', { class: 'row' }, field('Telefone', f.phone), field('Email de contacto', f.mail)), field('Morada', f.addr), h('div', { class: 'row' }, field('Fuso horário', f.tz), field('Bloquear após inatividade (minutos)', f.idle)), h('div', { class: 'form-actions' }, ok)),
    h('h2', null, 'Aparência'), h('div', { class: 'card' }, field('Tema', themePicker(), 'Aplica-se só a este dispositivo.')),
    h('h2', null, 'Dispositivos'), h('div', { class: 'bar' }, action('Associar telemóvel ou computador', async () => { const c = await rpc('create_pairing_code', { p_kind: 'pos' }); modal('Associar dispositivo', h('div', { class: 'stack' }, h('p', null, 'No novo dispositivo abra a PennyPOS, escolha «Associar com código» e escreva:'), h('p', { class: 'pair-code' }, c.code), h('p', null, 'Válido durante 10 minutos.'))); })), dev);
}
