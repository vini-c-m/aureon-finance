import { expect, test, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * Teste de fumaça do aplicativo real (Electron) na edição de portfólio: o app abre e mostra a interface, sempre com banco, perfil,
 * APPDATA e LOCALAPPDATA descartáveis (nenhum perfil real é usado). A identidade própria é verificada em `tests/unit/isolamento-portfolio.test.ts`.
 * Requer `npm run build`.
 */
let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-smoke-'))
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    /* pasta temporária descartável */
  }
})

test('o aplicativo abre em perfil descartável e sem erros de console', async () => {
  const app = await electron.launch({
    args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'profile')}`],
    env: {
      ...process.env,
      AUREON_TEST_MODE: 'true',
      AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'),
      APPDATA: path.join(dir, 'roaming'),
      LOCALAPPDATA: path.join(dir, 'local')
    }
  })
  try {
    const identidade = await app.evaluate(({ app: a }) => ({ userData: a.getPath('userData') }))
    expect(path.resolve(identidade.userData).toLowerCase().startsWith(path.resolve(dir).toLowerCase())).toBe(true) // o perfil real nunca é usado

    const erros: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (e) => erros.push(e.message))
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('heading', { name: /Visão geral/ })).toBeVisible()
    expect(erros).toEqual([])
  } finally {
    await app.close()
  }
})
