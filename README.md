<div align="center">

<img src="https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/logo/logo.png" alt="PennyPOS" width="180">

# PennyPOS

### Sistema de Gestão de Restaurantes

</div>

A PennyPOS é uma aplicação web desenvolvida no âmbito da Prova de Aptidão Profissional (PAP), destinada à gestão das operações diárias de restaurantes: mesas, takeaway, pedidos, contas, pagamentos, talões de cozinha, histórico e relatórios.

Funciona em computador, tablet e telemóvel com HTML, CSS e JavaScript, sobre Supabase, e é publicada no GitHub Pages. **Não é software de faturação certificado.**

- [Instalação, publicação e cópias de segurança](docs/instalacao.md)
- [Impressoras](docs/impressao.md)
- [Testes e limitações](docs/testes-e-limitacoes.md)

## Estrutura

| Pasta | Conteúdo |
|---|---|
| `index.html`, `css/`, `js/` | Aplicação. A configuração do Supabase está só em `js/config.js` |
| `fonts/` | Letra Archivo, com a licença livre (OFL) |
| `supabase/migrations/` | Tabelas, segurança e regras de negócio, por ordem de execução |
| `supabase/functions/staff/` | Criação de funcionários e palavras-passe |
| `bridge/` | Ponte de impressão para o computador do restaurante |
| `tests/` | Testes automáticos e servidor local |
