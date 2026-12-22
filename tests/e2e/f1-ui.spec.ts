import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { resolverCarteirasSemTitular } from './helpers-patrimonio.js'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures'
import { construirAtivosQuantidadeSintetico } from '../unit/ingestion/ativos/fixtures'
import { abrirPendencia } from './helpers-pendencias.js'

test('F1.1 — Electron real: selo imediato, erro de meses com retry e valores preservados', async () => {
  const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-f1-e2e-'))
  const env = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(pasta, 'teste.db'), APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'referencias-inexistentes.json') }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env, timeout: 20_000 })
  try {
    const page = await app.firstWindow()
    const banco = await construirBancoASintetico([
      ['02/03/2026', 'Compra Março Sintética', 'Loja Teste', '11111', '-50,00', 'Saída'],
      ['02/04/2026', 'Compra Abril Sintética', 'Loja Teste', '22222', '-75,00', 'Saída']
    ])
    const ativos = await construirAtivosQuantidadeSintetico('-0.01', 'html')
    for (const [nome, bytes] of [['banco-sintetico.xlsx', banco], ['ativos-sinteticos.xls', ativos]] as const) {
      const resultado = await page.evaluate(async ({ nome, bytes }) => window.aureon.documentos.processarArquivo({ nomeArquivo: nome, bytes: new Uint8Array(bytes) }), { nome, bytes: [...bytes] })
      expect(resultado.reconhecido).toBe(true)
    }
    const valores = () => page.evaluate(async () => ({
      movimentacoes: (await window.aureon.movimentacoes.listar()).map((m) => ({ id: m.id, valor: m.valor })),
      posicoes: (await window.aureon.patrimonio.listarPosicoes()).map((p) => ({ id: p.id, quantidade: p.quantidade, saldo: p.saldoBruto, investimento: p.valorAplicado, ganho: p.ganho }))
    }))
    const antes = await valores()
    // Injeção só neste processo Electron descartável: a consulta real volta na terceira tentativa.
    await app.evaluate(({ ipcMain }) => {
      const canal = 'financeiro:mesesDisponiveis'
      const original = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers.get(canal)!
      ipcMain.removeHandler(canal)
      let chamadas = 0
      ipcMain.handle(canal, (evento, ...args) => {
        if (++chamadas <= 3) throw new Error('Falha sintética F1.1 de meses') // o provedor de Despesas e o Resumo leem uma vez cada; depois, as duas tentativas na Movimentações
        return original(evento, ...args)
      })
    })
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      await expect(page.getByTestId('despesas-meses-erro')).toContainText('Não foi possível carregar os meses')
      await expect(page.getByTestId('despesas-kpi-saidas')).toHaveCount(0)
      await expect(page.getByText('Atualizando recorte…', { exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click()
    }
    await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Abril de 2026')
    await expect(page.getByTestId('despesas-universo')).toContainText('Abril de 2026')
    await expect(page.getByTestId('despesas-kpi-saidas')).toBeVisible()
    await expect(page.getByTestId('despesas-kpi-saidas')).toContainText('75,00')
    { await page.getByTestId('despesas-universo').waitFor(); const m = page.getByTestId('despesas-mais-filtros') // Em janela estreita "Intervalo…" fica em "Mais filtros"
      if ((await m.count()) > 0 && (await m.getAttribute('aria-expanded')) === 'false') await m.click()
      const b = page.getByTestId('despesas-intervalo'); if ((await b.getAttribute('aria-expanded')) === 'false') await b.click() }
    await page.getByRole('button', { name: 'Todos os meses', exact: true }).click()
    await expect(page.getByTestId('despesas-kpi-saidas')).toContainText('125,00')
    await page.getByRole('button', { name: 'Março de 2026', exact: true }).click()
    await expect(page.getByTestId('despesas-kpi-saidas')).toBeVisible()
    await expect(page.getByTestId('despesas-kpi-saidas')).toContainText('50,00')
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-decisao-competencia')).toContainText('1 documento')
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1')
    await abrirPendencia(page, 'competencia')
    await expect(page.getByTestId('pendencias-cabecalho')).toContainText('1 decisão')
    await page.getByRole('button', { name: 'Informar mês no Patrimônio', exact: true }).click()
    await page.getByTestId('aba-patrimonio-carteira').click() // A lista de posições vive na aba Carteira
    await expect(page.getByTestId('patrimonio-resumo')).toContainText('Soma das posições listadas — não consolidada')
    await expect(page.getByTestId('patrimonio-valor-recorte')).toContainText('150,00')
    await page.getByTestId('botao-ocultar-valores').click()
    await expect(page.getByTestId('patrimonio-valor-recorte')).not.toContainText('150,00')
    await page.getByTestId('botao-ocultar-valores').click()
    await page.getByTestId('faixa-precisa').click() // o formulário do mês abre na gaveta da faixa de pendências
    const formulario = page.locator('[data-testid^="declarar-competencia-"]')
    await expect(formulario).toHaveCount(1)
    await formulario.getByLabel('Ano do documento').selectOption('2026')
    await formulario.getByLabel('Mês do documento').selectOption('4')
    await app.evaluate(({ ipcMain }) => {
      const canal = 'patrimonio:declararCompetencia'
      const original = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers.get(canal)!
      ipcMain.removeHandler(canal)
      let chamadas = 0
      ipcMain.handle(canal, (evento, ...args) => {
        if (++chamadas === 1) return { sucesso: false, motivo: 'conflito_versao' }
        if (chamadas === 2) throw new Error('Falha sintética F1.1 de declaração')
        return original(evento, ...args)
      })
    })
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
      await expect(formulario).toContainText('Não foi possível salvar')
      await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1')
      expect(await valores()).toEqual(antes)
    }
    await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(formulario).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByTestId('aba-patrimonio').click()
    await expect(page.getByTestId('nav-patrimonio')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1') // Resta só a carteira sem titular
    await resolverCarteirasSemTitular(page)
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toContainText('150,00')
    expect(await valores()).toEqual(antes)
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pendencias-vazio')).toContainText('Tudo certo')
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-sem-pendencias')).toBeVisible()
    writeFileSync(path.join(pasta, 'evidencia-f1.json'), JSON.stringify({ baseline: '606b256', meses: { marco: 50, abril: 75, todos: 125 }, erroMeses: 'duas falhas sem totais; retry recupera mês mais recente', competencia: 'conflito e falha mantêm 1; sucesso atualiza 1 → 0 sem navegar', valoresPreservados: true, banco: 'descartável', perfil: 'descartável' }, null, 2))
    console.log(`Evidência F1: ${path.join(pasta, 'evidencia-f1.json')}`)
  } finally { await app.close() }
})
