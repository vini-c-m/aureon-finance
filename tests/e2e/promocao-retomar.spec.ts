import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Promoção interrompida (itens já extraídos, prontos, que não viraram fato definitivo): o aviso da Home/Financeiro oferece
 * "Retomar processamento" e o aviso some depois. 100% sintético, banco descartável. A interrupção é simulada fora do app (com o
 * aplicativo fechado) removendo as entidades definitivas e suas classificações — o estado que uma falha entre a extração e a
 * promoção deixaria. Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-retomar-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const dbPath = () => path.join(tempDir, 'retomar.db')

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

const contar = (tabela: string): number => {
  const db = new Database(dbPath(), { readonly: true })
  try {
    return (db.prepare(`SELECT COUNT(*) c FROM ${tabela}`).get() as { c: number }).c
  } finally {
    db.close()
  }
}

test('Electron real: promoção interrompida → aviso com "Retomar processamento" → fatos promovidos, aviso some, nada duplica', async () => {
  test.setTimeout(150_000)
  const extrato = path.join(tempDir, 'extrato.xlsx')
  writeFileSync(extrato, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))

  let { app, page } = await abrir()
  try {
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(extrato)
    await expect(page.getByTestId('documento-item').getByTestId('documento-estado')).toContainText(/organizado/i, { timeout: 40_000 })
    expect(contar('entidade_definitiva')).toBe(2)
    await app.close()

    // interrupção simulada: itens propostos continuam, mas nenhum virou fato definitivo
    const db = new Database(dbPath())
    db.exec('DELETE FROM classificacao_historico; DELETE FROM classificacao_financeira; DELETE FROM entidade_definitiva;')
    db.close()
    expect(contar('entidade_definitiva')).toBe(0)
    expect(contar('item_proposto')).toBe(2)

    ;({ app, page } = await abrir())
    // Sem nenhuma entidade definitiva não há mês no Financeiro: o aviso vive na Home, dentro de "Cobertura dos dados".
    await page.getByTestId('nav-home').click()
    await page.getByTestId('home-cobertura').locator('summary').click()
    const aviso = page.getByTestId('home-integridade')
    await expect(aviso).toContainText('Processamento pendente', { timeout: 15_000 })
    await expect(aviso).toContainText('não é uma decisão sua')

    await page.getByTestId('home-integridade-retomar').click()
    await expect(page.getByTestId('home-integridade')).toHaveCount(0, { timeout: 15_000 })
    expect(contar('entidade_definitiva')).toBe(2)
    expect(contar('item_proposto')).toBe(2)
    expect(contar('documento_fisico')).toBe(1)
  } finally {
    await app.close()
  }
})
