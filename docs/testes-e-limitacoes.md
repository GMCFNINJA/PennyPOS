# Testes e limitações

## Como correr

```powershell
cd tests
npm install
npm test
```

São precisos o Node.js 20 e o Edge (ou o Chrome, com `BROWSER_CHANNEL=chrome`). Para experimentar a aplicação sem Supabase, com dados em memória: `npm run dev` e abra `http://127.0.0.1:5173`.

## O que foi testado (21/12/2026)

Os testes usam os ficheiros SQL verdadeiros num Postgres em memória (PGlite) e a aplicação verdadeira no Edge. Auth, PostgREST e a Edge Function são imitados por `tests/server.mjs`.

| Ficheiro | Cobre |
|---|---|
| `sql-security` | Isolamento entre restaurantes, ADM2 e ADM3, escrita direta recusada, dispositivos |
| `sql-catalog` | Catálogo Olá, preços por restaurante, personalizações, uma a três bolas, salas e mesas |
| `sql-orders` | Bloqueios, pedidos, talões, pagamentos, divisão, cancelamentos, transferência, junção, reimpressão, imutabilidade |
| `sql-reports` | Relatórios sem duplicações, filtros, documentos, exportação |
| `bridge` | Ponte completa contra uma impressora de rede **simulada** |
| `e2e-service` | Atendimento no browser, dois dispositivos, telemóvel, pagamentos |
| `e2e-network` | Respostas perdidas, OFFLINE, rascunhos, bloqueio por inatividade |
| `e2e-dashboard` | Criação do restaurante e todas as páginas do Dashboard |
| `sql-nif` | Validação do NIF, permissões, isolamento, junção de contas |
| `e2e-pwa-nif` | Contraste dos quatro temas, instalação (PWA), abertura sem rede, NIF no documento |

## Validação no Supabase real (21/12/2026)

Feita uma vez, com dois restaurantes de teste e a aplicação servida localmente. Tudo passou:

- Criação do restaurante, catálogo com 26 produtos, funcionário criado pela Edge Function e entrada do ADM2 noutro dispositivo.
- Realtime: a mesa mudou no outro dispositivo 190, 322 e 186 ms depois de o pedido ficar guardado.
- 10 aberturas simultâneas da mesma mesa: só uma foi aceite.
- O mesmo pedido e o mesmo pagamento enviados 8 vezes em simultâneo: registados uma só vez.
- 6 pagamentos simultâneos do saldo total: só um foi aceite.
- Junções cruzadas em simultâneo: sem bloqueio mútuo, ficou uma conta.
- Isolamento entre restaurantes, escrita direta recusada e ADM2 sem acesso a pagamentos.

## O que ainda não foi testado

- Impressão em papel, por rede ou USB.
- Ponte de impressão ligada ao projeto real.
- A aplicação publicada no GitHub Pages.
- Telemóveis e tablets físicos (só foi simulado o tamanho do ecrã), incluindo a instalação da aplicação em Android e iPhone.
- Confirmação por email (está desligada).
- Cópia de segurança e recuperação.

## Lista a cumprir com o equipamento

1. Imprimir um teste, um talão de cozinha e um cancelamento; retirar o papel e confirmar a falha.
2. Repetir um atendimento completo no endereço publicado, com um computador e um telemóvel.

O histórico é imutável: as vendas de teste ficam no restaurante de teste. Use um restaurante próprio para experiências.

## Limitações

- **Não é software de faturação certificado.** Os documentos não são faturas e indicam-no, mesmo com NIF. O NIF do cliente é um dado pessoal: fica guardado na conta, não pode ser alterado depois de finalizada e só é visível para a equipa do restaurante. Só são aceites NIF portugueses.
- Precisa de Internet. Sem ligação mostra `OFFLINE` e só preserva os rascunhos do dispositivo.
- O terminal de cartões é externo: o funcionário regista o resultado.
- Impressoras USB nunca passam de «Enviado».
- Algumas fotografias Olá têm 1 a 2,6 MB. Em dados móveis a primeira abertura é lenta. Recomenda-se reduzi-las no repositório, mantendo os nomes.
- Vendas, descontos e dívida nos relatórios referem-se às contas **abertas** no período. Os pagamentos contam pela data do pagamento.
- Um pagamento superior ao total, depois de um cancelamento, exige registar a devolução antes de finalizar.
