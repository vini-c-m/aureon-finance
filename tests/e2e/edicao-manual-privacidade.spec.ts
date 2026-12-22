import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { abrirSecoesPatrimonio } from './helpers-patrimonio.js'
import { irParaFinanceiro } from './helpers-navegacao.js'

/**
 * Privacidade na EDIÇÃO MANUAL (bem declarado e receita manual) no Electron REAL, banco descartável, 100% sintético: com "Ocultar valores"
 * o valor real (100000,00 / 250,00) NÃO existe em nenhuma superfície do formulário de edição — texto, `value`, placeholder, title, aria-*,
 * atributos do DOM nem a árvore de acessibilidade. Editar o valor exige "Mostrar valores"; ocultar ↔ mostrar não altera, salva nem descarta
 * nada; a preferência sobrevive ao reinício. Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-edicao-priv-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(tempDir, 'priv.db'), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

/** Todo o DOM (HTML com atributos) + `value`/placeholder dos campos + árvore de acessibilidade do trecho. */
async function superficies(page: Page, raiz: string): Promise<string> {
  const loc = page.getByTestId(raiz)
  const dom = await loc.evaluate((el) => [el.outerHTML, ...[...el.querySelectorAll('input, textarea, select')].map((e) => `${(e as HTMLInputElement).value}|${(e as HTMLInputElement).placeholder}`)].join('\n'))
  const aria = await loc.ariaSnapshot()
  return `${dom}\n${aria}`
}
const contem = (texto: string, formas: string[]) => formas.filter((f) => texto.includes(f))

test('Electron real: bem manual — oculto não expõe o valor ao Editar; Mostrar valores restaura a edição; ocultar de novo; reinício preserva a preferência', async () => {
  test.setTimeout(150_000)
  const FORMAS = ['100000,00', '100000.00', '100.000,00']
  let { app, page } = await abrir()
  try {
    await page.getByTestId('nav-patrimonio').click()
    await abrirSecoesPatrimonio(page)
    await page.getByTestId('bens-manuais-novo').click()
    await page.getByTestId('bem-manual-campo-descricao').fill('Apartamento sintético')
    await page.getByTestId('bem-manual-campo-tipo').fill('Imóvel')
    await page.getByTestId('bem-manual-campo-valor').fill('100.000,00')
    await page.getByTestId('bem-manual-salvar').click()
    await expect(page.getByTestId('bem-manual-form')).toHaveCount(0)

    // Oculta e tenta editar: o formulário abre, mas o valor não existe em lugar nenhum e salvar fica bloqueado.
    await page.getByTestId('botao-ocultar-valores').click()
    const item = page.locator('[data-testid^="bem-manual-"][data-estado="ativo"]').first()
    await item.getByRole('button', { name: 'Editar' }).click()
    await expect(page.getByTestId('bem-manual-form')).toBeVisible()
    await expect(page.getByTestId('bem-manual-campo-valor')).toHaveCount(0)
    await expect(page.getByTestId('bem-manual-campo-valor-oculto')).toBeVisible()
    await expect(page.getByTestId('bem-manual-salvar')).toBeDisabled()
    expect(contem(await superficies(page, 'bens-manuais'), FORMAS), 'valor do bem vazou com valores ocultos').toEqual([])
    await page.screenshot({ path: path.join(process.env['AUREON_EVIDENCIA_DIR'] ?? tempDir, 'bem-oculto-editando.png') })

    // Mostrar valores → a edição funciona normalmente (e o dado é o original).
    await page.getByTestId('bem-manual-campo-valor-mostrar').click()
    await expect(page.getByTestId('bem-manual-campo-valor')).toHaveValue('100000,00')
    await page.getByTestId('bem-manual-campo-valor').fill('120000,50')

    // Ocultar de novo no meio da edição: nada vaza (nem o valor novo), nada é salvo nem descartado.
    await page.getByTestId('botao-ocultar-valores').click()
    await expect(page.getByTestId('bem-manual-campo-valor')).toHaveCount(0)
    expect(contem(await superficies(page, 'bens-manuais'), [...FORMAS, '120000,50', '120000.50', '120.000,50'])).toEqual([])
    await expect(page.getByTestId('bem-manual-form')).toBeVisible()
    await page.getByTestId('botao-ocultar-valores').click() // volta a mostrar
    await expect(page.getByTestId('bem-manual-campo-valor')).toHaveValue('120000,50')
    await page.getByTestId('bem-manual-salvar').click()
    await expect(page.getByTestId('bem-manual-form')).toHaveCount(0)
    await expect(item).toContainText('120.000,50')

    // Reinício: a preferência (oculto) sobrevive e o valor continua mascarado, inclusive ao editar.
    await page.getByTestId('botao-ocultar-valores').click()
    await app.close()
    ;({ app, page } = await abrir())
    await page.getByTestId('nav-patrimonio').click()
    await abrirSecoesPatrimonio(page)
    await expect(page.getByTestId('botao-ocultar-valores')).toHaveAttribute('aria-pressed', 'true')
    await page.locator('[data-testid^="bem-manual-"][data-estado="ativo"]').first().getByRole('button', { name: 'Editar' }).click()
    await expect(page.getByTestId('bem-manual-campo-valor-oculto')).toBeVisible()
    expect(contem(await superficies(page, 'bens-manuais'), ['120000,50', '120.000,50', '120000.50', ...FORMAS])).toEqual([])
  } finally {
    await app.close()
  }
})

