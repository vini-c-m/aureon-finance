# Aureon Finance

Aplicativo desktop de finanças pessoais com abordagem local-first. Ele lê os documentos que a pessoa já tem — extratos bancários, faturas de cartão de crédito e relatórios de posição de corretoras —, organiza tudo em um único livro de lançamentos e mostra gastos, fluxo de caixa e patrimônio sem enviar nada para fora da máquina.

<p align="center">
  <img src="docs/demo/aureon-demo.gif" alt="Aureon Finance em uso: tela de abertura, importação de documentos sintéticos e a visão geral resultante" width="900">
</p>

*Tela de abertura, importação de 22 documentos sintéticos e a visão geral resultante (cerca de 16 s, acelerado durante a importação).*

<p align="center"><img src="docs/demo/visao-geral.png" alt="Tela Visão Geral" width="900"></p>
<p align="center"><em>Visão Geral: patrimônio, fluxo de caixa mensal e composição.</em></p>

<p align="center"><img src="docs/demo/movimentacoes.png" alt="Tela Movimentações" width="900"></p>
<p align="center"><em>Movimentações: entradas e saídas do mês, com filtros.</em></p>

<p align="center"><img src="docs/demo/patrimonio.png" alt="Tela Patrimônio" width="900"></p>
<p align="center"><em>Patrimônio: titulares, posições por fonte e evolução.</em></p>

*Todas as mídias vêm de um conjunto de documentos totalmente sintético (titulares, contas e valores fictícios); nenhum documento, conta ou pessoa real aparece.*

