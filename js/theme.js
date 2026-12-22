// Temas visuais. A escolha fica neste dispositivo; index.html aplica-a antes de desenhar a página.
import { $, h, seg, modal } from './ui.js';

const KEY = 'pp.theme';
const THEMES = [['classico', 'Clássico'], ['noite', 'Noite'], ['oceano', 'Oceano'], ['cafe', 'Café']];

export function applyTheme(id = localStorage.getItem(KEY)) {
  document.documentElement.dataset.theme = THEMES.some(([k]) => k === id) ? id : 'classico';
  $('meta[name=theme-color]').content = getComputedStyle(document.documentElement).getPropertyValue('--bar').trim();
}
export const themePicker = () => seg(THEMES, document.documentElement.dataset.theme, (id) => { localStorage.setItem(KEY, id); applyTheme(id); }, 'Tema');
export const themeModal = () => modal('Tema', h('div', { class: 'stack' }, themePicker(), h('p', { class: 'muted' }, 'Aplica-se só a este dispositivo.')));
