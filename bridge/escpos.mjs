// Converte o conteúdo de um trabalho de impressão em bytes ESC/POS (código de página CP858).
const CP858 = {};
[...'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»'].forEach((c, i) => { CP858[c] = 0x80 + i; });
Object.assign(CP858, { Á: 0xb5, Â: 0xb6, À: 0xb7, ã: 0xc6, Ã: 0xc7, Ê: 0xd2, Ë: 0xd3, È: 0xd4, '€': 0xd5, Í: 0xd6, Î: 0xd7, Ï: 0xd8, Ì: 0xde, Ó: 0xe0, Ô: 0xe2, Ò: 0xe3, õ: 0xe4, Õ: 0xe5, Ú: 0xe9, Û: 0xea, Ù: 0xeb, '·': 0xfa, '°': 0xf8 });
const PLAIN = { '—': '-', '–': '-', '−': '-', '’': "'", '‘': "'", '“': '"', '”': '"', '…': '...', '\u00a0': ' ', '•': '*' };

export function encode(text) {
  const out = [];
  for (const c of text.normalize('NFC').replace(/[—–−’‘“”…\u00a0•]/g, (x) => PLAIN[x])) {
    const n = c.codePointAt(0);
    if (n >= 32 && n < 127) out.push(n); // carateres de controlo nunca chegam à impressora
    else if (CP858[c]) out.push(CP858[c]);
    else { const b = c.normalize('NFD').charCodeAt(0); out.push(b >= 32 && b < 127 ? b : 0x3f); }
  }
  return Buffer.from(out);
}

export function wrap(text, width) {
  const lines = []; let line = '';
  for (let w of String(text).split(/\s+/).filter(Boolean)) {
    while (w.length > width) { if (line) { lines.push(line); line = ''; } lines.push(w.slice(0, width)); w = w.slice(width); }
    if (line && line.length + 1 + w.length > width) { lines.push(line); line = w; } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines;
}
const eur = (c) => `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100)},${String(Math.abs(c) % 100).padStart(2, '0')} €`;
const METHOD = { cash: 'Dinheiro', card: 'Cartão' };

export function render(payload, { columns = 42, reprint = false, logo = null } = {}) {
  const parts = [Buffer.from([0x1b, 0x40, 0x1b, 0x74, 19])]; // iniciar, CP858
  const raw = (...b) => parts.push(Buffer.from(b));
  const style = ({ align = 0, bold = false, size = 1 }) => raw(0x1b, 0x61, align, 0x1b, 0x45, bold ? 1 : 0, 0x1d, 0x21, size === 2 ? 0x11 : size === 1.5 ? 0x01 : 0);
  const text = (t, s = {}) => { style(s); for (const l of wrap(t, s.size === 2 ? Math.floor(columns / 2) : columns)) { parts.push(encode(l)); raw(10); } };
  const indent = (t, n, s = {}) => { style(s); for (const l of wrap(t, columns - n)) { parts.push(encode(' '.repeat(n) + l)); raw(10); } };
  const row = (l, r, s = {}) => { style(s); const ls = wrap(l, columns - r.length - 1); if (!ls.length) ls.push(''); ls.forEach((x, i) => { parts.push(encode(i === ls.length - 1 ? x + ' '.repeat(columns - x.length - r.length) + r : x)); raw(10); }); };
  const rule = () => text('-'.repeat(columns));
  const p = payload;

  if (p.type === 'kitchen' || p.type === 'cancellation') {
    if (p.type === 'cancellation') text('*** CANCELAMENTO ***', { align: 1, bold: true, size: 2 });
    if (reprint) text('REIMPRESSÃO', { align: 1, bold: true });
    text(p.place, { align: 1, bold: true, size: 2 });
    text(`${p.date}  ${p.time}`, { align: 1 });
    rule();
    for (const i of p.items) {
      text(`${i.qty} x ${i.name}`, { bold: true, size: 1.5 });
      if (i.notes) indent(`NOTA: ${i.notes}`, 2, { bold: true });
      for (const o of i.options) indent(o, 2);
    }
    rule();
  } else if (p.type === 'account') {
    const r = p.restaurant;
    if (logo?.data) { // GS v 0: imagem 1-bit preparada no browser
      style({ align: 1 }); const wb = logo.width / 8;
      raw(0x1d, 0x76, 0x30, 0, wb & 255, wb >> 8, logo.height & 255, logo.height >> 8); parts.push(Buffer.from(logo.data, 'base64')); raw(10);
    }
    text(r.name, { align: 1, bold: true, size: 2 });
    text('Gerido por PennyPOS', { align: 1 });
    for (const x of [r.nif && `NIF: ${r.nif}`, r.phone, r.email, r.address]) if (x) text(x, { align: 1 });
    rule();
    text(p.title, { align: 1, bold: true });
    row(p.place, `Conta n.º ${p.number}`); text(`${p.date}  ${p.time}`);
    if (p.customer_nif) row('NIF do cliente', p.customer_nif);
    if (reprint) text('REIMPRESSÃO', { align: 1, bold: true });
    rule();
    for (const i of p.items) {
      text(i.name, { bold: true });
      if (i.notes) indent(`Nota: ${i.notes}`, 2);
      for (const o of i.options) indent(o, 2);
      row(`  ${i.qty} x ${eur(i.unit_cents)}`, eur(i.subtotal_cents));
    }
    rule();
    if (p.discount_cents) { row('Subtotal', eur(p.gross_cents)); row('Desconto', eur(-p.discount_cents)); }
    row('TOTAL', eur(p.total_cents), { bold: true, size: 1.5 });
    if (p.payment) {
      rule(); row(`${p.payment.kind === 'refund' ? 'DEVOLUÇÃO' : 'ESTE PAGAMENTO'} (${METHOD[p.payment.method]})`, eur(p.payment.amount_cents), { bold: true }); text(p.payment.time);
      for (const i of p.payment.items ?? []) row(`  ${i.qty} x ${i.name}`, eur(i.amount_cents));
    }
    if (p.payments.length) { rule(); for (const x of p.payments) row(`${x.time} ${x.kind === 'refund' ? 'Devolução ' : ''}${METHOD[x.method]}`, eur(x.kind === 'refund' ? -x.amount_cents : x.amount_cents)); }
    row('Pago', eur(p.paid_cents)); row('Saldo pendente', eur(p.balance_cents), { bold: true });
    rule();
    text('Documento sem valor fiscal', { align: 1 }); text(`PennyPOS v${p.version}`, { align: 1 });
  } else {
    text('TESTE DE IMPRESSÃO', { align: 1, bold: true, size: 2 }); text(p.place, { align: 1, bold: true });
    text(`${p.date}  ${p.time}`, { align: 1 }); text('áàâãç éê í óôõ ú ÁÀÂÃÇ ÉÊ Í ÓÔÕ Ú €', { align: 1 }); rule();
  }
  raw(0x1b, 0x64, 4, 0x1d, 0x56, 66, 0); // avançar papel e cortar
  return Buffer.concat(parts);
}