> **Edição de portfólio.** Este repositório é uma cópia sanitizada de um projeto privado, publicada para mostrar sua engenharia. Ele **não** é uma versão de produto: todas as capturas de tela e dados de teste são fictícios, nenhum documento real nem credencial está incluído, e a identidade do aplicativo (nome, pasta de dados, cofre de segredos, id do instalador) é separada de qualquer outra instalação. Veja [Status e escopo](#status-e-escopo).

A interface do usuário está em português do Brasil (pt-BR) e os formatos de documento suportados são brasileiros. O README está em português; os demais documentos em `docs/` estão em inglês, e os identificadores e comentários do código usam, em sua maioria, o vocabulário de domínio em português.

## O que ele faz

- **Importa documentos do mundo real.** Extratos de conta (PDF/XLSX), faturas de cartão de crédito (PDF, inclusive arquivos protegidos por senha e faturas escaneadas lidas com OCR) e exportações de corretoras/carteiras (XLS/XLSX/HTML-como-XLS). Cada formato tem seu próprio detector e parser determinísticos em [`app/ingestion`](app/ingestion).
- **Mantém as decisões humanas explícitas.** Tudo o que é ambíguo — a qual titular uma conta pertence, como uma transferência deve ser tratada, a qual mês um documento se refere — vira uma *decisão* que a pessoa confirma, nunca um palpite silencioso. Decisões confirmadas podem ser reaproveitadas como regras dentro de um escopo validado.
- **Nunca conta a mesma coisa duas vezes.** A identidade do documento e a identidade financeira são conceitos separados. Reimportar um documento, ou importar a mesma fatura como PDF e como leitura por OCR, não duplica dinheiro (veja [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)).
- **Mostra o resultado.** Visão Geral, despesas mensais (resumo, movimentações, calendário), patrimônio (posições, desempenho, rendas recebidas), uma central de decisões para itens pendentes e um modo de privacidade que oculta todos os valores.
- **Funciona offline.** O código do aplicativo não faz nenhuma chamada de rede; os dados de idioma do OCR vão embutidos.

## Arquitetura em uma figura

```
 documentos (PDF / XLSX / XLS)
        │
        ▼
 app/ingestion      detectores de formato + parsers (uma pasta por formato)
        │  RegistroExtraido  – observado, imutável
        ▼
 app/domain         regras em TypeScript puro: classificação, transferências, competência,
        │           equivalência entre fontes, semântica de patrimônio e rendas
        ▼
 app/application    casos de uso e o contrato IPC tipado (ipc-contract.ts)
        │  Proposto (LancamentoProposto / PosicaoProposta / ReceitaProposta) – editável, aguardando revisão
        ▼
 app/persistence    SQLite (better-sqlite3 + Kysely), 75 migrations versionadas,
        │           Definitivo (Transacao / PosicaoObservada / ReceitaInvestimento)
        ▼
 app/main + app/preload + app/renderer
        processo principal do Electron  →  contextBridge  →  interface em React
```

Os detalhes, incluindo o pipeline de dados em três estágios e o modelo de idempotência, estão em [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Stack tecnológica

| Área | Escolha |
|---|---|
| Shell | Electron 44 (`contextIsolation`, `sandbox`, sem `nodeIntegration`), electron-vite, electron-builder (NSIS) |
| Linguagem | TypeScript (strict) em domínio, aplicação, persistência e interface |
| Interface | React 19, Recharts, three.js / react-three-fiber para os gráficos 3D, Motion para animações e efeitos originais em CSS/React |
| Dados | SQLite via better-sqlite3, construtor de consultas Kysely, migrations somente para frente |
| Documentos | pdf.js (extração de texto), ExcelJS e SheetJS (planilhas), officecrypto-tool (planilhas protegidas), Tesseract.js (OCR, dados em português embutidos) |
| Segredos | Windows DPAPI / `safeStorage` do Electron; backups cifrados com AES-256-GCM (scrypt + HKDF) |
| Testes | Vitest (unitários + integração), Testing Library, Playwright controlando o aplicativo Electron real |

## Segurança e privacidade

O aplicativo foi projetado partindo do princípio de que os dados são sensíveis.

- **Somente local.** A CSP é `default-src 'self'`; o código não contém cliente HTTP nem canal de atualização.
- **Isolamento do renderer.** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, navegação e abertura de novas janelas negadas; o renderer conversa com o processo principal apenas por uma API `contextBridge` tipada.
- **Segredos nunca chegam à interface.** Senhas e chaves de documentos são guardadas com o mecanismo do sistema operacional e não são devolvidas por IPC; o diagnóstico se limita a estados como *presente/ausente* ou *decifrou/não decifrou*.
- **Backups cifrados.** Uma chave derivada de senha (scrypt → HKDF) alimenta um contêiner AES-256-GCM em fluxo; os erros carregam códigos, nunca material de chave.
- **Controles de privacidade.** "Ocultar valores" mascara os valores em toda a interface; um PIN opcional bloqueia o aplicativo, falhando de forma fechada.
- **Identidade isolada.** Esta edição tem nome de aplicativo (`aureon-finance-portfolio`), pasta de dados, pasta de segredos e id de instalador próprios. Uma trava de identidade recusa abrir um banco cuja localização não corresponda, e [`tests/unit/isolamento-portfolio.test.ts`](tests/unit/isolamento-portfolio.test.ts) falha se algum caminho do código referenciar outra instalação.
- **Nenhum dado real no repositório.** As fixtures são geradas em código a partir de valores fictícios. A varredura de segredos é configurada com o [Gitleaks](.gitleaks.toml) e um pequeno script do projeto (`npm run scan-secrets`).

Mais em [`docs/SECURITY.md`](docs/SECURITY.md).

## Primeiros passos

Requisitos: Windows 10/11, Node.js 24, npm 11. Os recursos de produção que usam DPAPI funcionam apenas no Windows.

```bash
npm ci --ignore-scripts          # veja a nota abaixo
node node_modules/electron/install.js
npm run build                    # bundle de produção em dist-electron/
npm run open:sandbox             # abre o app em um perfil descartável
```

> **Por que `--ignore-scripts`?** O `better-sqlite3` distribui binários pré-compilados N-API, então não é preciso compilador. Sem a flag, o npm recorre a `node-gyp rebuild`, que exige as ferramentas de build C++ do Visual Studio. O binário do Electron é então baixado explicitamente pelo segundo comando.

### Executando o app: somente em perfil descartável

`npm run dev` e `electron .` são **recusados de propósito**: código não empacotado nunca abre um banco financeiro. O app só roda sem empacotar em *modo de teste*, e o modo de teste exige que o banco, o `userData`, o `APPDATA` e o `LOCALAPPDATA` fiquem em uma área descartável.

O `npm run open:sandbox` faz isso por você. Ele cria uma pasta nova no diretório temporário do sistema, aponta esses quatro locais (e o parâmetro `--user-data-dir`) para ela, desativa as referências locais do projeto, inicia o app compilado e apaga a pasta quando você fecha a janela (`npm run open:sandbox -- --manter` a mantém). Cada abertura começa vazia. Nada é lido nem gravado em `%APPDATA%\aureon-finance-portfolio` ou `%LOCALAPPDATA%\AureonFinancePortfolio`; esses locais pertencem a uma instalação empacotada, que este repositório não distribui.

Para experimentar, importe arquivos dos formatos suportados. As suítes de teste contêm geradores de arquivos fictícios (`tests/unit/ingestion/*/fixtures.ts`).

## Testes

```bash
npm run typecheck
npm run test:unit            # unitários + renderer (Vitest)
npm run test:integration     # testes de SQLite, pipeline e casos de uso em bancos descartáveis
npm run build && npm run test:e2e    # Playwright contra o aplicativo Electron real
```

A suíte tem cerca de 580 arquivos Vitest e 107 specs Playwright. Os testes nunca tocam um perfil real: as execuções de ponta a ponta usam um banco descartável e redirecionam `APPDATA`/`LOCALAPPDATA`. Os resultados atuais, **incluindo as falhas conhecidas**, estão documentados em [`docs/TESTING.md`](docs/TESTING.md); testes que falham são mantidos e relatados, não desativados.

## Estrutura do projeto

```
app/
  main/          processo principal do Electron (janelas, handlers IPC, ciclo de vida)
  preload/       superfície do contextBridge
  renderer/      interface em React (pastas por funcionalidade: home, despesas, patrimonio, pendencias, …)
  application/   casos de uso + contrato IPC tipado
  domain/        regras de negócio puras (sem I/O)
  ingestion/     uma pasta por formato de documento
  persistence/   SQLite, repositórios, migrations, backups
  secrets/       armazenamento de segredos do SO, contêiner de backup cifrado, PIN
tests/           unitários · integração · e2e · helpers · fixtures sintéticas
instalador/      script NSIS (tratamento de atualização vs. reinstalação)
docs/            arquitetura, segurança, testes, licenças de terceiros
```

## Status e escopo

- Este é um **retrato de portfólio**, tirado de um aplicativo em funcionamento e sanitizado (identificadores, comentários, fixtures). Não é mantido como projeto de código aberto e não aceita contribuições.
- Os comentários e identificadores do código estão, em sua maioria, em português, refletindo o vocabulário do domínio (a interface do usuário também é pt-BR).
- Os formatos de documento são específicos de algumas instituições brasileiras; suportar outras exigiria novos parsers.

## Licença

Copyright © 2026 vini-c-m. **Todos os direitos reservados** — veja [`LICENSE`](LICENSE). Os componentes de terceiros mantêm suas próprias licenças; veja [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) e [`docs/licencas/`](docs/licencas). Os únicos arquivos de interface de terceiros são um marquee (Magic UI) e um ticker vertical (Hyperblur), ambos MIT.
