// Utilitários puros (sem DOM), também usados nos testes.
export const uuid = () => crypto.randomUUID();
export const eur = (c) => `${c < 0 ? '−' : ''}${Math.floor(Math.abs(c) / 100).toLocaleString('pt-PT')},${String(Math.abs(c) % 100).padStart(2, '0')} €`;

// "12,50" | "12.5" | "1.234,50" → cêntimos; null se inválido.
export function parseEur(s) {
  let t = String(s ?? '').replace(/[€\s]/g, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  if (!/^\d{1,8}(\.\d{0,2})?$/.test(t)) return null;
  const [e, c = ''] = t.split('.');
  return Number(e) * 100 + Number(c.padEnd(2, '0'));
}
export const toInput = (c) => (c / 100).toFixed(2).replace('.', ',');

export const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const byName = (a, b) => a.name.localeCompare(b.name, 'pt', { sensitivity: 'base', numeric: true });

// Personalizações ----------------------------------------------------------------
// Mesmas regras de app.price_options; o servidor volta sempre a validar.
export function priceSelection(product, sel) {
  const { sections, groups = [] } = product.options ?? {};
  const n = sections ? sel.sections : 0;
  let cents = product.price_cents + (sections ? sections.prices[n - 1] : 0);
  const errors = []; const lines = sections ? [`${sections.label}s: ${n}`] : [];
  for (let s = 0; s <= n; s++) {
    for (const g of groups) {
      if ((g.scope === 'section') !== s > 0) continue;
      const prefix = s ? `${sections.label} ${s} - ` : '';
      let total = 0;
      for (const o of g.options) {
        const q = sel.choices.filter((c) => c.group === g.id && c.option === o.id && (c.section || 0) === s).reduce((t, c) => t + c.qty, 0);
        if (!q) continue;
        total += q; cents += q * o.price_cents;
        lines.push(`${prefix}${g.name}: ${o.name}${q > 1 ? ` x${q}` : ''}`);
      }
      if (total < g.min || total > g.max) errors.push(`${prefix}${g.name}: ${rule(g)}`);
    }
  }
  return { cents, errors, lines };
}
export function rule(g) {
  if (g.min === g.max) return `escolha ${g.min}`;
  return g.min ? `escolha entre ${g.min} e ${g.max}` : `opcional, até ${g.max}`;
}

// Divisão por itens: mesma fórmula de app.quote_items, com o desconto repartido.
export const openQty = (i) => Math.max(i.qty - i.cancelled_qty - Number(i.paid_qty), 0);
export function quoteItems(account, picked) { // picked: Map(itemId → qty)
  const balance = account.total_cents - account.paid_cents;
  let sum = 0; let rest = 0;
  for (const i of account.items) {
    const q = picked.get(i.id) || 0;
    rest += openQty(i) - q;
    if (q) sum += Math.round((q * i.unit_cents * account.total_cents) / Math.max(account.gross_cents, 1));
  }
  if (!picked.size) return 0;
  return sum > balance || (rest === 0 && balance - sum <= account.items.length) ? balance : sum;
}

// Datas no fuso do restaurante -----------------------------------------------------
export const localDay = (tz, d = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(d);
export const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const fmtTime = (iso, tz) => new Intl.DateTimeFormat('pt-PT', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
// Recente: dia da semana; mais antiga: dia e mês; muito antiga: data completa.
export function fmtDay(iso, tz, now = new Date()) {
  const day = localDay(tz, new Date(iso)); const today = localDay(tz, now);
  const diff = Math.round((Date.parse(today) - Date.parse(day)) / 864e5);
  if (diff === 0) return 'Hoje';
  if (diff === 1) return 'Ontem';
  const o = diff < 7 ? { weekday: 'long' } : diff < 330 ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' };
  const s = new Intl.DateTimeFormat('pt-PT', { ...o, timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
  return s[0].toUpperCase() + s.slice(1);
}

// Catálogo Olá: a chave é o nome do ficheiro de imagem, como no SQL.
export function parseOla(json) {
  if (!Array.isArray(json) || !json.length) throw new Error('Catálogo inválido.');
  return json.map((p) => {
    if (!p?.nome || typeof p.preco !== 'number') throw new Error('Catálogo inválido.');
    return { key: (p.imagem ? p.imagem.split('/').pop() : p.nome).toLowerCase(), name: p.nome, price_cents: Math.round(p.preco * 100), image_url: p.imagem ?? null };
  });
}
