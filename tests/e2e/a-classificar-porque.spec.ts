import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { irParaMovimentacoes } from './helpers-navegacao.js'

/**
 * "Por que está a classificar?" no Electron real (dados sintéticos, banco e perfil descartáveis): cada linha sem finalidade explicada
 * traz o motivo que o DTO já informa, fechado por padrão; a linha classificada não traz nada. Nenhum valor ou classificação muda.
 */
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-porque-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

test('A classificar: explicação por linha, fechada por padrão, com o que é seguro afirmar', async () => {
  test.setTimeout(120_000)
  const env: Record<string, string | undefined> = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'a.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'referencias-inexistentes.json') }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`], env })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1440, height: 900 })
    const conta = path.join(base, 'extrato.xlsx')
    writeFileSync(conta, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(conta)
    await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText(/organizado|Extrato/i, { timeout: 30_000 })

    await irParaMovimentacoes(page)
    await page.getByRole('button', { name: /^A classificar/ }).click()
    const explicacoes = page.locator('[data-testid$="-porque"]')
    await expect(explicacoes.first()).toBeVisible()
    const motivos = await explicacoes.evaluateAll((els) => els.map((e) => e.getAttribute('data-motivo')))
    expect(motivos.length).toBeGreaterThan(0)
    for (const m of motivos) expect(['decisao-obrigatoria', 'sem-finalidade', 'natureza-indefinida', 'sugestao', 'credito', 'sem-regra-segura']).toContain(m)

    const primeira = explicacoes.first()
    await expect(primeira).not.toHaveAttribute('open', '')
    await primeira.locator('summary').click()
    await expect(primeira).toHaveAttribute('open', '')
    await expect(primeira).toContainText('O que o Aureon afirma com segurança')
    await expect(primeira).toContainText(/já conta nas (Saídas|Entradas)|fora de Entradas e Saídas/)
    await expect(primeira.locator('summary')).toBeFocused()
  } finally {
    await app.close()
  }
})
