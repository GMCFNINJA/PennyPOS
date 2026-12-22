// Instalação da PennyPOS no ecrã principal (PWA).
import { h, btn, modal } from './ui.js';

let prompt = null; const slots = new Set();
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const refresh = () => { for (const b of slots) { if (b.isConnected) b.hidden = installed() || !(prompt || ios); } };

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e; refresh(); });
addEventListener('appinstalled', () => { prompt = null; refresh(); });

// Só aparece quando o browser permite instalar; no iPhone mostra as instruções.
export function installButton() {
  slots.clear();
  const b = btn('Instalar no telemóvel ou computador', async () => {
    if (prompt) { const p = prompt; prompt = null; await p.prompt(); refresh(); return; }
    modal('Instalar no iPhone ou iPad', h('ol', { class: 'steps' }, h('li', null, 'No Safari, toque em Partilhar.'), h('li', null, 'Escolha «Adicionar ao ecrã principal».'), h('li', null, 'Abra a PennyPOS pelo novo ícone e associe-a com um código: a aplicação instalada não partilha a associação do Safari.')));
  }, 'link', { hidden: installed() || !(prompt || ios) });
  slots.add(b); return b;
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn(e));
