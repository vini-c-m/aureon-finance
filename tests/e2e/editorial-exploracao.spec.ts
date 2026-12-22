import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import officeCrypto from 'officecrypto-tool'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirFaturaC6Sintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { abrirSecoesPatrimonio } from './helpers-patrimonio.js'
import { irParaFinanceiro, clicarNav } from './helpers-navegacao.js'

// Executar somente da cópia isolada, com saída fora do repositório. Não usa corpus,
// cofre/credencial reais nem OCR real. Credencial C6 é efêmera, em perfil isolado.
// Evidências sanitizadas ficam disponíveis para revisão.
test('Exploração editorial: intervalos, drill-down, privacidade e posições do recorte nas duas resoluções', async () => {
  test.setTimeout(180_000)
  const raiz = process.env.AUREON_UI_QA_ROOT
  // Sem a variável o teste não se aplica (skip explícito, não falha): só roda em cópia isolada com saída fora do repositório.
  test.skip(!raiz, 'E2E visual exige AUREON_UI_QA_ROOT (cópia isolada) — fora desse ambiente é pulado de propósito')
  if (!raiz || !path.isAbsolute(raiz) || !process.cwd().startsWith(raiz + path.sep)) {
    throw new Error('E2E visual exige cópia e AUREON_UI_QA_ROOT explicitamente isolados')
  }
  const dir = mkdtempSync(path.join(raiz, 'editorial-'))
  const capturas = path.join(raiz, 'capturas')
  mkdirSync(capturas, { recursive: true })
  const conta = path.join(dir, 'conta-sanitizada.xlsx')
  const ativos = path.join(dir, 'posicoes-sanitizadas.xls')
  const cartaoPendente = path.join(dir, 'cartao-sanitizado.xlsx')
  writeFileSync(conta, await construirBancoASintetico([
    ['02/03/2026', 'Compra sanitizada A', 'Estabelecimento sintético', '', '-50,00', 'Saída'],
    ['03/03/2026', 'Entrada sanitizada', 'Origem sintética', '', '1.200,00', 'Entrada'],
    ['02/04/2026', 'Compra sanitizada B', 'Estabelecimento sintético', '', '-80,00', 'Saída'],
    ['02/05/2026', 'Compra sanitizada C', 'Estabelecimento sintético', '', '-30,00', 'Saída']
  ]))
  writeFileSync(ativos, construirAtivosSintetico())
  const senhaEfemera = randomBytes(24).toString('hex')
  writeFileSync(cartaoPendente, officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica()), { password: senhaEfemera }))
  const app = await electron.launch({
    args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'),
      APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
      AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json'),
      AUREON_FILTRO_VIGENCIA_SANTANDER: '', AUREON_FILTRO_VIGENCIA_ITAU: '', AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: '' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(path.join(dir, 'profile'))
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-senhas').click() // Seções em abas
    await page.getByTestId('credencial-c6Fatura-input').fill(senhaEfemera)
    await page.getByTestId('credencial-c6Fatura-salvar').click()
    await expect(page.getByTestId('credencial-c6Fatura-estado')).toHaveText('Cadastrada')
    await page.getByTestId('nav-adicionar-documentos').click()
    for (const arquivo of [conta, ativos, cartaoPendente]) {
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Selecionar documentos' }).click()
      await (await chooser).setFiles(arquivo)
      const item = page.getByTestId('documento-item').filter({ hasText: path.basename(arquivo) })
      await expect(item.getByTestId('documento-estado')).toContainText('organizado', { timeout: 60_000 })
    }
    // Declaração humana real pela UI, sem inferir a partir do nome da fixture.
    const declarar = page.locator('[data-testid^="declarar-competencia-"]').first()
    await declarar.getByLabel('Ano do documento').selectOption('2026')
    await declarar.getByLabel('Mês do documento').selectOption('4')
    await declarar.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(declarar).not.toBeVisible()
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
    await page.getByRole('button', { name: 'Todos os meses', exact: true }).click()
    await page.getByRole('button', { name: 'Março de 2026', exact: true }).click()
    // Classificação humana explícita, mesmo caminho que o usuário utiliza.
    const compra = page.locator('[data-testid^="movimentacao-"]').filter({ hasText: 'Compra sanitizada A' }).filter({ has: page.locator('.movimentacoes__linha-principal') }).first()
    const id = (await compra.getAttribute('data-testid'))!.replace('movimentacao-', '')
    await page.getByTestId(`classificacao-editar-${id}`).click()
    await page.getByTestId(`classificacao-campo-${id}-categoria-valor`).fill('Categoria sintética')
    await page.getByTestId(`classificacao-salvar-${id}`).click()
    await expect(page.getByTestId(`classificacao-form-${id}`)).not.toBeVisible()
    await page.getByRole('button', { name: 'Todos os meses', exact: true }).click()
    await page.getByRole('button', { name: 'Abril de 2026', exact: true }).click()
    const compraB = page.locator('[data-testid^="movimentacao-"]').filter({ hasText: 'Compra sanitizada B' }).filter({ has: page.locator('.movimentacoes__linha-principal') }).first()
    const idB = (await compraB.getAttribute('data-testid'))!.replace('movimentacao-', '')
    await page.getByTestId(`classificacao-editar-${idB}`).click()
    await page.getByTestId(`classificacao-campo-${idB}-categoria-valor`).fill('Moradia sintética')
    await page.getByTestId(`classificacao-salvar-${idB}`).click()
    await expect(page.getByTestId(`classificacao-form-${idB}`)).not.toBeVisible()
    const antes = await page.evaluate(async () => ({ movimentos: await window.aureon.movimentacoes.listar(), posicoes: await window.aureon.patrimonio.listarPosicoes() }))
    const temposMensais = await page.evaluate(async () => {
      const tempos: number[] = []
      for (const mes of [3, 4, 5]) {
        const inicio = performance.now()
        await window.aureon.financeiro.resumoMensal({ ano: 2026, mes })
        tempos.push(Number((performance.now() - inicio).toFixed(2)))
      }
      return tempos
    })
    await test.info().attach('tempos-ipc-mensal-sanitizado', { body: JSON.stringify({ temposMs: temposMensais }), contentType: 'application/json' })
    console.info(`[qa-editorial] IPC mensal sanitizado (ms): ${temposMensais.join(', ')}`)
    for (const tamanho of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(tamanho)
      for (const tela of ['home', 'movimentacoes', 'financeiro', 'patrimonio'] as const) {
        await clicarNav(page, `nav-${tela}`)
        await expect(page.getByTestId(tela === 'home' ? 'home-hero-patrimonio' : tela === 'movimentacoes' ? 'despesas-universo' : tela === 'financeiro' ? 'financeiro-resumo' : 'patrimonio-valor-recorte')).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        await page.locator('.app-content__corpo').evaluate(async (el) => {
          await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined)))
        })
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        await page.locator('.app-content__corpo').evaluate((el) => { el.scrollTop = 0 })
        await page.screenshot({ path: path.join(capturas, `${tela}-${tamanho.width}x${tamanho.height}.png`) })
        await page.locator('.app-content__corpo').evaluate((el) => { el.scrollTop = el.scrollHeight })
        await page.screenshot({ path: path.join(capturas, `${tela}-${tamanho.width}x${tamanho.height}-detalhe.png`) })
        if (tela === 'patrimonio' || tela === 'movimentacoes') {
          await page.getByRole('heading', { name: tela === 'patrimonio' ? 'Posições' : 'Despesas por categoria', exact: true }).evaluate((el) => el.scrollIntoView({ block: 'start' }))
          await page.screenshot({ path: path.join(capturas, `${tela}-analise-${tamanho.width}x${tamanho.height}.png`) })
        }
      }
      // A Home V3-C.2 aprovada não tem mais o atalho "Abrir mês em Despesas"; o recorte mensal nasce na própria Despesas.
      await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
      await page.getByRole('button', { name: 'Todos os meses', exact: true }).click()
      await page.getByLabel('Selecionar meses').getByRole('button', { name: 'Março de 2026' }).click()
      await expect(page.getByTestId('despesas-universo')).toContainText('2 movimentações no recorte')
      await expect(page.getByText('Compra sanitizada B', { exact: true })).not.toBeVisible()
      await page.getByTestId('nav-home').click() // sair e voltar: a seleção não persiste entre telas
      await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
      const meses = page.getByLabel('Selecionar meses')
      await meses.getByRole('button', { name: 'Todos os meses', exact: true }).click()
      await meses.getByRole('button', { name: 'Março de 2026' }).focus()
      await page.keyboard.press('Enter')
      await meses.getByRole('button', { name: 'Abril de 2026' }).click()
      await expect(page.getByTestId('despesas-universo')).toContainText('3 movimentações no recorte')
      await page.locator('.app-content__corpo').evaluate((el) => { el.scrollTop = 0 })
      await page.screenshot({ path: path.join(capturas, `despesas-intervalo-${tamanho.width}x${tamanho.height}.png`) })
      // Compra C6 datada em março permanece fora dos meses sem declaração humana.
      await expect(page.getByTestId('movimentacoes-lista')).not.toContainText('LOJA TESTE')
      await expect(page.getByText('Compra sanitizada C', { exact: true })).not.toBeVisible()
      await page.getByLabel('Categorias do recorte').getByRole('button', { name: /Categoria sintética/ }).focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('despesas-universo')).toContainText('1 movimentações no recorte')
      await expect(page.getByTestId('movimentacoes-lista')).toContainText('Compra sanitizada A')
      await expect(page.getByLabel('Categorias do recorte').getByRole('button', { name: /Moradia sintética/ })).toContainText('R$ 80,00')
      await page.screenshot({ path: path.join(capturas, `despesas-categoria-${tamanho.width}x${tamanho.height}.png`) })
      await page.getByRole('button', { name: 'Remover categoria' }).click()
      await page.getByLabel('Instituições do recorte').getByRole('button', { name: /^Sem instituição comprovada/ }).click()
      await expect(page.getByTestId('despesas-universo')).toContainText('Sem instituição comprovada')
      await page.screenshot({ path: path.join(capturas, `despesas-instituicao-${tamanho.width}x${tamanho.height}.png`) })
      await page.getByRole('button', { name: 'Limpar filtros' }).click()
      await expect(page.getByTestId('movimentacoes-lista')).toContainText('Compra sanitizada C')
      await irParaFinanceiro(page)
      await page.getByTestId('financeiro-serie-mensal').getByRole('button', { name: /^Março de 2026/ }).click()
      await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026')
      await page.getByTestId('financeiro-categoria-Categoria sintética').click()
      await expect(page.getByTestId('despesas-universo')).toContainText('Categoria sintética')
      await expect(page.getByTestId('movimentacoes-lista')).toContainText('Compra sanitizada A')
      await page.getByTestId('nav-patrimonio').click()
      await abrirSecoesPatrimonio(page)
      // Sem instituição provada em nenhuma posição, o filtro de instituição não aparece
      await expect(page.getByRole('group', { name: 'Filtrar por instituição' })).toHaveCount(0)
      await expect(page.getByTestId('patrimonio-total-pendente')).toContainText('Consolidação pendente')
      await expect(page.getByTestId('patrimonio-resumo')).toContainText('não consolidada') // Rótulo
      await page.getByRole('button', { name: 'Fundo Multimercado', exact: true }).click()
      await expect(page.getByTestId('posicoes-lista').locator('li')).toHaveCount(1)
      await page.locator('.app-content__corpo').evaluate((el) => { el.scrollTop = 0 })
      await page.screenshot({ path: path.join(capturas, `patrimonio-filtrado-${tamanho.width}x${tamanho.height}.png`) })
      await page.getByTestId('botao-ocultar-valores').first().click()
      await expect(page.getByTestId('patrimonio-valor-recorte')).toHaveText('••••••')
      await irParaFinanceiro(page)
      await expect(page.getByTestId('financeiro-entradas')).toHaveText('••••••')
      await page.getByTestId('botao-ocultar-valores').click()
    }
    expect(await page.evaluate(async () => ({ movimentos: await window.aureon.movimentacoes.listar(), posicoes: await window.aureon.patrimonio.listarPosicoes() }))).toEqual(antes)
    expect((await page.evaluate(() => window.aureon.db.health())).integrityOk).toBe(true)
    // Estados de falha/ressalva: contrato IPC sanitizado no renderer real em janela
    // SEM preload/backend. Não modifica banco nem simula autorização financeira.
    // O fluxo normal acima é Electron + IPC + banco; estes cenários são gates visuais
    // de apresentação de DTO, não prova de geração dos estados pelo backend.
    const fixtures = await page.evaluate(async () => ({
      home: await window.aureon.home.resumo(), meses: await window.aureon.financeiro.mesesDisponiveis(),
      mensais: await Promise.all([3,4,5].map((mes) => window.aureon.financeiro.resumoMensal({ ano: 2026, mes }))),
      movimentos: await window.aureon.movimentacoes.listar(),
      carteira: await window.aureon.patrimonio.resumoCarteiraMensal({ ano: 2026, mes: 4 }),
      escopo: await window.aureon.faturasEscopo.resumo()
    }))
    fixtures.home.integridadePromocao = { estado: 'indeterminada' }
    fixtures.home.insights = []
    fixtures.home.competenciaC6Indeterminada = true
    fixtures.home.vigenciaSantander = { ...fixtures.home.vigenciaSantander, estado: 'em-conflito', emConflito: 2, totaisNaoConfirmados: true }
    fixtures.escopo = { estado: 'erro' }
    fixtures.mensais[0]!.integridadePromocao = { estado: 'incompleta', itensProntosNaoPromovidos: 2, abrangencia: 'global' }
    fixtures.mensais[0]!.comparativo = { disponivel: false, motivo: 'promocao_incompleta' }
    fixtures.mensais[0]!.insights = []
    fixtures.mensais[1]!.integridadePromocao = { estado: 'indeterminada' }
    fixtures.mensais[1]!.vigenciaSantander = { ...fixtures.mensais[1]!.vigenciaSantander, estado: 'indeterminada', filtroAtivo: true, totaisSantanderIndeterminados: true }
    fixtures.mensais[1]!.movimentacoesNosTotais = 0
    fixtures.mensais[1]!.comparativo = { disponivel: false, motivo: 'promocao_incompleta' }
    fixtures.mensais[1]!.insights = []
    const renderer = path.resolve('dist-electron/renderer')
    const html = readFileSync(path.join(renderer, 'index.html'), 'utf8')
    const script = `<script>const f=${JSON.stringify(fixtures).replace(/</g, '\\u003c')};window.aureon={
      pendencias:{resumo:async()=>({necessitaDecisao:0})},
      home:{resumo:async()=>f.home}, faturasEscopo:{resumo:async()=>f.escopo},
      movimentacoes:{listar:async(p)=>p?f.movimentos.filter(i=>i.competenciaEfetiva?.mes===p.mes):f.movimentos},
      patrimonio:{mesesDisponiveis:async()=>[{ano:2026,mes:4}],resumoCarteiraMensal:async()=>f.carteira},
      financeiro:{mesesDisponiveis:async()=>f.meses,resumoMensal:async(p)=>f.mensais.find(r=>r.periodo.mes===p.mes)}
    };</script>`
    const arquivoVisual = path.join(renderer, 'estados-sanitizados.html')
    writeFileSync(arquivoVisual, html.replace('<head>', `<head>${script}`))
    const novaJanela = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow }, arquivo) => {
      const janela = new BrowserWindow({ width: 1280, height: 800, webPreferences: { contextIsolation: true, nodeIntegration: false } })
      void janela.loadFile(arquivo)
    }, arquivoVisual)
    const visual = await novaJanela
    await visual.waitForLoadState('domcontentloaded')
    for (const tamanho of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
      await visual.setViewportSize(tamanho)
      await visual.getByTestId('nav-home').click()
      await expect(visual.getByTestId('home-cobertura')).toContainText('Totais parciais ou não confirmados')
      await visual.getByTestId('home-cobertura').locator('summary').focus()
      await visual.keyboard.press('Enter')
      await expect(visual.getByTestId('home-integridade')).toBeVisible()
      await expect(visual.getByTestId('home-vigencia')).toBeVisible()
      await expect(visual.getByTestId('home-escopo-faturas')).toBeVisible()
      await expect(visual.getByTestId('home-competencia-c6-indeterminada')).toBeVisible()
      await visual.evaluate(() => document.fonts.ready)
      await visual.locator('.app-content__corpo').evaluate(async (el) => { await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))) })
      await visual.screenshot({ path: path.join(capturas, `home-cobertura-${tamanho.width}x${tamanho.height}.png`) })
      await irParaFinanceiro(visual)
      const serie = visual.getByTestId('financeiro-serie-mensal')
      await serie.getByRole('button', { name: /^Março de 2026/ }).click()
      await serie.getByText('Ver tabela mês a mês').click()
      await expect(serie.locator('td[data-estado="Parcial"]')).toBeVisible()
      await visual.locator('.app-content__corpo').evaluate((el) => { el.scrollTop = 0 })
      await visual.locator('.app-content__corpo').evaluate(async (el) => { await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))) })
      await visual.screenshot({ path: path.join(capturas, `financeiro-parcial-${tamanho.width}x${tamanho.height}.png`) })
      await serie.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await visual.screenshot({ path: path.join(capturas, `financeiro-parcial-${tamanho.width}x${tamanho.height}-detalhe.png`) })
      await serie.getByRole('button', { name: /^Abril de 2026/ }).first().click()
      await expect(visual.getByTestId('financeiro-totais-indeterminados')).toBeVisible()
      await expect(visual.getByTestId('financeiro-entradas')).toHaveCount(0)
      await expect(serie.getByText('Indeterminado — não é zero', { exact: true })).toBeVisible()
      await expect(serie.locator('tr').filter({ hasText: 'Abril de 2026' })).not.toContainText('R$ 0,00')
      await visual.locator('.app-content__corpo').evaluate((el) => { el.scrollTop = 0 })
      await visual.screenshot({ path: path.join(capturas, `financeiro-indeterminado-${tamanho.width}x${tamanho.height}.png`) })
      await serie.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await visual.screenshot({ path: path.join(capturas, `financeiro-indeterminado-${tamanho.width}x${tamanho.height}-detalhe.png`) })
      expect(await visual.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    }
  } finally { await app.close() }
})
