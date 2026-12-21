// Criação do restaurante e todo o Dashboard, partindo de uma base de dados vazia.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, table, add, b, shots } from './browser.mjs';

let t, p; const go = async (n) => { await p.locator('.side').getByRole('button', { name: n, exact: true }).click(); await p.locator('.dash-main h1', { hasText: n }).waitFor(); await p.locator('.dash-main .loading').waitFor({ state: 'detached' }); };
before(async () => { t = await setup({ restaurant: false }); p = await t.page({ paired: false, images: true }); });
after(() => t.close());

test('criar restaurante com catálogo Olá', async () => {
  await b(p, 'Criar restaurante').click(); await p.getByLabel('Nome do restaurante').fill('Casa Nova'); await p.getByLabel('O seu nome').fill('Ana'); await p.getByLabel('Email', { exact: true }).fill('ana@teste.pt'); await p.getByLabel('Palavra-passe').fill('segredo123'); await p.getByLabel('Mesas', { exact: true }).fill('3');
  await p.screenshot({ path: `${shots}/criar.png`, fullPage: true }); await b(p, 'Criar restaurante').click(); await b(p, /^Modo Dashboard/).click(); await p.getByText('Mesas ocupadas').waitFor();
  const [r] = await t.srv.db.admin('select (select count(*)::int from restaurants) r, (select count(*)::int from products) p, (select count(*)::int from dining_tables) t'); assert.deepEqual(r, { r: 1, p: 26, t: 5 });
});

test('produtos com personalizações, categorias e novidades Olá', async () => {
  await go('Categorias'); await b(p, 'Nova categoria').click(); await p.getByLabel('Nome').fill('Gelados'); await b(p, 'Guardar').click(); await p.locator('.list li', { hasText: 'Gelados' }).waitFor(); assert.equal(await p.locator('.list li', { hasText: 'Olá' }).getByRole('button', { name: 'Apagar' }).count(), 0);
  await go('Produtos'); assert.equal(await p.locator('.products-list li').count(), 26); await b(p, 'Novo produto').click(); await p.getByLabel('Nome', { exact: true }).fill('Copo'); await p.getByLabel('Preço base (€)').fill('2,50'); await p.locator('.modal select').first().selectOption({ label: 'Gelados' }); await p.locator('.modal .check', { hasText: 'Cozinha' }).click();
  await p.getByText('Tem secções repetidas').click(); await p.getByLabel('Acréscimo com 2 (€)').fill('1'); await b(p, 'Adicionar grupo de opções').click(); await p.getByLabel('Grupo').fill('Sabor'); await p.getByLabel('Mínimo').fill('1'); await p.getByLabel('Nome da opção').fill('Limão'); await b(p, 'Adicionar opção').click(); await p.getByLabel('Nome da opção').nth(1).fill('Nata'); await p.screenshot({ path: `${shots}/produto.png` }); await b(p, 'Guardar produto').click(); await p.locator('.products-list li', { hasText: 'Copo' }).waitFor();
  const [x] = await t.srv.db.admin(`select kitchen, options from products where name = 'Copo'`); assert.equal(x.kitchen, true); assert.deepEqual(x.options.sections.prices, [0, 100, 0]); assert.deepEqual([x.options.groups[0].scope, x.options.groups[0].min, x.options.groups[0].options.length], ['section', 1, 2]);
  await b(p, 'Procurar novidades Olá').click(); await p.getByText('já está atualizado').waitFor(); await p.waitForTimeout(1500); await p.screenshot({ path: `${shots}/produtos.png` });
});

