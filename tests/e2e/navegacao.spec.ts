import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

/**
 * Navegação como na imagem aprovada, no Electron real (banco DESCARTÁVEL, sem documentos): seis itens no menu, Pendências no menu, abas dentro de Despesas
 * e de Patrimônio, Configurações em quatro grupos e o primeiro passo claro na Visão geral vazia. Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-navegacao-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

test('Electron real: menu de seis itens, abas em Despesas e Patrimônio, Configurações em grupos e primeiro passo na Visão geral', async () => {
  test.setTimeout(120_000)
  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js')],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(tempDir, 'e2e.db') }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    // Visão geral vazia: um único passo claro.
    await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('home-primeiro-passo')).toContainText('Adicione seu primeiro extrato ou fatura')

    // Menu: seis itens, na ordem da imagem aprovada.
    const menu = page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('button').locator('.dock-caption') // legenda permanente de cada item
    await expect(menu).toHaveText(['Visão geral', 'Documentos', 'Despesas', 'Patrimônio', 'Pendências', 'Configurações'])
    await expect(page.locator('.app-header').getByTestId('nav-pendencias')).toHaveCount(0)

    // Despesas: abas Movimentações e Entradas e saídas; o item do menu segue em destaque.
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await expect(page.getByRole('heading', { name: 'Despesas', exact: true })).toBeVisible()
    await expect(page.getByTestId('aba-movimentacoes')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('aba-financeiro').click()
    await expect(page.getByTestId('aba-financeiro')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('nav-movimentacoes')).toHaveAttribute('aria-current', 'page')

    // Patrimônio: abas Patrimônio e Rentabilidade.
    await page.getByTestId('nav-patrimonio').click()
    await page.getByTestId('aba-performance').click()
    await expect(page.getByRole('heading', { name: 'Patrimônio', exact: true })).toBeVisible()
    await expect(page.getByTestId('nav-patrimonio')).toHaveAttribute('aria-current', 'page')

    // Pendências é item do menu.
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByRole('heading', { name: 'Pendências', exact: true })).toBeVisible()

    // Configurações: quatro grupos, nesta ordem; manutenção avançada recolhida.
    await page.getByTestId('nav-configuracoes').click()
    for (const id of ['categorias', 'senhas', 'seguranca', 'backup', 'regras', 'geral']) {
      await page.getByTestId(`config-aba-${id}`).click()
      await expect(page.getByTestId(`config-grupo-${id}`)).toBeVisible()
    }
    await expect(page.getByTestId('configuracoes-manutencao-avancada')).not.toHaveAttribute('open', '')
  } finally {
    await app.close()
  }
})
