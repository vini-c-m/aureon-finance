import type { Page } from '@playwright/test'
import { abrirSecoesPatrimonio } from './helpers-patrimonio.js'

/**
 * F13 + (auditoria UX de Despesas, 2026-11): o item "Despesas" do menu abre direto no "Resumo do mês" (id `financeiro`, antes "Entradas e saídas") e
 * "Movimentações" (id `movimentacoes`) é a segunda aba; "Rentabilidade" (id `performance`) é uma aba de Patrimônio. Estes helpers fazem o caminho do usuário: item do menu + aba.
 */
export async function irParaFinanceiro(page: Page): Promise<void> {
  await page.getByTestId('nav-movimentacoes').click()
  await page.getByTestId('aba-financeiro').click() // já é a aba inicial; o clique é idempotente
  await abrirIdentificadas(page)
}

/** "Receitas e despesas identificadas" ficam recolhidas no Resumo do mês; abre quando o resumo carregou (sem resumo, não faz nada). */
export async function abrirIdentificadas(page: Page, esperaMs = 8_000): Promise<void> {
  const bloco = page.getByTestId('financeiro-identificadas-recolhivel')
  try {
    await bloco.waitFor({ state: 'attached', timeout: esperaMs })
  } catch {
    return
  }
  if (!(await bloco.evaluate((e) => (e as HTMLDetailsElement).open))) await bloco.locator('summary').first().click()
  // o clique rola até o bloco; volta ao topo para o resto do teste ver o Resumo como o usuário o encontra ao entrar
  await page.evaluate(() => (document.querySelector('.app-content__corpo') as HTMLElement | null)?.scrollTo(0, 0))
}

export async function irParaMovimentacoes(page: Page): Promise<void> {
  await page.getByTestId('nav-movimentacoes').click()
  await page.getByTestId('aba-movimentacoes').click()
}

export async function irParaPerformance(page: Page): Promise<void> {
  await page.getByTestId('nav-patrimonio').click()
  await page.getByTestId('aba-performance').click()
}

/** Clica um destino pelo testid do menu da época (`nav-financeiro`/`nav-performance` viraram abas): mantém loops que percorrem todas as telas. */
export async function clicarNav(page: Page, testid: string): Promise<void> {
  if (testid === 'nav-financeiro') return irParaFinanceiro(page)
  if (testid === 'nav-performance') return irParaPerformance(page)
  if (testid === 'nav-movimentacoes') return irParaMovimentacoes(page)
  await page.getByTestId(testid).click()
  if (testid === 'nav-patrimonio') await abrirSecoesPatrimonio(page)
}

/** O bloco "Despesas identificadas" saiu da tela; o subtotal por fonte é conferido pelo mesmo canal que a tela usa. */
export const parcelaDespesas = (page: Page, periodo: { ano: number; mes: number }, parcela: 'compraFaturaC6' | 'compraFaturaItau' | 'despesaExplicita') =>
  page.evaluate(async ([p, k]) => (await (window as any).aureon.financeiro.resumoMensal(p)).despesasIdentificadas.parcelas[k as string] as { quantidade: number; total: string | null }, [periodo, parcela] as const)