test('salas, arrastar mesa, funcionários e permissões', async () => {
  await go('Salas e mesas'); await b(p, 'Nova mesa').click(); await p.getByLabel('Nome').fill('Balcão 1'); await b(p, 'Guardar').click(); const m = p.locator('.map .table', { hasText: 'Balcão 1' }); await m.waitFor(); const box = await m.boundingBox();
  await p.mouse.move(box.x + 20, box.y + 20); await p.mouse.down(); await p.mouse.move(box.x + 220, box.y + 260, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(400); const [pos] = await t.srv.db.admin(`select x::float, y::float from dining_tables where name = 'Balcão 1'`); assert.ok(pos.y > 30, JSON.stringify(pos)); assert.equal(await p.locator('.modal').count(), 0, 'arrastar não abre o editor'); await p.screenshot({ path: `${shots}/salas.png` });
  await go('Funcionários'); await b(p, 'Novo funcionário').click(); await p.getByLabel('Nome').fill('Rui'); await p.getByLabel('Palavra-passe').fill('rui123'); await b(p, 'Criar funcionário').click(); await p.locator('.list li', { hasText: 'Rui' }).waitFor(); await p.locator('.list li', { hasText: 'Rui' }).getByRole('button', { name: 'Editar' }).click(); await p.getByText('Exceções às permissões do perfil').click(); await p.getByLabel('Aplicar descontos').selectOption('1'); await b(p, 'Guardar').click(); await p.getByText('com exceções').waitFor();
  await go('Perfis e permissões'); await p.locator('.card').first().getByText('Consultar histórico').click(); await p.locator('.card').first().getByRole('button', { name: 'Guardar permissões' }).click(); await p.getByText('Permissões guardadas').waitFor(); const [r] = await t.srv.db.admin(`select permissions from role_permissions where role = 'ADM2'`); assert.deepEqual(r.permissions, ['service.use', 'accounts.view', 'history.view']);
});

test('impressoras, configurações e associação de um segundo dispositivo', async () => {
  await go('Impressoras'); await p.getByLabel('Usar a mesma impressora').check(); await p.getByLabel('Endereço').fill('10.0.0.9'); await b(p, 'Guardar impressoras').click(); await p.getByText('Impressoras guardadas').waitFor(); assert.equal((await t.srv.db.admin('select 1 from printers')).length, 2); await p.screenshot({ path: `${shots}/impressoras.png` });
  await go('Configurações'); await p.getByLabel('URL do logótipo').fill('https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/logo/logo.png'); await p.getByLabel('Telefone').fill('210000000'); await b(p, 'Guardar').click(); await p.getByText('Configurações guardadas').waitFor({ timeout: 20000 }); const [r] = await t.srv.db.admin('select logo_bitmap b from restaurants'); assert.equal(Buffer.from(r.b.data, 'base64').length, (r.b.width / 8) * r.b.height);
  await b(p, 'Associar telemóvel ou computador').click(); const code = await p.locator('.pair-code').innerText(); const q = await t.page({ paired: false, mobile: true }); await b(q, 'Associar com código').click(); await q.getByLabel('Código').fill(code); await b(q, 'Associar').click(); await b(q, /^Rui/).click(); await q.getByLabel('Palavra-passe').fill('rui123'); await b(q, 'Entrar').click(); await b(q, /^Modo Loja/).click(); await table(q, 'Mesa 1').waitFor(); await b(q, 'Dashboard').click(); await q.locator('.side').waitFor(); assert.deepEqual(await q.locator('.side button').allTextContents(), ['Visão geral', 'Histórico']); await q.context().close(); await b(p, 'Fechar').click();
});

test('venda, histórico, relatórios e exportação', async () => {
  await b(p, 'Modo Loja').click(); await table(p, 'Takeaway 1').count() || await b(p, 'Takeaway').click(); await table(p, 'Takeaway 1').click(); await add(p, 'Fizz', '=1+1'); await b(p, 'Conta').click(); await b(p, 'Receber pagamento').click(); await b(p, 'Registar 1,50 €').click(); await b(p, 'Continuar').click(); await b(p, 'Finalizar conta').click(); await b(p, 'Finalizar').click(); await p.locator('.table.free[data-table="Takeaway 1"]').waitFor(); await b(p, 'Dashboard').click();
  await go('Histórico'); await p.locator('.ev.e-payment summary').click(); await p.locator('.e-payment .ev-body').getByText('Dinheiro').first().waitFor(); await p.screenshot({ path: `${shots}/historico.png` }); await p.getByText('Filtros e ordenação').click(); await p.getByLabel('Operação').selectOption('payment'); await p.waitForFunction(() => document.querySelectorAll('.ev').length === 1);
  await go('Relatórios'); assert.match(await p.locator('.stat').first().innerText(), /1,50 €/); await p.screenshot({ path: `${shots}/relatorios.png`, fullPage: true });
  const get = async (n) => { const [d] = await Promise.all([p.waitForEvent('download'), b(p, n).click()]); return readFileSync(await d.path()); };
  const x = await get('Dados completos em Excel'); assert.equal(x.subarray(0, 2).toString(), 'PK'); const c = (await get('Relatório em CSV')).toString(); assert.match(c, /Total vendido \(€\);1,5\r\n/); (await import('node:fs')).writeFileSync(`${shots}/dados.xlsx`, x);
});

test('sem erros de JavaScript', () => assert.deepEqual(t.errors, []));
