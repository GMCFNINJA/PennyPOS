// Apoio aos testes no browser (usa o Edge ou o Chrome já instalado).
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';
import { createRestaurant } from './db.mjs';

export const shots = process.env.SHOTS ?? fileURLToPath(new URL('./shots/', import.meta.url)); mkdirSync(shots, { recursive: true });

export async function setup({ restaurant = true } = {}) {
  const [srv, browser] = await Promise.all([startServer(), chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome') })]);
  const A = restaurant && await createRestaurant(srv.db, 'Tasca do Zé'); const errors = [];
  if (A) await srv.db.admin(`update auth.users set password = 'segredo'`);
  const ctx = {
    srv, browser, A, errors,
    async page({ mobile = false, paired = true, images = false } = {}) {
      const c = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 820 }, hasTouch: mobile, isMobile: mobile, locale: 'pt-PT', acceptDownloads: true });
      if (!images) await c.route(/githubusercontent.*produtos/, (r) => r.abort());
      if (A && paired) { const token = await A.boss.rpc('register_device', { p_name: 'Teste' }); await c.addInitScript((t) => { if (!localStorage.getItem('pp.device')) localStorage.setItem('pp.device', t); }, token); }
      const p = await c.newPage(); p.setDefaultTimeout(9000);
      p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|WebSocket|net::/.test(m.text())) errors.push(m.text()); });
      await p.goto(srv.url); return p;
    },
    async close() { await browser.close(); await srv.close(); },
  };
  return ctx;
}
export const b = (p, name, exact = true) => p.getByRole('button', { name, exact });
export async function login(p, who, mode) { await b(p, new RegExp(`^${who}`)).click(); await p.getByLabel('Palavra-passe').fill('segredo'); await b(p, 'Entrar').click(); if (mode) await b(p, new RegExp(`^${mode}`)).click(); }
export const table = (p, n) => p.locator(`[data-table="${n}"]`);
export async function add(p, name, notes) { await p.locator('.product', { hasText: name }).first().click(); if (notes) await p.getByLabel('Notas (opcional)').fill(notes); await b(p, /^Adicionar por/).click(); }
