// Temas, instalação (PWA) e NIF.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { setup, login, table, add, b, shots } from './browser.mjs';

let t, A;
before(async () => { t = await setup(); A = t.A; await A.product({ name: 'Bife', price_cents: 1000, kitchen: true }); });
after(() => t.close());

const lum = (c) => { const v = c.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
const hex = (s) => { const x = s.trim().slice(1); return (x.length === 3 ? [...x].map((c) => c + c) : x.match(/../g)).map((y) => parseInt(y, 16)); };
const ratio = (a, z) => { const [x, y] = [lum(hex(a)), lum(hex(z))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('temas: contraste de texto, persistência e ecrãs', async () => {
  const p = await t.page(); await b(p, 'Tema').click();
  for (const [id, name] of [['classico', 'Clássico'], ['noite', 'Noite'], ['oceano', 'Oceano'], ['cafe', 'Café']]) {
    await b(p, name).click(); assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), id);
    const v = await p.evaluate(() => { const s = getComputedStyle(document.documentElement); return Object.fromEntries(['ink', 'muted', 'bg', 'card', 'soft', 'accent', 'on', 'free', 'free-bg', 'free-ink', 'busy', 'busy-bg', 'busy-ink', 'warn', 'warn-bg', 'free-solid', 'busy-solid', 'bar', 'bar-ink', 'tile', 'tile-ink'].map((k) => [k, s.getPropertyValue(`--${k}`)])); });
    for (const [f, g] of [['ink', 'bg'], ['ink', 'card'], ['ink', 'soft'], ['muted', 'bg'], ['muted', 'card'], ['muted', 'soft'], ['on', 'accent'], ['bar-ink', 'bar'], ['tile-ink', 'tile'], ['muted', 'tile'], ['free', 'free-bg'], ['free', 'card'], ['free-ink', 'free-bg'], ['busy', 'busy-bg'], ['busy', 'card'], ['busy-ink', 'busy-bg'], ['warn', 'warn-bg']]) assert.ok(ratio(v[f], v[g]) >= 4.5, `${id}: ${f}/${g} = ${ratio(v[f], v[g]).toFixed(2)}`);
    for (const g of ['free-solid', 'busy-solid']) assert.ok(ratio('#ffffff', v[g]) >= 4.5, `${id}: branco/${g}`);
    assert.equal(await p.locator('meta[name=theme-color]').getAttribute('content'), v.bar.trim());
  }
  await b(p, 'Noite').click(); await p.reload(); assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'noite');
  await login(p, 'Rita', 'Modo Loja'); await table(p, 'Mesa 1').click(); await add(p, 'Bife', 'sem sal'); await p.screenshot({ path: `${shots}/tema-noite.png` }); await b(p, 'Guardar e sair').click(); await table(p, 'Mesa 1').waitFor();
  for (const [id, name] of [['oceano', 'Oceano'], ['cafe', 'Café']]) { await p.evaluate((x) => { document.documentElement.dataset.theme = x; }, id); await p.waitForTimeout(200); await p.screenshot({ path: `${shots}/tema-${id}.png` }); assert.ok(name); }
  await p.evaluate(() => { document.documentElement.dataset.theme = 'noite'; }); await b(p, 'Dashboard').click(); await b(p, 'Relatórios').click(); await p.locator('.chart').waitFor(); await p.screenshot({ path: `${shots}/tema-noite-relatorios.png` }); await b(p, 'Configurações').click(); await p.getByLabel('NIF').waitFor(); await p.screenshot({ path: `${shots}/configuracoes.png`, fullPage: true });
  await p.context().close();
});

test('NIF do restaurante e do cliente no documento', async () => {
  const p = await t.page({ mobile: true }); await login(p, 'Rita', 'Modo Dashboard'); await b(p, 'Configurações').click();
  await p.getByLabel('NIF').fill('123456780'); await b(p, 'Guardar').click(); await p.getByText('NIF inválido').waitFor(); await p.getByLabel('NIF').fill('PT 500 000 000'); await b(p, 'Guardar').click(); await p.getByText('Configurações guardadas').waitFor();
  await b(p, 'Modo Loja').click(); await table(p, 'Mesa 1').click(); await p.locator('.cart-toggle').click(); await b(p, 'Conta').click();
  await b(p, 'NIF do cliente').click(); await p.getByRole('textbox', { name: 'NIF do cliente' }).fill('123456780'); await b(p, 'Guardar NIF').click(); await p.getByText('NIF inválido').waitFor(); await p.getByRole('textbox', { name: 'NIF do cliente' }).fill('123 456 789'); await b(p, 'Guardar NIF').click(); await b(p, 'NIF do cliente: 123456789').waitFor();
  await b(p, 'Mostrar ao cliente').click(); const doc = p.locator('.receipt'); await doc.getByText('NIF: 500000000').waitFor(); await doc.getByText('NIF do cliente').waitFor(); assert.match(await doc.innerText(), /123456789/); assert.match(await doc.innerText(), /sem valor fiscal/); await p.screenshot({ path: `${shots}/telemovel-nif.png` });
  await p.context().close();
});

