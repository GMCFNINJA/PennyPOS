// Atendimento no browser: ADM2, ADM3, dois dispositivos, pagamentos e telemóvel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, table, add, b, shots } from './browser.mjs';

let t, A;
before(async () => {
  t = await setup(); A = t.A; await A.product({ name: 'Bife', price_cents: 1000, kitchen: true }); await A.product({ name: 'Água', price_cents: 150, category_id: A.category.Bebidas });
  await A.product({ name: 'Taça de gelado', price_cents: 200, options: { sections: { label: 'Bola', prices: [0, 100, 180] }, groups: [{ id: 'g', name: 'Sabor', scope: 'section', min: 1, max: 1, repeat: false, options: [{ id: 'a', name: 'Morango', price_cents: 0 }, { id: 'b', name: 'Pistácio', price_cents: 50 }] }] } });
});
after(() => t.close());

test('ADM2 atende; o segundo dispositivo é impedido e vê a mesa mudar', async () => {
  const [w, m] = await Promise.all([t.page(), t.page()]);
  await login(w, 'Zé'); assert.equal(await b(w, 'Dashboard').count(), 0); await login(m, 'Rita', 'Modo Loja');
  await table(w, 'Mesa 1').click(); await add(w, 'Bife', 'sem sal'); await add(w, 'Água'); await add(w, 'Bife');
  assert.deepEqual(await w.locator('.cart .li-name').allTextContents(), ['Bife', 'Água', 'Bife']); assert.equal(await w.locator('.cart .note').count(), 1);
  assert.equal(await w.locator('.product .num').count(), 0, 'cartões sem preço');
  await table(m, 'Mesa 1').click(); await m.getByText('está a ser editada por Zé').waitFor(); await b(m, 'Fechar').last().click();
  await w.locator('.cart li').nth(1).getByRole('button', { name: 'Remover' }).click(); await b(w, 'Remover').last().click(); assert.equal(await w.locator('.cart .draft').count(), 2);
  await w.screenshot({ path: `${shots}/pedido.png` });
  await b(w, 'Guardar e sair').click(); await w.getByText('não há impressora de cozinha').waitFor(); await w.locator('.table.busy-t[data-table="Mesa 1"]').waitFor();
  await m.locator('.table.busy-t[data-table="Mesa 1"]').waitFor({ timeout: 20000 }); // reconciliação periódica (sem Realtime local)
  await table(w, 'Mesa 1').click(); await b(w, 'Conta').click(); await w.getByText('Conta n.º 1').first().waitFor();
  for (const x of ['Receber pagamento', 'Finalizar conta', 'Desconto', 'Transferir ou juntar', 'Preço']) assert.equal(await b(w, x).count(), 0, x);
  await b(w, 'Mostrar ao cliente').click(); await w.getByText('DOCUMENTO DE CONSULTA — NÃO COMPROVA PAGAMENTO').waitFor(); await b(w, 'Fechar').last().click(); await b(w, 'Fechar').click(); await b(w, 'Sair da mesa').click(); await table(w, 'Mesa 1').waitFor();
  await Promise.all([w.context().close(), m.context().close()]);
});

