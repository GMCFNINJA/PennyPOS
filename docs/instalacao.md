# Instalação

> Os passos 1 e 2 já foram feitos no projeto `azzgcvfbrmvuyegviyit` em 21/12/2026. Servem para instalar noutro projeto.

A aplicação é um site estático. Não há compilação. É preciso preparar o Supabase uma vez e publicar os ficheiros.

## 1. Base de dados

Escolha uma das opções. Ambas instalam os ficheiros de `supabase/migrations`, por ordem de nome.

**Pelo terminal** (recomendado, porque também publica a função do passo 2). Na pasta do projeto:

```powershell
npx supabase login
npx supabase link --project-ref azzgcvfbrmvuyegviyit
npx supabase db push --dry-run --remote
npx supabase db push --remote
```

**Pelo SQL Editor** do Supabase: abra cada ficheiro, por ordem, cole e execute. Cada um só pode ser executado uma vez. Se algum falhar, pare e corrija antes de passar ao seguinte.

## 2. Função «staff»

Cria as contas dos funcionários e altera palavras-passe. É a única parte que usa a chave de servidor, que o Supabase fornece à função. Nunca a copie para o projeto.

```powershell
npx supabase functions deploy staff --use-api --no-verify-jwt
```

Sem esta função a aplicação funciona, mas só com o administrador inicial.

## 3. Autenticação

No painel do Supabase, em **Authentication**:

1. **URL Configuration**: defina o *Site URL* com o endereço final (por exemplo `https://gmcfninja.github.io/PennyPOS/`) e acrescente-o a *Redirect URLs*.
2. **Email**: a confirmação de email foi desligada em 21/12/2026 (`supabase/config.toml`), para o registo funcionar sem serviço de email. Assim, qualquer pessoa pode registar um email que não é seu. Antes de uso real, configure um SMTP próprio e volte a ligar *Confirm email* (e `enable_confirmations = true` no ficheiro).

Só o administrador inicial usa um email verdadeiro. Os funcionários entram escolhendo o nome e escrevendo a palavra-passe.

## 4. Verificar

```powershell
cd tests
node check-supabase.mjs
```

Só lê, com a chave pública. Todas as linhas devem começar por `OK`.

## 5. Publicar no GitHub Pages

1. Envie os ficheiros para o ramo `main` de `GMCFNINJA/PennyPOS`. Mantenha `img/` e `catalogo_ola.json`, que já lá estão: o catálogo e o logótipo dependem deles. O `index.html` atual («Brevemente») é substituído.
2. Em **Settings › Pages**, escolha *Deploy from a branch*, ramo `main`, pasta `/ (root)`.

O ficheiro `.gitignore` já exclui a associação da ponte de impressão e as dependências dos testes.

## 6. Primeiro restaurante e outros dispositivos

1. Abra a aplicação e escolha **Criar restaurante**.
2. Em **Dashboard › Funcionários**, crie a equipa.
3. Em **Dashboard › Configurações › Dispositivos**, crie um código e use-o em cada telemóvel ou computador, com **Associar com código**.
4. Configure as impressoras: ver [impressao.md](impressao.md).

## Instalar no telemóvel

- **Android (Chrome)**: abra o site e escolha **Instalar no telemóvel ou computador** no ecrã de entrada, ou *Instalar aplicação* no menu do browser.
- **iPhone (Safari)**: Partilhar › *Adicionar ao ecrã principal*. Depois abra pelo ícone e use **Associar com código**, porque a aplicação instalada não partilha a associação do Safari.

Precisa de Internet para trabalhar. Sem rede, abre e mostra `OFFLINE`.

## Cópias de segurança

A PennyPOS não cria cópias de segurança. As cópias automáticas dependem do plano do projeto: confirme em **Database › Backups**. Para uma cópia integral manual:

```powershell
npx supabase db dump --remote -f esquema.sql
npx supabase db dump --remote --data-only --use-copy -f dados.sql
```

Estes comandos precisam do Docker. As contas de acesso (esquema `auth`) e a sua inclusão devem ser confirmadas antes de confiar na cópia. Para testar a recuperação, restaure num projeto Supabase **novo**, nunca no de produção, e confirme contas, pagamentos e entrada de funcionários. **Este teste ainda não foi feito.**

Os ficheiros de **Relatórios › Dados completos** servem para consulta e contabilidade. Não substituem uma cópia integral.