test('PWA: manifesto, ícones, lista de ficheiros completa e abertura sem rede', async () => {
  const root = new URL('../', import.meta.url); const sw = readFileSync(new URL('sw.js', root), 'utf8');
  for (const f of readdirSync(new URL('js/', root)).filter((x) => x.endsWith('.js'))) assert.ok(sw.includes(`'${f.slice(0, -3)}'`), `sw.js não inclui ${f}`);
  for (const f of readdirSync(new URL('css/', root))) assert.ok(sw.includes(`'css/${f}'`), `sw.js não inclui ${f}`);
  const p = await t.page({ mobile: true }); await p.evaluate(() => navigator.serviceWorker.ready); await p.waitForFunction(() => navigator.serviceWorker.controller);
  const cdp = await p.context().newCDPSession(p); const m = await cdp.send('Page.getAppManifest'); assert.deepEqual(m.errors, []); const { installabilityErrors: e } = await cdp.send('Page.getInstallabilityErrors'); assert.deepEqual(e.filter((x) => x.errorId !== 'in-incognito'), []);
  const sizes = await p.evaluate((icons) => Promise.all(icons.map(async (i) => { const g = new Image(); g.src = i.src; await g.decode(); return `${g.naturalWidth}x${g.naturalHeight}` === i.sizes; })), JSON.parse(m.data).icons); assert.ok(sizes.every(Boolean));
  await login(p, 'Rita', 'Modo Loja'); await table(p, 'Mesa 1').waitFor();
  const cached = await p.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat()); assert.ok(cached.length > 20); assert.ok(!cached.some((u) => /rest\/v1|auth\/v1|functions/.test(u)), 'nenhum dado do servidor em cache');
  await p.context().setOffline(true); await p.reload(); await p.locator('#offline').waitFor({ state: 'visible' }); await p.screenshot({ path: `${shots}/pwa-offline.png` });
  await p.context().setOffline(false); await p.getByText('Quem está a entrar?').waitFor({ timeout: 20000 }); await p.locator('#offline').waitFor({ state: 'hidden' }); await p.context().close();
});

test('iPhone: a zona das horas e da bateria tem a cor da barra', async () => {
  const p = await t.page({ mobile: true }); await p.setViewportSize({ width: 393, height: 852 }); const cdp = await p.context().newCDPSession(p); await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } });
  assert.equal(await p.locator('meta[name=apple-mobile-web-app-status-bar-style]').getAttribute('content'), 'black-translucent');
  const strip = () => p.evaluate(() => { const s = getComputedStyle(document.body, '::before'); return `${s.height} ${s.backgroundColor}`; });
  assert.equal(await strip(), '59px rgb(0, 0, 0)'); await login(p, 'Rita', 'Modo Dashboard'); await p.getByText('Vendido hoje').waitFor(); await b(p, 'Produtos').click(); await p.locator('.products-list li').first().waitFor();
  assert.ok((await b(p, 'Modo Loja').boundingBox()).y >= 59, 'botões abaixo das horas'); await p.screenshot({ path: `${shots}/iphone-topo.png` });
  await p.evaluate(() => scrollTo(0, 500)); await p.waitForTimeout(200); await p.screenshot({ path: `${shots}/iphone-deslizar.png` });
  await b(p, 'Editar').nth(8).click(); assert.ok((await p.locator('.modal').boundingBox()).y >= 59, 'diálogo abaixo das horas'); await p.screenshot({ path: `${shots}/iphone-dialogo.png` });
  await p.evaluate(() => { document.documentElement.dataset.theme = 'oceano'; }); assert.equal(await strip(), '59px rgb(31, 71, 168)'); await p.context().close();
});

test('sem erros de JavaScript', () => assert.deepEqual(t.errors, []));