test('ADM3: gelado com duas bolas, desconto, divisão, pagamento e finalização', async () => {
  const p = await t.page(); await login(p, 'Rita', 'Modo Loja'); await table(p, 'Mesa 2').click();
  await p.getByLabel('Pesquisar produtos').fill('taca'); await p.locator('.product', { hasText: 'Taça' }).click(); await b(p, /^2 \(/).click(); await b(p, /^Adicionar por/).click(); await p.getByText('Bola 1 - Sabor: escolha 1').waitFor();
  const s = p.locator('.modal .section'); assert.equal(await s.count(), 2); await s.nth(0).getByRole('button', { name: 'Morango' }).click(); await s.nth(1).getByRole('button', { name: 'Pistácio' }).click(); await p.screenshot({ path: `${shots}/personalizar.png` }); await b(p, 'Adicionar por 3,50 €').click();
  await p.getByLabel('Pesquisar produtos').fill(''); await b(p, 'Bebidas').click(); assert.equal(await p.locator('.product').count(), 1); await add(p, 'Água'); await b(p, 'Geral').click(); await add(p, 'Bife');
  await b(p, 'Conta').click(); await b(p, 'Receber pagamento').waitFor(); assert.match(await p.locator('.account-side').innerText(), /15,00 €/);
  await b(p, 'Desconto').click(); await b(p, 'Percentagem').click(); await p.getByLabel('Valor').fill('10'); await b(p, 'Aplicar').click(); await p.locator('.account-side dd.big', { hasText: '13,50' }).waitFor(); await p.screenshot({ path: `${shots}/conta.png` });
  await b(p, 'Receber pagamento').click(); await b(p, 'Itens').click(); await b(p, 'Taça de gelado: mais').click(); await b(p, 'Bife: mais').click(); await p.screenshot({ path: `${shots}/pagamento.png` }); await b(p, 'Registar 12,15 €').click(); // (3,50 + 10,00) × 0,9
  await b(p, 'Montante').click(); await p.getByLabel('Montante', { exact: true }).fill('0,35'); await b(p, 'Cartão').click(); await b(p, 'Registar 0,35 €').click(); await b(p, 'Sim, foi aprovado').click(); await p.getByText('Pagamento de 0,35 € registado').waitFor();
  await b(p, 'Total').click(); await b(p, 'Dinheiro').click(); await p.getByLabel('Recebido em dinheiro (opcional)').fill('5'); await p.getByText('Troco: 4,00 €').waitFor(); await b(p, 'Registar 1,00 €').click(); await p.getByText('O saldo é zero').waitFor(); await b(p, 'Continuar').click();
  await b(p, 'Finalizar conta').click(); await b(p, 'Finalizar').click(); await p.locator('.table.free[data-table="Mesa 2"]').waitFor();
  const [a] = await t.srv.db.admin(`select status, total_cents, paid_cents from accounts where table_name = 'Mesa 2'`); assert.deepEqual([a.status, Number(a.total_cents), Number(a.paid_cents)], ['finalized', 1350, 1350]); await p.context().close();
});

test('telemóvel: atender, cancelar, alterar preço, transferir e juntar', async () => {
  const p = await t.page({ mobile: true }); await login(p, 'Rita', 'Modo Loja'); await table(p, 'Mesa 3').click(); await add(p, 'Bife'); await add(p, 'Água'); await p.screenshot({ path: `${shots}/telemovel-produtos.png` });
  const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(over <= 0, `transborda ${over}px`);
  await p.locator('.cart-toggle').click(); await p.screenshot({ path: `${shots}/telemovel-pedido.png` }); await b(p, 'Conta').click();
  const li = p.locator('.account .cart-items li'); await li.first().getByRole('button', { name: 'Preço' }).click(); await p.getByLabel('Preço unitário (€)').fill('8'); await b(p, 'Alterar preço').click(); await p.getByText('Original 10,00 €').waitFor();
  await li.nth(1).getByRole('button', { name: 'Cancelar' }).click(); await b(p, 'Cancelar item').click(); await p.locator('.account li.cancelled').waitFor(); await b(p, 'Mostrar ao cliente').click(); await p.locator('.receipt').waitFor(); await p.screenshot({ path: `${shots}/telemovel-conta.png` }); await b(p, 'Fechar').last().click();
  await b(p, 'Transferir ou juntar').click(); await p.getByLabel('Mesa de destino').selectOption({ label: 'Mesa 1 (ocupada)' }); await b(p, 'Continuar').click(); await b(p, 'Juntar contas').click(); await p.locator('.table.free[data-table="Mesa 3"]').waitFor();
  const [r] = await t.srv.db.admin(`select count(*)::int n from order_items i join accounts a on a.id = i.account_id where a.table_name = 'Mesa 1'`); assert.equal(r.n, 4); await p.context().close();
});

test('sem erros de JavaScript', () => assert.deepEqual(t.errors, []));
