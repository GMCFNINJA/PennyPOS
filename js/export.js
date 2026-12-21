// Exportação para CSV e Excel (.xlsx gerado no browser, sem dependências).
// sheets: [{ name, rows: [[cabeçalhos], [valores]…] }]. Números seguem como números.
const enc = new TextEncoder();

export function toCsv(rows) { // separador ; e vírgula decimal: abre corretamente no Excel em português
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return String(v).replace('.', ',');
    let s = typeof v === 'boolean' ? (v ? 'Sim' : 'Não') : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // impede que texto seja interpretado como fórmula
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `\ufeff${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}

const xml = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const col = (n) => (n >= 26 ? col(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26));
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function toXlsx(sheets) {
  const sheet = (rows) => `${HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${(rows[0] ?? ['']).map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(50, Math.max(10, ...rows.slice(0, 200).map((r) => String(r[i] ?? '').length + 2)))}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => {
    const ref = `${col(x)}${y + 1}`; if (v === null || v === undefined || v === '') return '';
    if (typeof v === 'number') return `<c r="${ref}" s="${Number.isInteger(v) ? 0 : 2}"><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr" s="${y ? 0 : 1}"><is><t xml:space="preserve">${xml(typeof v === 'boolean' ? (v ? 'Sim' : 'Não') : v)}</t></is></c>`;
  }).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'; const P = 'http://schemas.openxmlformats.org/package/2006';
  return zip({
    '[Content_Types].xml': `${HEAD}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${HEAD}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${HEAD}<Relationships xmlns="${P}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/><xf xfId="0" numFmtId="4" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(s.rows)])),
  });
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) { // ZIP sem compressão
  const out = []; const dir = []; let pos = 0; const rec = (sig, fields) => { const b = new DataView(new ArrayBuffer(4 + fields.reduce((t, [s]) => t + s, 0))); b.setUint32(0, sig, true); let p = 4; for (const [s, v] of fields) { if (s === 2) b.setUint16(p, v, true); else b.setUint32(p, v, true); p += s; } return new Uint8Array(b.buffer); };
  const put = (list, ...bs) => { for (const b of bs) list.push(b); }; const size = (l) => l.reduce((t, b) => t + b.length, 0);
  for (const [name, text] of Object.entries(files)) {
    const n = enc.encode(name); const d = enc.encode(text); const c = crc32(d); const common = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, c], [4, d.length], [4, d.length], [2, n.length], [2, 0]];
    put(dir, rec(0x02014b50, [[2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, pos]]), n); const h = rec(0x04034b50, common); put(out, h, n, d); pos += h.length + n.length + d.length;
  }
  const k = Object.keys(files).length; const ds = size(dir); return new Blob([...out, ...dir, rec(0x06054b50, [[2, 0], [2, 0], [2, k], [2, k], [4, ds], [4, pos], [2, 0]])], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export function download(name, data, type = 'text/csv;charset=utf-8') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
