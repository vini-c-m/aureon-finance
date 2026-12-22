import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { irParaFinanceiro } from './helpers-navegacao.js'

/**
 * E2E Electron real da MOVIMENTAÇÃO MANUAL (M1/T1) em banco DESCARTÁVEL, sem nenhum documento: a pessoa adiciona uma movimentação, o mês
 * passa a existir e a Saída entra pelo contrato canônico; o formulário nunca grava com valores ocultos; cancelar exige motivo e tira do mês sem apagar. Valores
 * digitados são sintéticos. Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-mov-manual-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

async function abrir(dbPath: string): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js')],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath }
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

test('Electron real: movimentação manual sem documento — entra no mês como Saída, cancelar pede motivo e tira do mês', async () => {
  test.setTimeout(180_000)
  const { app, window } = await abrir(path.join(tempDir, 'e2e.db'))
  try {
    await irParaFinanceiro(window)
    await expect(window.getByTestId('financeiro-vazio')).toBeVisible({ timeout: 15_000 })
    await expect(window.getByTestId('movimentacoes-manuais-nota')).toContainText('nunca adiciona nada sozinho')
    await expect(window.getByTestId('movimentacoes-manuais-vazio')).toBeVisible()

    await window.getByTestId('movimentacoes-manuais-nova').click()
    await window.getByTestId('movimentacao-manual-campo-descricao').fill('Compra de teste')
    await window.getByTestId('movimentacao-manual-campo-valor').fill('12,34')
    await window.getByTestId('movimentacao-manual-salvar').click()
    await expect(window.getByTestId('movimentacao-manual-form')).toHaveCount(0, { timeout: 15_000 })

    // O mês passou a existir e a Saída entra pelo contrato canônico.
    await expect(window.getByTestId('financeiro-saidas')).toBeVisible({ timeout: 15_000 })
    await expect(window.getByTestId('financeiro-saidas')).toContainText('12,34')
    // "Movimentações adicionadas por você" moram em Movimentações, junto da lista onde elas aparecem.
    await window.getByTestId('aba-movimentacoes').click()
    await expect(window.getByTestId('movimentacoes-lista')).toContainText('Compra de teste', { timeout: 15_000 })
    const item = window.getByTestId('movimentacoes-manuais-lista').getByRole('listitem').first()
    await expect(item).toContainText('Compra de teste')
    await expect(item).toContainText('Adicionada por você')

    // Cancelar exige o motivo e tira do mês (sem apagar).
    await item.getByRole('button', { name: 'Cancelar movimentação' }).click()
    await expect(item.getByRole('button', { name: 'Confirmar cancelamento' })).toBeDisabled()
    await item.getByPlaceholder('Por que cancelar?').fill('lancei por engano')
    await item.getByRole('button', { name: 'Confirmar cancelamento' }).click()
    await expect(window.getByTestId('movimentacoes-manuais-vazio')).toBeVisible({ timeout: 15_000 })
    await window.getByTestId('aba-financeiro').click()
    await expect(window.getByTestId('financeiro-vazio')).toBeVisible({ timeout: 15_000 })
    await expect(window.getByTestId('financeiro-saidas')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
