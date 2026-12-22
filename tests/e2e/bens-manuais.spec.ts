import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { abrirSecoesPatrimonio, irParaPatrimonio } from './helpers-patrimonio.js'

/**
 * Cadastro manual de bens/patrimônio (requisito obrigatório da 1.0) no Electron REAL, banco descartável, 100% sintético:
 * cadastro (inclusive ANTES de qualquer documento), subtotal declarado e participação, edição com histórico, persistência após
 * fechar e reabrir, remoção sem apagar, fronteira de domínio (não altera o patrimônio informado) e privacidade global.
 * Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-bens-'))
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
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(tempDir, 'bens.db'), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function cadastrar(page: Page, bem: { descricao: string; tipo: string; valor: string; data: string }) {
  await page.getByTestId('bens-manuais-novo').click()
  await page.getByTestId('bem-manual-campo-descricao').fill(bem.descricao)
  await page.getByTestId('bem-manual-campo-tipo').fill(bem.tipo)
  await page.getByTestId('bem-manual-campo-valor').fill(bem.valor)
  await page.getByTestId('bem-manual-campo-data').fill(bem.data)
  await page.getByTestId('bem-manual-salvar').click()
  await expect(page.getByTestId('bem-manual-form')).toHaveCount(0)
}

test('Electron real: bens declarados — cadastro sem nenhum documento, subtotal, edição, persistência, remoção e privacidade', async () => {
  test.setTimeout(150_000)
  let { app, page } = await abrir()
  try {
    // 1. Patrimônio sem nenhum documento: o cadastro manual continua acessível (não depende de documentos importados).
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await expect(page.getByTestId('patrimonio-vazio')).toBeVisible()
    await expect(page.getByTestId('bens-manuais')).toBeVisible()
    await expect(page.getByTestId('bens-manuais-vazio')).toBeVisible()
    await expect(page.getByTestId('bens-manuais-subtotal')).toHaveCount(0)

    // 2. Cadastro: o bem aparece rotulado como declarado, com subtotal separado (nunca "patrimônio total") e participação.
    await cadastrar(page, { descricao: 'Apartamento sintético', tipo: 'Imóvel', valor: '450.000,00', data: '2026-09-01' })
    await cadastrar(page, { descricao: 'Carro sintético', tipo: 'Veículo', valor: '50.000,00', data: '2026-09-02' })
    const lista = page.getByTestId('bens-manuais-lista')
    await expect(lista.locator('li')).toHaveCount(2)
    await expect(lista).toContainText('Declarado por você')
    await expect(page.getByTestId('bens-manuais-subtotal')).toContainText('não é patrimônio total')
    await expect(page.getByTestId('bens-manuais-subtotal')).toContainText('500.000,00')
    await expect(lista.locator('li', { hasText: 'Apartamento sintético' }).locator('[data-testid$="-participacao"]')).toContainText('90,00% do subtotal declarado')
    await expect(lista.locator('li', { hasText: 'Carro sintético' }).locator('[data-testid$="-participacao"]')).toContainText('10,00% do subtotal declarado')

    // 3. Edição com histórico auditável.
    const apartamento = lista.locator('li', { hasText: 'Apartamento sintético' })
    await apartamento.getByRole('button', { name: 'Editar' }).click()
    await page.getByTestId('bem-manual-campo-valor').fill('480.000,00')
    await page.getByTestId('bem-manual-salvar').click()
    await expect(apartamento).toContainText('480.000,00')
    await apartamento.getByRole('button', { name: 'Ver histórico' }).click()
    await expect(apartamento).toContainText('Valor alterado')
    await expect(apartamento).toContainText('450.000,00')

    // 4. Fronteira de domínio: com um documento real (Ativos sintético) o patrimônio informado NÃO muda ao cadastrar/remover bens.
    const ativos = path.join(tempDir, 'ativos.xls')
    writeFileSync(ativos, construirAtivosSintetico())
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(ativos)
    await expect(page.getByTestId('documento-item').getByTestId('documento-estado')).toContainText(/organizado/i, { timeout: 40_000 })
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await expect(page.getByTestId('faixa-pendencias')).toBeVisible({ timeout: 15_000 })
    if (await page.getByTestId('faixa-precisa').count()) {
      await page.getByTestId('faixa-precisa').click()
      const pendente = page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').first()
      await pendente.waitFor({ timeout: 15_000 })
      await pendente.getByLabel('Ano do documento').selectOption('2026')
      await pendente.getByLabel('Mês do documento').selectOption('4')
      await pendente.getByRole('button', { name: 'Confirmar mês' }).click()
      await expect(page.getByTestId('gaveta-competencia-vazia')).toBeVisible({ timeout: 15_000 })
      await page.keyboard.press('Escape')
    }
    const total = page.getByTestId('resumo-carteira-patrimonio-total-valor')
    await expect(total).toBeVisible({ timeout: 15_000 })
    const patrimonioInformado = await total.innerText()
    expect(patrimonioInformado).not.toContain('480.000')
    await expect(page.getByTestId('bens-manuais-subtotal')).toContainText('530.000,00')

    // 5. Persistência: fechar e reabrir aponta para o MESMO banco.
    await app.close()
    ;({ app, page } = await abrir())
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    const aposReinicio = page.getByTestId('bens-manuais-lista').locator('li')
    await expect(aposReinicio).toHaveCount(2)
    await expect(page.getByTestId('bens-manuais-lista')).toContainText('480.000,00')
    await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toHaveText(patrimonioInformado)

    // 6. Privacidade global: nenhum valor monetário na seção de bens (texto, aria-label, title).
    await page.getByTestId('botao-ocultar-valores').click()
    const secao = page.getByTestId('bens-manuais')
    expect(await secao.innerText()).not.toMatch(/R\$\s?-?\d/)
    expect(await secao.innerHTML()).not.toMatch(/(aria-label|title)="[^"]*R\$\s?-?\d/)
    await page.getByTestId('botao-ocultar-valores').click()

    // 7. Remoção auditada: sai do subtotal e fica registrada como removida.
    const carro = page.getByTestId('bens-manuais-lista').locator('li', { hasText: 'Carro sintético' })
    await carro.getByRole('button', { name: 'Remover bem' }).click()
    await carro.getByRole('button', { name: 'Confirmar remoção' }).click()
    await expect(page.getByTestId('bens-manuais-lista').locator('li')).toHaveCount(1)
    await expect(page.getByTestId('bens-manuais-removidos')).toContainText('Removidos (1)')
    await expect(page.getByTestId('bens-manuais-subtotal')).toContainText('480.000,00')
  } finally {
    await app.close()
  }
})