test('Electron real: receita manual — oculto não expõe o valor ao Editar; Mostrar valores restaura a edição; ocultar de novo; reinício preserva a preferência', async () => {
  test.setTimeout(150_000)
  const FORMAS = ['250,00', '250.00']
  let { app, page } = await abrir()
  try {
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-vazio')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('receitas-manuais-nova').click()
    await page.getByTestId('receita-manual-campo-descricao').fill('Aluguel sintético')
    await page.getByTestId('receita-manual-campo-valor').fill('250,00')
    await page.getByTestId('receita-manual-salvar').click()
    await expect(page.getByTestId('receita-manual-form')).toHaveCount(0, { timeout: 15_000 })

    await page.getByTestId('botao-ocultar-valores').click()
    const item = page.locator('[data-testid^="receita-manual-"][data-estado="ativa"]').first()
    await item.getByRole('button', { name: 'Editar' }).click()
    await expect(page.getByTestId('receita-manual-form')).toBeVisible()
    await expect(page.getByTestId('receita-manual-campo-valor')).toHaveCount(0)
    await expect(page.getByTestId('receita-manual-campo-valor-oculto')).toBeVisible()
    await expect(page.getByTestId('receita-manual-salvar')).toBeDisabled()
    expect(contem(await superficies(page, 'receitas-manuais'), FORMAS), 'valor da receita vazou com valores ocultos').toEqual([])
    await page.screenshot({ path: path.join(process.env['AUREON_EVIDENCIA_DIR'] ?? tempDir, 'receita-oculta-editando.png') })

    await page.getByTestId('receita-manual-campo-valor-mostrar').click()
    await expect(page.getByTestId('receita-manual-campo-valor')).toHaveValue('250,00')
    await page.getByTestId('receita-manual-campo-valor').fill('260,00')

    await page.getByTestId('botao-ocultar-valores').click()
    await expect(page.getByTestId('receita-manual-campo-valor')).toHaveCount(0)
    expect(contem(await superficies(page, 'receitas-manuais'), [...FORMAS, '260,00', '260.00'])).toEqual([])
    await expect(page.getByTestId('receita-manual-form')).toBeVisible()
    await page.getByTestId('botao-ocultar-valores').click()
    await expect(page.getByTestId('receita-manual-campo-valor')).toHaveValue('260,00')
    await page.getByTestId('receita-manual-salvar').click()
    await expect(page.getByTestId('receita-manual-form')).toHaveCount(0, { timeout: 15_000 })

    await page.getByTestId('botao-ocultar-valores').click()
    await app.close()
    ;({ app, page } = await abrir())
    await irParaFinanceiro(page)
    await expect(page.getByTestId('botao-ocultar-valores')).toHaveAttribute('aria-pressed', 'true')
    await page.locator('[data-testid^="receita-manual-"][data-estado="ativa"]').first().getByRole('button', { name: 'Editar' }).click()
    await expect(page.getByTestId('receita-manual-campo-valor-oculto')).toBeVisible()
    expect(contem(await superficies(page, 'receitas-manuais'), ['260,00', '260.00', ...FORMAS])).toEqual([])
  } finally {
    await app.close()
  }
})
