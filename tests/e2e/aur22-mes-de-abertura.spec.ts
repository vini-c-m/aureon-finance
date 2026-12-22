/**
 *  No Electron REAL: com o mês mais recente INCOMPLETO (carteira sem titular em maio), a Home e Despesas abrem no último mês COMPLETO (abril), as duas no
 * mesmo mês, sem mostrar maio antes. Quem escolhe outro mês continua nele enquanto está em Despesas. Dados 100% sintéticos, banco e perfil descartáveis. Requer `npm run build`.
 */
import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { abrirAppComDadosSinteticos } from './helpers-insights.js'

test.setTimeout(240_000)

test('mês de abertura: último mês completo, igual na Home e em Despesas, sem mês provisório', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-aur22-'))
  const { app, page, erros } = await abrirAppComDadosSinteticos(dir, { prepararMeses: false })
  try {
    // Home recarregada do zero: registra todo texto de mês que o resumo do Fluxo mostrar, desde a primeira pintura.
    await app.context().addInitScript(() => {
      const w = window as unknown as { __meses: string[] }
      w.__meses = []
      new MutationObserver(() => {
        const t = document.querySelector('.home3-fluxo__mes')?.textContent?.trim()
        if (t && w.__meses.at(-1) !== t) w.__meses.push(t)
      }).observe(document, { subtree: true, childList: true, characterData: true })
    })
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await page.getByTestId('nav-home').click()
    const mesHome = page.locator('.home3-fluxo__mes')
    await expect(mesHome).toContainText('Abril de 2026', { timeout: 60_000 })
    const vistos = await page.evaluate(() => (window as unknown as { __meses: string[] }).__meses)
    expect(vistos.filter((t) => !t.startsWith('Abril de 2026'))).toEqual([]) // nunca maio "e depois abril"

    await page.getByTestId('nav-movimentacoes').click()
    await expect(page.getByTestId('financeiro-mes-atual')).toContainText('Abril de 2026', { timeout: 60_000 })

    // a escolha da pessoa vale ENQUANTO ela está em Despesas: trocar de aba dentro do grupo não a "corrige" de volta
    await page.getByTestId('financeiro-mes-seguinte').click()
    await expect(page.getByTestId('financeiro-mes-atual')).toContainText('Maio de 2026')
    for (const aba of ['aba-financeiro', 'aba-movimentacoes', 'aba-financeiro']) {
      await page.getByTestId(aba).click()
      await expect(page.getByTestId('financeiro-mes-atual')).toContainText('Maio de 2026')
    }
    // sair do grupo e voltar segue a regra de navegação de sempre (anterior): entra de novo no mês PADRÃO — agora o último completo
    await page.getByTestId('nav-home').click()
    await expect(mesHome).toContainText('Abril de 2026', { timeout: 60_000 })
    await page.getByTestId('nav-movimentacoes').click()
    await expect(page.getByTestId('financeiro-mes-atual')).toContainText('Abril de 2026')
    expect(erros).toEqual([])
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
