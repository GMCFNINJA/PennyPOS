// Dashboard: salas, mesas e disposição por arrastar e largar.
import { rpc } from './api.js';
import { h, fill, btn, action, field, input, select, formModal, confirmBox, toast, showError, empty } from './ui.js';

let room = null;
export async function roomsPage(el) {
  const f = await rpc('load_floor'); const again = () => roomsPage(el).catch(showError); if (!f.rooms.some((r) => r.id === room)) room = f.rooms[0]?.id; const cur = f.rooms.find((r) => r.id === room);
  const roomModal = (r) => { const n = input({ value: r?.name ?? '', required: true, maxLength: 40, autofocus: true }); formModal(r ? 'Renomear sala' : 'Nova sala', field('Nome', n), 'Guardar', async (m) => { room = await rpc('save_room', { p_id: r?.id ?? null, p_name: n.value }); m.close(true); again(); }); };
  const tableModal = (t) => { const n = input({ value: t?.name ?? '', required: true, maxLength: 30, autofocus: true }); const k = select([['physical', 'Mesa física'], ['takeaway', 'Takeaway (virtual)']], t?.kind ?? 'physical'); const r = select(f.rooms.map((x) => [x.id, x.name]), t?.room_id ?? room);
    formModal(t ? 'Editar mesa' : 'Nova mesa', [field('Nome', n), field('Tipo', k), field('Sala', r)], 'Guardar', async (m) => { await rpc('save_table', { p_id: t?.id ?? null, p_room: r.value, p_name: n.value, p_kind: k.value }); m.close(true); again(); }, { extra: t && action('Apagar mesa', async () => { if (await confirmBox('Apagar mesa', `Apagar «${t.name}»? O histórico é preservado.`, 'Apagar')) { await rpc('delete_table', { p_id: t.id }); document.querySelectorAll('.modal-wrap').forEach((x) => x.remove()); again(); } }, 'danger') }); };
  const map = h('div', { class: 'map edit' });
  const save = async (t) => { try { await rpc('move_tables', { p_positions: [{ id: t.id, x: t.x, y: t.y }] }); } catch (e) { showError(e); again(); } };
  const place = (n, t) => { n.style.cssText = `--x:${t.x}%;--y:${t.y}%`; };
  for (const t of f.tables.filter((x) => x.room_id === room)) {
    let drag = null;
    const node = h('button', { type: 'button', class: `table neutral ${t.kind}`, 'aria-label': `${t.name}. Arraste ou use as setas para mover, Enter para editar.`,
      onpointerdown: (e) => { drag = { x: e.clientX, y: e.clientY, tx: Number(t.x), ty: Number(t.y), moved: false }; node.setPointerCapture(e.pointerId); },
      onpointermove: (e) => { if (!drag) return; const r = map.getBoundingClientRect(); const dx = e.clientX - drag.x; const dy = e.clientY - drag.y; if (!drag.moved && Math.hypot(dx, dy) < 5) return; drag.moved = true; const snap = (v, max) => Math.round(Math.min(Math.max(v, 0), max)); t.x = snap(drag.tx + (dx / r.width) * 100, 100 - (node.offsetWidth / r.width) * 100); t.y = snap(drag.ty + (dy / r.height) * 100, 100 - (node.offsetHeight / r.height) * 100); place(node, t); },
      onpointerup: () => { const d = drag; drag = null; if (d?.moved) { node.dataset.skip = '1'; save(t); setTimeout(() => { delete node.dataset.skip; }); } }, onpointercancel: () => { drag = null; },
      onclick: () => { if (!node.dataset.skip) tableModal(t); },
      onkeydown: (e) => { const d = { ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, -2], ArrowDown: [0, 2] }[e.key]; if (!d) return; e.preventDefault(); t.x = Math.min(Math.max(Number(t.x) + d[0], 0), 90); t.y = Math.min(Math.max(Number(t.y) + d[1], 0), 88); place(node, t); save(t); } }, h('strong', null, t.name), h('span', null, t.kind === 'takeaway' ? 'Takeaway' : 'Mesa'));
    place(node, t); map.append(node);
  }
  if (!map.children.length) map.append(empty(cur ? 'Esta sala ainda não tem mesas.' : 'Crie a primeira sala.'));
  fill(el, h('div', { class: 'bar' }, btn('Nova sala', () => roomModal(null)), cur && btn('Nova mesa', () => tableModal(null), 'primary'), cur && btn('Renomear sala', () => roomModal(cur)), cur && action('Apagar sala', async () => { if (await confirmBox('Apagar sala', `Apagar «${cur.name}» e as suas mesas? Só é possível sem contas ativas.`, 'Apagar')) { await rpc('delete_room', { p_id: cur.id }); toast('Sala apagada.', 'ok'); again(); } }, 'danger')),
    h('nav', { class: 'chips', 'aria-label': 'Salas' }, f.rooms.map((r) => h('button', { type: 'button', 'aria-pressed': String(r.id === room), onclick: () => { room = r.id; again(); } }, r.name))), h('p', { class: 'muted' }, 'Arraste as mesas para as organizar. Toque numa mesa para a editar.'), map);
}
