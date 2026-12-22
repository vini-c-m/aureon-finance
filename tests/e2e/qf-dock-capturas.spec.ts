import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'

/**
 * Capturas ANTES/DEPOIS da roda..03 + Dock. Electron REAL, banco e perfil descartáveis
 * % SINTÉTICOS. Só roda quando `AUREON_CAPTURAS_QF` aponta a pasta de saída (ex.: /depois); não é teste de regressão.
 * Requer `npm run build`.
 */
const saida = process.env['AUREON_CAPTURAS_QF']
test.skip(!saida, 'defina AUREON_CAPTURAS_QF=<pasta> para gerar as capturas')

const RESOLUCOES = [
  [1366, 768],
  [1536, 864],
  [1920, 1080],
  [2560, 1080],
  [3440, 1440]
] as const

let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-capturas-qf-'))
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // handle do SQLite no Windows; pasta temporária descartável
  }
})

async function lancar(): Promise<{ app: ElectronApplication; w: Page }> {
  const env: Record<string, string | undefined> = {
    ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'), APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
    AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json'), AUREON_SEM_CONFIG_PROJETO: 'true'
  }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`], env })
  const w = await app.firstWindow()
  await w.waitForLoadState('domcontentloaded')
  return { app, w }
}

async function importar(w: Page, arquivo: string) {
  await w.getByTestId('nav-adicionar-documentos').click()
  await w.getByTestId('input-arquivo').setInputFiles(arquivo)
  const item = w.getByTestId('documento-item').filter({ hasText: path.basename(arquivo) }).last()
  await expect(item.getByTestId('documento-estado')).not.toContainText(/Aguardando|Organizando/, { timeout: 60_000 })
  return item
}

test('capturas sintéticas: navegação, importação/reimportação, Carteira e resoluções', async () => {
  test.setTimeout(600_000)
  mkdirSync(saida!, { recursive: true })
  const foto = async (w: Page, nome: string, opcoes: { fullPage?: boolean } = {}) => {
    await w.waitForTimeout(700) // animações de entrada
    await w.screenshot({ path: path.join(saida!, `${nome}.png`), ...opcoes })
  }
  const extrato = path.join(dir, 'conta-sintetica.xlsx')
  writeFileSync(extrato, await construirBancoASintetico([
    LINHA_SALDO_ANTERIOR,
    ['03/04/2026', 'Entrada sintetica', 'Origem sintetica', '50001', '10.500,00', 'Entrada'],
    ['10/04/2026', 'PIX ENVIADO SINTETICO', 'Destino sintetico', '30000', '-6.000,00', 'Saída'],
    ['12/04/2026', 'Compra sintetica unica', 'Estabelecimento sintetico', '20001', '-154,56', 'Saída']
  ]))
  const ativos = path.join(dir, 'ativos-sinteticos.xls')
  writeFileSync(ativos, construirAtivosSintetico())

  const { app, w } = await lancar()
  try {
    await w.setViewportSize({ width: 1366, height: 768 })
    await expect(w.getByTestId('nav-home')).toBeVisible()
    await foto(w, '01-home-vazia-1366')

    // importação inicial + mês declarado
    await importar(w, extrato)
    const itemAtivos = await importar(w, ativos)
    const formulario = itemAtivos.locator('[data-testid^="declarar-competencia-"]')
    await formulario.getByLabel('Ano do documento').selectOption('2026')
    await formulario.getByLabel('Mês do documento').selectOption('4')
    await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(formulario).toHaveCount(0, { timeout: 15_000 })
    await foto(w, '02-importacao-inicial-1366', { fullPage: true })

    // sai, volta e reapresenta os mesmos bytes (cenário)
    await w.getByTestId('nav-home').click()
    await importar(w, extrato)
    await importar(w, ativos)
    await w.evaluate(() => (document.querySelector('.app-content__corpo') as HTMLElement | null)?.scrollTo(0, 0))
    await foto(w, '03-reimportacao-topo-1366')
    await w.getByTestId('fila-documentos').evaluate((e) => e.scrollIntoView({ block: 'end' }))
    await foto(w, '04-reimportacao-contadores-1366')
    await w.getByTestId('docs-aba-organizados').click()
    await w.locator('[data-testid="documentos-organizados"]').scrollIntoViewIfNeeded()
    await foto(w, '05-documentos-organizados-1366')

    // Carteira
    await w.getByTestId('nav-patrimonio').click()
    await w.getByTestId('aba-patrimonio-carteira').click()
    await expect(w.getByTestId('posicoes-lista')).toBeVisible({ timeout: 20_000 })
    await w.getByTestId('posicoes-lista').scrollIntoViewIfNeeded()
    await foto(w, '06-carteira-quantidades-1366')

    // navegação: passar o mouse (rótulo/ampliação), foco por teclado e item ativo
    await w.evaluate(() => (document.querySelector('.app-content__corpo') as HTMLElement | null)?.scrollTo(0, 0))
    await w.getByTestId('nav-movimentacoes').hover()
    await foto(w, '07-nav-hover-1366')
    await w.mouse.move(700, 400)
    await w.getByTestId('nav-pendencias').focus()
    await w.keyboard.press('ArrowDown')
    await foto(w, '08-nav-foco-teclado-1366')
    await w.getByTestId('nav-pendencias').click()
    await foto(w, '09-pendencias-1366')

    // gaveta aberta: o véu cobre a navegação
    await w.getByTestId('nav-patrimonio').click()
    await w.getByRole('button', { name: 'Fontes e documentos' }).first().click()
    await expect(w.locator('.gaveta')).toBeVisible()
    await foto(w, '10-patrimonio-gaveta-1366')
    await w.keyboard.press('Escape')

    // movimento reduzido: passar o mouse não amplia (só o rótulo aparece)
    await w.emulateMedia({ reducedMotion: 'reduce' })
    await w.getByTestId('nav-movimentacoes').hover()
    await foto(w, '12-movimento-reduzido-hover-1366')
    await w.emulateMedia({ reducedMotion: 'no-preference' })
    await w.mouse.move(700, 400)

    // janela baixa: todos os módulos continuam alcançáveis
    await w.setViewportSize({ width: 1024, height: 520 })
    await w.getByTestId('nav-home').click()
    await foto(w, '11-janela-baixa-1024x520')
    await expect(w.getByTestId('nav-configuracoes')).toBeInViewport()

    for (const [largura, altura] of RESOLUCOES) {
      await w.setViewportSize({ width: largura, height: altura })
      await w.getByTestId('nav-home').click()
      await foto(w, `20-home-${largura}x${altura}`)
      await w.getByTestId('nav-patrimonio').click()
      await foto(w, `21-patrimonio-${largura}x${altura}`)
      await w.getByTestId('nav-movimentacoes').click()
      await w.getByTestId('nav-movimentacoes').hover()
      await foto(w, `22-despesas-hover-${largura}x${altura}`)
      await w.mouse.move(Math.round(largura / 2), Math.round(altura / 2))
      const rolagem = await w.evaluate(() => ({ doc: document.documentElement.scrollWidth, janela: innerWidth }))
      expect(rolagem.doc, `sem rolagem horizontal em ${largura}x${altura}`).toBeLessThanOrEqual(rolagem.janela)
    }
  } finally {
    await app.close()
  }
})
