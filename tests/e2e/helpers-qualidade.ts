import type { Page } from '@playwright/test'

/**
 * Os avisos de cobertura do Financeiro vivem atrás do chip "Dados parciais · ver o que falta". Abre a gaveta quando há avisos (o chip vira botão); sem avisos não faz nada.
 */
export async function abrirQualidadeDoMes(page: Page, esperaMs = 6_000, testId = 'financeiro-qualidade'): Promise<void> {
  const botao = page.getByTestId(`${testId}-chip`).and(page.locator('button'))
  try {
    await botao.waitFor({ state: 'visible', timeout: esperaMs })
  } catch {
    return
  }
  if ((await botao.getAttribute('aria-expanded')) === 'false') await botao.click()
}
