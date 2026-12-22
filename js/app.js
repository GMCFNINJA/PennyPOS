// Arranque: ecrã inicial, associação do dispositivo, entrada, escolha de modo, bloqueio e OFFLINE.
import { sb, rpc, on, checkConnection, AppError } from './api.js';
import { h, $, show, screen, btn, action, field, input, modal, formModal, toast, showError, busy, appLogo, confirmBox } from './ui.js';
import { state, device, signIn, loadSession, signOut, startIdle, stopIdle, canDashboard, can } from './session.js';
import { setupScreen, finishSetup, hasPendingSetup } from './setup.js';
import { checkPendingPayment } from './account.js';
import { floorScreen } from './floor.js';
import { dashboardScreen } from './dashboard.js';
import { applyTheme, themeModal } from './theme.js';
import { installButton } from './pwa.js';

const brand = (...kids) => h('main', { class: 'brand' }, appLogo('big'), kids);

// Entrada -----------------------------------------------------------------------
async function start() {
  if (location.hash) history.replaceState(null, '', location.pathname); // ligação de confirmação de email
  show(brand(h('p', { class: 'wordmark' }, 'A ABRIR…')));
  await new Promise((r) => { setTimeout(r, 600); });
  if (!device.token) return welcome();
  return staffScreen();
}

function welcome() {
  show(brand(
    h('h1', { class: 'wordmark' }, 'PENNYPOS'),
    h('div', { class: 'brand-actions' },
      hasPendingSetup() && btn('Concluir a criação do restaurante', () => adminLogin(), 'primary'),
      btn('Criar restaurante', () => setupScreen({ done: enter, back: welcome, login: adminLogin }), hasPendingSetup() ? '' : 'primary'),
      btn('Associar com código', pairWithCode),
      btn('Entrar como administrador', () => adminLogin()), btn('Tema', themeModal, 'link'), installButton())));
}

function pairWithCode() {
  const code = input({ maxLength: 10, autocapitalize: 'characters', autofocus: true, required: true, class: 'code' });
  formModal('Associar dispositivo', [h('p', null, 'No Dashboard, abra Configurações › Dispositivos e crie um código.'), field('Código', code)], 'Associar', async (m) => {
    const r = await rpc('pair_device', { p_code: code.value, p_name: device.name });
    if (r.kind !== 'pos') throw new AppError('INVALID', 'Este código é para a ponte de impressão.');
    device.token = r.token; m.close(true); staffScreen();
  });
}

function adminLogin(email = '') {
  const mail = input({ type: 'email', required: true, value: email, autofocus: !email, autocomplete: 'username' });
  const pass = input({ type: 'password', required: true, autofocus: !!email, autocomplete: 'current-password' });
  formModal('Entrar como administrador', [h('p', null, 'Este dispositivo fica associado ao seu restaurante.'), field('Email', mail), field('Palavra-passe', pass)], 'Entrar', async (m) => {
    await signIn(mail.value.trim(), pass.value);
    if (!(await loadSession(mail.value.trim()))) {
      m.close(true);
      if (hasPendingSetup()) await finishSetup(enter, mail.value.trim()); else setupScreen({ done: enter, back: welcome, signedIn: mail.value.trim() });
      return;
    }
    if (can('settings.manage')) device.token = await rpc('register_device', { p_name: device.name });
    m.close(true); enter();
  });
}

