// Ponte de impressão contra uma impressora TCP simulada (sem impressora física).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encode, wrap, render } from '../bridge/escpos.mjs';
import { printNetwork } from '../bridge/pennypos-bridge.mjs';
import { startServer } from './server.mjs';
import { createRestaurant, uuid } from './db.mjs';

// mode: ok | silent (não responde a consultas) | nopaper
async function printer(mode = 'ok') {
  const p = { mode, jobs: [] };
  p.server = net.createServer((s) => { let doc = []; s.on('error', () => {}); s.on('data', (d) => {
    const q = d.subarray(0, 2).toString('hex');
    if (q === '1004' && d.length === 3) { if (p.mode !== 'silent') s.write(Buffer.from([d[2] === 4 && p.mode === 'nopaper' ? 0x72 : 0x12])); return; }
    if (d.length >= 3 && d.subarray(-3).equals(Buffer.from([0x1d, 0x72, 1]))) { doc.push(d.subarray(0, -3)); if (p.mode !== 'silent') s.write(Buffer.from([0])); return; }
    doc.push(d);
  }); s.on('close', () => { const b = Buffer.concat(doc); if (b.length) p.jobs.push(b); }); });
  await new Promise((r) => { p.server.listen(0, '127.0.0.1', r); }); p.address = `127.0.0.1:${p.server.address().port}`; return p;
}
const wait = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('tempo esgotado'); await new Promise((r) => { setTimeout(r, 100); }); } };

let srv, A, prn, child; const dir = mkdtempSync(join(tmpdir(), 'pp-bridge-'));
before(async () => { srv = await startServer(); A = await createRestaurant(srv.db); prn = await printer(); });
after(async () => { child?.kill(); prn.server.close(); await srv.close(); rmSync(dir, { recursive: true, force: true }); });

test('codificação CP858, sem comandos injetados por notas', () => {
  assert.deepEqual([...encode('çãé€Õ')], [0x87, 0xc6, 0x82, 0xd5, 0xe5]);
  assert.deepEqual([...encode('a\x1b@\nb')], [0x61, 0x3f, 0x40, 0x3f, 0x62]);
  assert.deepEqual(wrap('um dois tresquatrocinco', 8), ['um dois', 'tresquat', 'rocinco']);
});

test('talão de cozinha: nota logo abaixo do produto, sem preços', () => {
  const t = render({ type: 'kitchen', place: 'TAKEAWAY - TA 1', date: '01/01/2027', time: '12:30:45', items: [{ qty: 1, name: 'Bife', notes: 'sem sal', options: ['Ponto: Mal'] }, { qty: 2, name: 'Sopa', notes: null, options: [] }] }).toString('latin1');
  assert.ok(t.indexOf('1 x Bife') < t.indexOf('NOTA: sem sal') && t.indexOf('NOTA: sem sal') < t.indexOf('2 x Sopa')); assert.equal(t.match(/NOTA/g).length, 1); assert.match(t, /TAKEAWAY[\s\S]*12:30:45/); assert.ok(!t.includes('\xd5'));
});

test('impressora: confirma, envia sem confirmação e recusa sem papel ou desligada', async () => {
  const p = await printer(); assert.equal(await printNetwork(p.address, Buffer.from('abc')), 'confirmed'); await wait(() => p.jobs.length === 1); assert.equal(p.jobs[0].toString(), 'abc');
  p.mode = 'silent'; assert.equal(await printNetwork(p.address, Buffer.from('x')), 'sent');
  p.mode = 'nopaper'; await assert.rejects(printNetwork(p.address, Buffer.from('y')), /sem papel/); assert.ok(!p.jobs.some((j) => j.includes('y')));
  p.server.close(); await assert.rejects(printNetwork('127.0.0.1:1', Buffer.from('z')), /Sem ligação/);
});

test('ponte completa: associar, imprimir uma vez, falhar, tentar de novo, reimprimir', async () => {
  await A.boss.rpc('save_printers', { p: ['kitchen', 'counter'].map((target) => ({ target, connection: 'network', address: prn.address, columns: 42 })) });
  const { code } = await A.boss.rpc('create_pairing_code', { p_kind: 'bridge' });
  child = spawn(process.execPath, [fileURLToPath(new URL('../bridge/pennypos-bridge.mjs', import.meta.url)), '--pair', code], { env: { ...process.env, PENNYPOS_URL: srv.url, PENNYPOS_KEY: 'k', PENNYPOS_BRIDGE_CONFIG: join(dir, 'c.json') } });
  const bife = await A.product({ name: 'Bife à Maré', price_cents: 1000, kitchen: true }); const state = async (id) => (await A.boss.rpc('list_print_jobs')).find((j) => j.id === id);
  const o = await A.order(A.waiter, A.table['Mesa 1'], [[bife, 1, { notes: 'mal passado' }]]); const id = o.print_job_id;
  await wait(async () => (await state(id)).status === 'confirmed'); await wait(() => prn.jobs.length === 1);
  prn.mode = 'nopaper'; const o2 = await A.order(A.waiter, A.table['Mesa 1'], [[bife]]); const j2 = await wait(async () => { const j = await state(o2.print_job_id); return j.status === 'failed' && j; }); assert.match(j2.last_error, /sem papel/); assert.equal(prn.jobs.length, 1);
  prn.mode = 'ok'; await A.waiter.rpc('retry_print', { p_job: j2.id }); await wait(async () => (await state(j2.id)).status === 'confirmed'); assert.equal((await state(j2.id)).attempts, 2);
  await A.boss.rpc('retry_print', { p_job: id }); await wait(async () => (await state(id)).attempts === 2 && (await state(id)).status === 'confirmed'); await wait(() => prn.jobs.length === 3); assert.ok(prn.jobs[2].includes(encode('REIMPRESSÃO')));
  srv.drop('bridge_report', 'before'); await A.boss.rpc('set_customer_nif', { p_account: o.account_id, p_nif: '123456789', p_session: uuid() }); const d = await A.boss.rpc('print_document', { p_id: uuid(), p_account: o.account_id }); await wait(async () => (await state(d.id)).status === 'confirmed'); await wait(() => prn.jobs.length === 4); assert.ok(prn.jobs[3].includes(encode('NÃO COMPROVA'))); assert.ok(prn.jobs[3].includes(encode('123456789'))); assert.ok(prn.jobs[3].includes(encode('20,00 €')));
  assert.equal((await A.boss.rpc('get_account', { p_account: o.account_id })).items.length, 2);
});

test('impressora do Windows inexistente falha com mensagem clara', { skip: process.platform !== 'win32' }, async () => {
  const { printWindows } = await import('../bridge/pennypos-bridge.mjs'); await assert.rejects(printWindows('Impressora Que Nao Existe', Buffer.from('x')), /nao foi encontrada/);
});
