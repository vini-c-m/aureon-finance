import type { Page } from '@playwright/test'

/**
 * Home V3-C.1: os avisos de cobertura (vigência, integridade, escopo de faturas, competência C6) ficam num disclosure
 * compacto, fechado por padrão (resumo crítico sempre visível). Os E2E que verificam o CONTEÚDO desses avisos o abrem
 * explicitamente, como o usuário faria.
 */
export async function abrirCobertura(page: Page): Promise<void> {
  const detalhes = page.getByTestId('home-cobertura')
  await detalhes.waitFor({ timeout: 15_000 })
  const aberto = await detalhes.evaluate((el) => (el as HTMLDetailsElement).open)
  if (!aberto) await detalhes.locator('summary').click()
}
