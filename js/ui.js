// Componentes de interface. Todo o texto entra por textContent: nunca há HTML vindo de dados.
import { APP_LOGO } from './config.js';

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class' || k.startsWith('aria-') || k.startsWith('data-') || k === 'role' || k === 'for' || k === 'list') el.setAttribute(k, v);
    else if (k === 'style') el.style.cssText = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...clean(kids));
  return el;
}
const clean = (kids) => kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false);
export const fill = (el, ...kids) => el.replaceChildren(...clean(kids)); // aceita listas e condições
export const $ = (s, r = document) => r.querySelector(s);

let current = null;
export function show(el, screen = {}) { // troca o ecrã principal
  current?.destroy?.(); current = screen;
  document.querySelectorAll('.modal-wrap:not(.keep)').forEach((m) => m.remove());
  fill($('#app'), el); scrollTo(0, 0);
}
export const screen = () => current;

export const btn = (label, onclick, cls = '', props = {}) => h('button', { type: 'button', class: `btn ${cls}`, onclick, ...props }, label);
// Um <label> só pode envolver um controlo simples; grupos de botões têm nome próprio.
export const field = (label, input, hint) => h(/^(INPUT|SELECT|TEXTAREA)$/.test(input.tagName) ? 'label' : 'div', { class: 'field' }, h('span', null, label), input, hint && h('small', null, hint));
export const input = (props = {}) => h('input', { type: 'text', autocomplete: 'off', ...props });
export const money = (props = {}) => input({ inputMode: 'decimal', placeholder: '0,00', class: 'num', ...props });
export const check = (label, checked, onchange, props = {}) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onchange: (e) => onchange?.(e.target.checked), ...props }), h('span', null, label));
export const select = (options, value, onchange, props = {}) => { const s = h('select', { onchange: (e) => onchange?.(e.target.value), ...props }, options.map(([v, l]) => h('option', { value: v }, l))); if (value !== undefined && value !== null) s.value = value; return s; };
export const seg = (options, value, onchange, label) => { // seletor segmentado
  const box = h('div', { class: 'seg', role: 'group', 'aria-label': label });
  const draw = (v) => fill(box, ...options.map(([k, l, dis]) => h('button', { type: 'button', 'aria-pressed': String(k === v), disabled: dis, onclick: () => { draw(k); onchange(k); } }, l)));
  draw(value); return box;
};
export const stepper = (value, onchange, { min = 1, max = 999, label = 'Quantidade' } = {}) => {
  const out = h('output', null, value);
  const set = (v) => { value = Math.min(Math.max(v, min), max); out.textContent = value; dn.disabled = value <= min; up.disabled = value >= max; onchange(value); };
  const dn = h('button', { type: 'button', 'aria-label': `${label}: menos`, disabled: value <= min, onclick: () => set(value - 1) }, '−');
  const up = h('button', { type: 'button', 'aria-label': `${label}: mais`, disabled: value >= max, onclick: () => set(value + 1) }, '+');
  return h('div', { class: 'stepper', role: 'group', 'aria-label': label }, dn, out, up);
};
export const appLogo = (cls = '') => h('img', { class: `app-logo ${cls}`, src: APP_LOGO, alt: 'PennyPOS' });
export const empty = (text, ...actions) => h('div', { class: 'empty' }, h('p', null, text), actions);
export const loading = () => h('div', { class: 'loading', role: 'status' }, 'A carregar…');

export function toast(message, kind = 'info') {
  const t = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, message);
  const box = $('#toasts'); box.append(t); while (box.children.length > 2) box.firstElementChild.remove(); setTimeout(() => t.remove(), kind === 'info' || kind === 'ok' ? 3500 : 7000);
}
export const showError = (e) => { if (!(e?.message)) return; if (!e.code) console.error(e); toast(e.message, 'error'); };

// Corre uma operação com o botão bloqueado: impede cliques repetidos e mostra o estado.
export async function busy(button, fn) {
  if (button?.disabled) return undefined;
  if (button) { button.disabled = true; button.classList.add('busy'); button.setAttribute('aria-busy', 'true'); }
  try { return await fn(); } catch (e) { showError(e); return undefined; } finally {
    if (button) { button.disabled = false; button.classList.remove('busy'); button.removeAttribute('aria-busy'); }
  }
}
export const action = (label, fn, cls = '', props = {}) => btn(label, (e) => busy(e.currentTarget, fn), cls, props);

export function modal(title, body, { actions = [], wide = false, onclose, dismissable = true, cls = '' } = {}) {
  const back = document.activeElement;
  const close = (silent) => { if (!wrap.isConnected) return; wrap.remove(); back?.focus?.(); if (silent !== true) onclose?.(); };
  const x = dismissable && h('button', { type: 'button', class: 'icon', 'aria-label': 'Fechar', onclick: close }, '✕');
  const foot = h('footer', { hidden: !actions.length }, actions);
  const box = h('section', { class: `modal ${wide ? 'wide' : ''} ${cls}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabIndex: -1 }, h('header', null, h('h2', null, title), x), h('div', { class: 'body' }, body), foot);
  const wrap = h('div', { class: 'modal-wrap', onkeydown: (e) => {
    if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(); }
    if (e.key === 'Tab') { // mantém o foco dentro do diálogo
      const f = [...box.querySelectorAll('button,input,select,textarea,a[href]')].filter((n) => !n.disabled && n.offsetParent);
      if (f.length && e.shiftKey && (document.activeElement === f[0] || document.activeElement === box)) { e.preventDefault(); f.at(-1).focus(); } else if (f.length && !e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
    }
  } }, box);
  document.body.append(wrap); (box.querySelector('[autofocus]') ?? box).focus();
  return { el: box, close, body: $('.body', box), setActions: (...a) => { foot.hidden = !a.length; fill(foot, ...a.filter(Boolean)); } };
}

export const confirmBox = (title, text, yes = 'Confirmar', cls = 'danger') => new Promise((res) => {
  const m = modal(title, h('p', null, text), { onclose: () => res(false), actions: [btn('Voltar', () => { m.close(); }), btn(yes, () => { m.close(true); res(true); }, cls, { autofocus: true })] });
});

// Formulário em diálogo. onsubmit pode lançar erros: o diálogo mantém-se aberto com os dados.
export function formModal(title, fields, submitLabel, onsubmit, opts = {}) {
  const ok = h('button', { type: 'submit', class: `btn primary ${opts.cls ?? ''}` }, submitLabel);
  const form = h('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); busy(ok, async () => { await onsubmit(m); }); } }, fields, h('div', { class: 'form-actions' }, opts.extra, ok));
  const m = modal(title, form, opts);
  return m;
}
