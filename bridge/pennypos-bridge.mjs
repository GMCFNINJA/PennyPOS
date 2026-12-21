// Ponte de impressão PennyPOS: corre num computador do restaurante, recolhe os trabalhos
// no Supabase e envia-os às impressoras. Requer apenas Node.js 18+.
//   node pennypos-bridge.mjs --pair CÓDIGO   (uma vez, com o código criado no Dashboard)
//   node pennypos-bridge.mjs                 (deixar a correr)
import net from 'node:net';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from './escpos.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const FILE = process.env.PENNYPOS_BRIDGE_CONFIG ?? join(here, 'bridge-config.json');
const app = readFileSync(join(here, '..', 'js', 'config.js'), 'utf8');
const pick = (n) => app.match(new RegExp(`${n} = '([^']+)'`))[1];
const URL_ = process.env.PENNYPOS_URL ?? pick('SUPABASE_URL');
const KEY = process.env.PENNYPOS_KEY ?? pick('SUPABASE_KEY');
const log = (...a) => console.log(new Date().toLocaleTimeString('pt-PT'), ...a);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function rpc(fn, args) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(15000) });
  const t = await r.text(); const j = t ? JSON.parse(t) : null;
  if (!r.ok) throw Object.assign(new Error(j?.message ?? `HTTP ${r.status}`), { hint: j?.hint });
  return j;
}

// Impressora de rede (porta 9100). Pergunta o estado antes e depois: só há confirmação
// quando a própria impressora responde; caso contrário o trabalho fica como "enviado".
export function printNetwork(address, data) {
  const [host, port = '9100'] = address.split(':');
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port: Number(port) }); let waiting = null; let failed = null;
    const fail = (m) => { failed ??= new Error(m); waiting?.(null); reject(failed); s.destroy(); };
    s.setTimeout(20000, () => fail('A impressora não respondeu.'));
    s.on('error', (e) => fail(`Sem ligação à impressora ${address} (${e.code ?? e.message}).`));
    s.on('data', (d) => { waiting?.(d[0]); });
    const ask = (bytes, ms) => new Promise((r) => { const t = setTimeout(() => { waiting = null; r(null); }, ms); waiting = (v) => { clearTimeout(t); waiting = null; r(v); }; s.write(Buffer.from(bytes)); });
    s.on('connect', async () => {
      const paper = await ask([0x10, 0x04, 4], 1000); if (failed) return;
      if (paper !== null && (paper & 0x60) === 0x60) { fail('Impressora sem papel.'); return; }
      if (paper !== null) { const off = await ask([0x10, 0x04, 2], 1000); if (failed) return; if (off !== null && off & 0x04) { fail('Tampa da impressora aberta.'); return; } }
      s.write(data);
      const done = await ask([0x1d, 0x72, 1], paper === null ? 1500 : 10000); if (failed) return;
      if (done !== null && (done & 0x0c) === 0x0c) { fail('O papel acabou durante a impressão. Verifique o talão.'); return; }
      s.end(); resolve(done === null ? 'sent' : 'confirmed');
    });
  });
}

// Impressora instalada no Windows (USB): envio RAW pelo spooler. O Windows não confirma o papel.
export function printWindows(name, data) {
  const dir = mkdtempSync(join(tmpdir(), 'pennypos-')); const file = join(dir, 'job.bin'); writeFileSync(file, data);
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'raw-print.ps1'), '-PrinterName', name, '-Path', file], { windowsHide: true });
    let err = ''; p.stderr.on('data', (d) => { err += d; }); p.stdout.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => { rmSync(dir, { recursive: true, force: true }); if (code === 0) resolve('sent'); else reject(new Error(err.trim().split('\n')[0] || 'Falha na impressora do Windows.')); });
  });
}

async function handle(token, job) {
  let status; let error = null;
  try {
    const data = render(job.payload, { columns: job.printer.columns, reprint: job.reprint, logo: job.logo });
    status = await (job.printer.connection === 'network' ? printNetwork : printWindows)(job.printer.address, data);
  } catch (e) { status = 'failed'; error = e.message; }
  log(`${job.payload.type} ${job.payload.place ?? ''} → ${status}${error ? `: ${error}` : ''}`);
  // O relatório é repetido até chegar; a impressão nunca é repetida aqui.
  for (let i = 0; i < 20; i++) {
    try { await rpc('bridge_report', { p_token: token, p_job: job.id, p_attempt: job.attempt, p_status: status, p_error: error }); return; } catch (e) { if (e.hint) { log(e.message); return; } await sleep(3000); }
  }
}

async function main() {
  const i = process.argv.indexOf('--pair');
  if (i > 0) {
    const r = await rpc('pair_device', { p_code: process.argv[i + 1] ?? '', p_name: `Ponte ${hostname()}` });
    if (r.kind !== 'bridge') throw new Error('Este código é para telemóveis/computadores. Crie um código em Dashboard › Impressoras.');
    writeFileSync(FILE, JSON.stringify({ token: r.token })); log('Ponte associada ao restaurante.');
  }
  if (!existsSync(FILE)) throw new Error('Ponte por associar. Crie um código em Dashboard › Impressoras e execute: node pennypos-bridge.mjs --pair CÓDIGO');
  const { token } = JSON.parse(readFileSync(FILE, 'utf8')); log('À espera de trabalhos de impressão…');
  let down = false;
  for (;;) {
    try {
      const { jobs } = await rpc('bridge_poll', { p_token: token });
      if (down) { down = false; log('Ligação restabelecida.'); }
      for (const j of jobs) await handle(token, j); // em série: preserva a ordem dos talões
      if (!jobs.length) await sleep(2000);
    } catch (e) {
      if (e.hint === 'DEVICE_REVOKED') throw e;
      if (!down) { down = true; log('Sem ligação ao servidor:', e.message); }
      await sleep(5000);
    }
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e.message); process.exit(1); });
