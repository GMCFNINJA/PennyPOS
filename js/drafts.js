// Rascunhos por mesa, guardados no dispositivo até o servidor confirmar a gravação.
import { rpc } from './api.js';
import { state, sessionId } from './session.js';
import { uuid } from './util.js';

const key = (table) => `pp.draft.${state.restaurant.id}.${table}`;
export const drafts = {
  get(table) { try { return JSON.parse(localStorage.getItem(key(table))); } catch { return null; } },
  put(table, d) { if (d.items.length) localStorage.setItem(key(table), JSON.stringify(d)); else localStorage.removeItem(key(table)); },
  add(table, item) { const d = this.get(table) ?? { batch: uuid(), sent: false, items: [] }; d.items.push({ id: uuid(), ...item }); this.put(table, d); },
  remove(table, id) { const d = this.get(table); d.items = d.items.filter((i) => i.id !== id); this.put(table, d); },
  clear(table) { localStorage.removeItem(key(table)); },
};

// O que sobrar depois de retirar os itens já guardados segue num novo lote.
function settle(table, savedIds) {
  const d = drafts.get(table); if (!d) return 0;
  const left = d.items.filter((i) => !savedIds.includes(i.id));
  drafts.put(table, { batch: uuid(), sent: false, items: left });
  return left.length;
}

// Se a última gravação ficou sem resposta, pergunta ao servidor antes de fazer qualquer coisa.
export async function reconcile(table) {
  const d = drafts.get(table);
  if (!d?.sent) return false;
  const r = await rpc('operation_status', { p_id: d.batch });
  if (r) { settle(table, r.item_ids); return true; }
  drafts.put(table, { ...d, sent: false });
  return false;
}

export async function saveDrafts(table) {
  let result;
  for (let round = 0; round < 3; round++) {
    const d = drafts.get(table); if (!d?.items.length) return result;
    drafts.put(table, { ...d, sent: true });
    try {
      result = await rpc('save_order', { p_table: table, p_session: sessionId, p_batch: d.batch, p_items: d.items.map(({ id, product_id, name, qty, unit_cents, selections, notes }) => ({ id, product_id, name, qty, unit_cents, selections, notes })) });
    } catch (e) {
      if (e.code !== 'NETWORK') drafts.put(table, { ...d, sent: false }); // recusado: nada foi gravado
      throw e;
    }
    if (!settle(table, result.item_ids)) return result;
  }
  return result;
}