async function staffScreen() {
  let d;
  try { d = await rpc('device_staff', { p_token: device.token }); } catch (e) {
    if (e.code === 'DEVICE_REVOKED') { device.token = null; showError(e); return welcome(); }
    show(brand(h('p', null, e.message), btn('Tentar novamente', staffScreen, 'primary')));
    if (e.code === 'NETWORK') { const off = on('online', () => { off(); staffScreen(); }); }
    return undefined;
  }
  show(brand(
    h('h1', { class: 'wordmark small' }, d.restaurant.name),
    h('p', { class: 'muted' }, 'Quem está a entrar?'),
    h('div', { class: 'staff-grid' }, d.staff.map((s) => h('button', { type: 'button', class: 'staff', onclick: () => passwordModal(s) }, h('strong', null, s.name), h('span', null, s.role === 'ADM3' ? 'Atendimento e gestão' : 'Atendimento')))),
    h('div', { class: 'staff-grid' }, btn('Tema', themeModal, 'link'), installButton()),
    btn('Desassociar este dispositivo', async () => { if (await confirmBox('Desassociar dispositivo', 'Terá de o associar novamente para voltar a usar a PennyPOS aqui.', 'Desassociar')) { device.token = null; welcome(); } }, 'link')));
  return undefined;
}

function passwordModal(s) {
  const pass = input({ type: 'password', required: true, autofocus: true, autocomplete: 'current-password' });
  formModal(s.name, field('Palavra-passe', pass), 'Entrar', async (m) => {
    try { await signIn(s.login, pass.value); } catch (e) { pass.select(); throw e; }
    await loadSession(s.login); m.close(true); enter();
  });
}

// Modos -------------------------------------------------------------------------
const nav = { store: () => floorScreen(nav), dashboard: () => dashboardScreen(nav), lock, logout };

function enter() {
  startIdle(lock);
  if (canDashboard()) {
    show(brand(h('h1', { class: 'wordmark small' }, `Olá, ${state.employee.name}`),
      h('div', { class: 'modes' },
        h('button', { type: 'button', class: 'mode', onclick: nav.store }, h('strong', null, 'Modo Loja'), h('span', null, 'Mesas, pedidos, contas e pagamentos')),
        h('button', { type: 'button', class: 'mode', onclick: nav.dashboard }, h('strong', null, 'Modo Dashboard'), h('span', null, 'Produtos, equipa, impressoras e relatórios'))),
      btn('Terminar sessão', logout, 'link')));
  } else nav.store();
  checkPendingPayment();
}

async function logout() { await screen()?.suspend?.(); await signOut(); staffScreen(); }

// Bloqueio por inatividade ---------------------------------------------------------
let locked = false;
async function lock() {
  if (locked || !state.employee) return;
  locked = true;
  const { login, employee } = state; const here = screen();
  stopIdle();
  const pass = input({ type: 'password', required: true, autofocus: true, autocomplete: 'current-password' });
  const covered = [$('#app'), ...document.querySelectorAll('.modal-wrap')];
  covered.forEach((e) => { e.inert = true; });
  const unlock = () => { covered.forEach((e) => { e.inert = false; }); locked = false; box.remove(); };
  const ok = h('button', { type: 'submit', class: 'btn primary' }, 'Retomar');
  const box = h('div', { class: 'lock keep', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sessão bloqueada' }, appLogo('mid'), h('h2', null, 'Sessão bloqueada'), h('p', null, employee.name),
    h('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); busy(ok, async () => {
      await signIn(login, pass.value).catch((err) => { pass.select(); throw err; });
      await loadSession(login); unlock(); startIdle(lock); await here?.resume?.();
    }); } }, field('Palavra-passe', pass), ok),
    btn('Trocar de funcionário', async () => { unlock(); await signOut(); staffScreen(); }, 'link'));
  document.body.append(box); pass.focus();
  await here?.suspend?.();
  await signOut(); state.login = login;
}
on('auth-lost', lock);

// OFFLINE --------------------------------------------------------------------------
on('offline', () => { $('#offline').hidden = false; document.body.classList.add('is-offline'); });
on('online', () => {
  $('#offline').hidden = true; document.body.classList.remove('is-offline');
  if (state.employee && !locked) { toast('Ligação restabelecida. A validar o estado no servidor…'); screen()?.resume?.(); checkPendingPayment(); }
});

addEventListener('unhandledrejection', (e) => showError(e.reason));
applyTheme();
checkConnection();
start();
