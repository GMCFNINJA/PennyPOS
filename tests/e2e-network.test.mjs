// Falhas de rede, respostas perdidas, OFFLINE, bloqueio de sessão e palavra-passe errada.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, table, add, b, shots } from './browser.mjs';

let t, A; const n = async (q) => (await t.srv.db.admin(q))[0].n;
before(async () => { t = await setup(); A = t.A; await A.product({ name: 'Bife', price_cents: 1000, kitchen: true }); });
after(() => t.close());

test('pedido cuja resposta se perdeu não é duplicado; pedido que não chegou é preservado', async () => {
  const p = await t.page(); await login(p, 'Zé'); await table(p, 'Mesa 1').click(); await add(p, 'Bife');
  t.srv.drop('save_order', 'after'); await b(p, 'Guardar e sair').click(); await p.getByText('resultado da operação é desconhecido').waitFor(); assert.equal(await p.locator('.cart .draft').count(), 1);
  await b(p, 'Guardar e sair').click(); await table(p, 'Mesa 1').waitFor(); assert.equal(await n('select count(*)::int n from order_items'), 1); assert.equal(await n('select count(*)::int n from print_jobs'), 1);
  await table(p, 'Mesa 1').click(); await add(p, 'Bife'); t.srv.drop('save_order', 'before'); await b(p, 'Guardar e sair').click(); await p.getByText('resultado da operação é desconhecido').first().waitFor();
  await p.reload(); await login(p, 'Zé'); await p.getByText('1 por guardar').waitFor(); await table(p, 'Mesa 1').click(); await p.locator('.cart .draft').waitFor(); assert.equal(await p.locator('.cart .draft').count(), 1); await b(p, 'Guardar e sair').click(); await table(p, 'Mesa 1').waitFor();
  assert.equal(await n('select count(*)::int n from order_items'), 2); await p.context().close();
});

test('pagamento: resposta perdida é confirmada, pedido perdido pode ser registado depois', async () => {
  const p = await t.page(); await login(p, 'Rita', 'Modo Loja'); await table(p, 'Mesa 1').click(); await b(p, 'Conta').click(); await b(p, 'Receber pagamento').click(); await b(p, 'Montante').click(); await p.getByLabel('Montante', { exact: true }).fill('5');
  t.srv.drop('register_payment', 'after'); await b(p, 'Registar 5,00 €').click(); await p.getByText('ficou registado').waitFor(); assert.equal(await n('select count(*)::int n from payments'), 1);
  await b(p, 'Fechar').click(); await b(p, 'Conta').click(); await b(p, 'Receber pagamento').click(); t.srv.drop('register_payment', 'before'); await b(p, 'Registar 15,00 €').dblclick(); await p.getByText('não chegou ao servidor').waitFor(); assert.equal(await n('select count(*)::int n from payments'), 1);
  await b(p, 'Registar agora').click(); await p.getByText('Pagamento registado.').waitFor(); assert.equal(await n('select sum(amount_cents)::int n from payments'), 2000); await p.context().close();
});

test('OFFLINE bloqueia e preserva rascunhos', async () => {
  const p = await t.page(); await login(p, 'Zé'); await table(p, 'Mesa 2').click(); await add(p, 'Bife'); await p.context().setOffline(true); await p.locator('#offline').waitFor({ state: 'visible' }); await p.screenshot({ path: `${shots}/offline.png` });
  assert.match(await p.locator('#app').evaluate((e) => getComputedStyle(e).filter), /blur/); await p.context().setOffline(false); await p.locator('#offline').waitFor({ state: 'hidden' }); assert.equal(await p.locator('.cart .draft').count(), 1); await b(p, 'Guardar e sair').click(); await table(p, 'Mesa 2').waitFor(); await p.context().close();
});

test('bloqueio por inatividade: exige palavra-passe, liberta a mesa e retoma o rascunho', async () => {
  const p = await t.page(); await p.clock.install(); await p.reload(); await p.clock.runFor(1000); await login(p, 'Zé'); await table(p, 'Mesa 3').click(); await add(p, 'Bife'); await p.clock.runFor(11 * 60000);
  await p.getByText('Sessão bloqueada').waitFor(); for (let i = 0; i < 30 && await n(`select count(*)::int n from edit_locks l join dining_tables d on d.id = l.table_id where d.name = 'Mesa 3' and expires_at > now()`); i++) await new Promise((r) => { setTimeout(r, 100); }); assert.equal(await n(`select count(*)::int n from edit_locks l join dining_tables d on d.id = l.table_id where d.name = 'Mesa 3' and expires_at > now()`), 0);
  await p.getByLabel('Palavra-passe').fill('errada'); await b(p, 'Retomar').click(); await p.getByText('Palavra-passe incorreta').waitFor(); await p.getByLabel('Palavra-passe').fill('segredo'); await b(p, 'Retomar').click(); await p.locator('.lock').waitFor({ state: 'detached' });
  assert.equal(await p.locator('.cart .draft').count(), 1); await p.context().close();
});

test('recarregar a página exige nova autenticação', async () => { const p = await t.page(); await login(p, 'Zé'); await table(p, 'Mesa 1').waitFor(); await p.reload(); await p.getByText('Quem está a entrar?').waitFor(); await p.context().close(); });
test('sem erros de JavaScript', () => assert.deepEqual(t.errors, []));
