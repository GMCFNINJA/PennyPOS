# Impressão

Um site não consegue enviar talões diretamente para impressoras locais. Por isso existe a **ponte de impressão**: um pequeno programa (`bridge/`) que corre num computador do restaurante, vai buscar os trabalhos ao Supabase e envia-os às impressoras.

Requisitos: um computador sempre ligado durante o serviço, [Node.js](https://nodejs.org) 18 ou superior, e impressoras térmicas compatíveis com ESC/POS. Não usa serviços pagos nem outras dependências.

## Instalar

1. Copie a pasta do projeto para esse computador (são precisas as pastas `bridge` e `js`).
2. No Dashboard, em **Impressoras**, escolha a ligação de cada impressora e guarde:
   - **Rede (IP)**: endereço da impressora, por exemplo `192.168.1.50`. Usa a porta 9100. Atribua-lhe um IP fixo no router.
   - **Windows (USB)**: nome exato da impressora nas Definições do Windows.
3. Carregue em **Associar ponte** para obter um código.
4. No computador, abra `bridge/iniciar-ponte.cmd` e escreva o código. Deixe a janela aberta.
5. Carregue em **Imprimir teste** em cada impressora e confirme o papel, os acentos e o símbolo €.

Para arrancar com o Windows, crie um atalho de `iniciar-ponte.cmd` na pasta que abre com `shell:startup`. Use **uma** ponte por restaurante.

O ficheiro `bridge/bridge-config.json` guarda o acesso da ponte. Não o partilhe. Se for perdido, desassocie a ponte em **Configurações › Dispositivos**.

## O que significa cada estado

| Estado | Significado |
|---|---|
| Criado | Registado, mas não há impressora configurada. Não sai sozinho mais tarde. |
| Na fila | À espera da ponte. |
| Enviado | Entregue à impressora ou ao Windows, sem confirmação. É o máximo possível em USB. |
| Confirmado | A impressora de rede respondeu, depois do talão, que tem papel. |
| Falhou | Não imprimiu, ou o resultado é desconhecido. O motivo aparece no trabalho. |
| Reimpressão | Nova tentativa do mesmo talão, que sai com a indicação `REIMPRESSÃO`. |

Se a ponte se desligar a meio de um trabalho, este passa a **Falhou** ao fim de dois minutos. Não é repetido automaticamente, para não enviar dois pedidos à cozinha: verifique o papel e use **Tentar novamente**.

O pedido fica sempre guardado, mesmo que a impressão falhe.

## Logótipo

Ao guardar as configurações, o browser converte o logótipo do restaurante para preto e branco. Se o site onde a imagem está alojada não o permitir, aparece um aviso e o logótipo só surge no ecrã. Endereços `raw.githubusercontent.com` funcionam.

Os documentos de conta também podem ser impressos com **Imprimir neste dispositivo**, que usa a janela de impressão do browser e não passa pela ponte.
