// Criação do restaurante: conta administrativa + dados estruturais numa única transação.
import { sb, rpc, AppError } from './api.js';
import { h, show, btn, field, input, select, busy, appLogo, toast, showError } from './ui.js';
import { device, signIn, loadSession } from './session.js';
import { OLA_CATALOG_URL } from './config.js';
import { parseOla } from './util.js';

const KEY = 'pp.setup'; // dados do formulário (sem palavra-passe) enquanto o email não é confirmado
export const hasPendingSetup = () => !!localStorage.getItem(KEY);
export const timezones = () => ['Europe/Lisbon', 'Atlantic/Madeira', 'Atlantic/Azores', ...Intl.supportedValuesOf('timeZone').filter((z) => !['Europe/Lisbon', 'Atlantic/Madeira', 'Atlantic/Azores'].includes(z))].map((z) => [z, z.replace(/_/g, ' ')]);

export async function fetchOla() {
  const r = await fetch(OLA_CATALOG_URL, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('Não foi possível obter o catálogo Olá.');
  return parseOla(await r.json());
}

const tables = (prefix, n, kind) => Array.from({ length: n }, (_, i) => ({ name: `${prefix} ${i + 1}`, kind }));

export function setupScreen({ done, back, login, signedIn }) {
  const f = {
    name: input({ required: true, maxLength: 80 }), admin: input({ required: true, maxLength: 60 }),
    email: input({ type: 'email', required: true, value: signedIn ?? '', disabled: !!signedIn, autocomplete: 'username' }),
    pass: input({ type: 'password', required: !signedIn, minLength: 8, autocomplete: 'new-password' }),
    logo: input({ type: 'url', placeholder: 'https://…' }), phone: input({ type: 'tel' }), contact: input({ type: 'email' }), address: input(),
    tz: select(timezones(), 'Europe/Lisbon'),
    tk: input({ type: 'number', min: 0, max: 50, value: 2 }),
    kitchen: input({ placeholder: '192.168.1.50' }), counter: input({ placeholder: '192.168.1.51' }),
  };
  const rooms = h('div', { class: 'stack' });
  const addRoom = (name = '', n = 8) => {
    const row = h('div', { class: 'row room-row' }, field('Sala', input({ value: name, required: true, maxLength: 40, class: 'r-name' })), field('Mesas', input({ type: 'number', min: 0, max: 100, value: n, class: 'r-n' })),
      btn('Remover', () => { if (rooms.children.length > 1) row.remove(); else toast('É necessária pelo menos uma sala.', 'warn'); }, 'link'));
    rooms.append(row);
  };
  addRoom('Sala');
  const ok = h('button', { type: 'submit', class: 'btn primary' }, 'Criar restaurante');

  const submit = async () => {
    let n = 0; // numeração contínua: o nome de cada mesa é único no restaurante
    const list = [...rooms.children].map((r) => ({ name: r.querySelector('.r-name').value.trim(), tables: Array.from({ length: Number(r.querySelector('.r-n').value) }, () => ({ name: `Mesa ${++n}`, kind: 'physical' })) }));
    if (Number(f.tk.value)) list.push({ name: 'Takeaway', tables: tables('Takeaway', Number(f.tk.value), 'takeaway') });
    if (!list.some((r) => r.tables.length)) throw new AppError('INVALID', 'Indique pelo menos uma mesa física ou de takeaway.');
    if (new Set(list.map((r) => r.name.toLowerCase())).size !== list.length) throw new AppError('INVALID', 'Existem salas com o mesmo nome.');
    const printers = [['kitchen', f.kitchen], ['counter', f.counter]].filter(([, i]) => i.value.trim()).map(([target, i]) => ({ target, connection: 'network', address: i.value.trim(), columns: 42 }));
    const data = { name: f.name.value.trim(), admin_name: f.admin.value.trim(), logo_url: f.logo.value, phone: f.phone.value, contact_email: f.contact.value, address: f.address.value, timezone: f.tz.value, rooms: list, printers };
    localStorage.setItem(KEY, JSON.stringify(data));
    const email = f.email.value.trim();
    if (!signedIn) {
      const { data: d, error } = await sb.auth.signUp({ email, password: f.pass.value, options: { emailRedirectTo: location.origin + location.pathname } });
      const exists = error?.code === 'user_already_exists' || (d?.user && !d.user.identities?.length);
      if (error && !exists) throw new AppError('SIGNUP', !error.status ? 'Sem resposta do servidor. Tente novamente.' : error.code === 'weak_password' ? 'Escolha uma palavra-passe mais forte.' : error.status === 429 ? 'Demasiados emails enviados. Aguarde e tente novamente.' : `Não foi possível criar a conta: ${error.message}`);
      if (exists) await signIn(email, f.pass.value).catch((e) => { throw e.code === 'LOGIN' ? new AppError('EXISTS', 'Este email já tem uma conta. Use «Entrar como administrador».') : e; });
      else if (!d.session) { confirmEmail(email, login, back); return; }
    }
    await finishSetup(done, email);
  };

  show(h('main', { class: 'page narrow' }, h('header', { class: 'setup-head' }, appLogo('mid dark'), h('h1', null, 'Criar restaurante')),
    h('form', { class: 'form card', onsubmit: (e) => { e.preventDefault(); busy(ok, submit); } },
      h('h2', null, 'Restaurante'), field('Nome do restaurante', f.name), field('URL do logótipo (opcional)', f.logo, 'Aparece nos documentos entregues ao cliente.'),
      h('div', { class: 'row' }, field('Telefone (opcional)', f.phone), field('Email de contacto (opcional)', f.contact)), field('Morada (opcional)', f.address), field('Fuso horário', f.tz),
      h('h2', null, 'Conta administrativa'), field('O seu nome', f.admin), field('Email', f.email), !signedIn && field('Palavra-passe', f.pass, 'Mínimo de 8 caracteres.'),
      h('h2', null, 'Salas e mesas'), rooms, btn('Adicionar sala', () => addRoom('', 4)), field('Mesas virtuais de takeaway', f.tk),
      h('details', null, h('summary', null, 'Impressoras de rede (opcional, pode configurar depois)'), field('IP da impressora de cozinha', f.kitchen), field('IP da impressora de balcão', f.counter, 'Pode usar o mesmo IP para ambas.')),
      h('div', { class: 'form-actions' }, btn('Voltar', back), ok))));
}

function confirmEmail(email, login, back) {
  show(h('main', { class: 'brand' }, appLogo('big'), h('h1', { class: 'wordmark small' }, 'Confirme o seu email'), h('p', null, `Enviámos uma ligação para ${email}. Abra-a e volte aqui para concluir.`),
    btn('Já confirmei', () => login(email), 'primary'), btn('Voltar', back, 'link')));
}

export async function finishSetup(done, email) {
  const data = JSON.parse(localStorage.getItem(KEY));
  const r = await rpc('create_restaurant', { p: { ...data, device: device.name } });
  device.token = r.device_token; localStorage.removeItem(KEY);
  await loadSession(email);
  // O catálogo já ficou criado na transação; isto só procura novidades no JSON e pode falhar.
  try { await rpc('sync_ola_catalog', { p_items: await fetchOla() }); } catch (e) { console.warn(e); }
  if (r.already_existed) showError(new AppError('EXISTS', 'Esta conta já tinha um restaurante. Foi aberto o existente.')); else toast('Restaurante criado.', 'ok');
  done();
}
