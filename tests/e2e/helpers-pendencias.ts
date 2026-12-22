import { expect, type Page } from '@playwright/test'
import type { IdCartao } from '../../app/renderer/src/pendencias/submodulos.js'

/** Cada fonte pertence a um submódulo da Central de Pendências: a aba onde o cartão mora. */
const ABA_DO_CARTAO: Record<IdCartao, 'despesas-receitas' | 'patrimonio' | 'documentos'> = {
  pixTedMaterial: 'despesas-receitas', conciliacaoCartao: 'despesas-receitas', cartoesNovos: 'despesas-receitas', loteCategorizacao: 'despesas-receitas', pixSemFinalidade: 'despesas-receitas',
  itens: 'patrimonio', rendaPendenteQualificacao: 'patrimonio', ativosSemClassificacao: 'patrimonio', fluxosContaBtg: 'patrimonio',
  btg: 'documentos', santander: 'documentos', itau: 'documentos', c6: 'documentos', ocr: 'documentos', ocrConferir: 'documentos', ocrInterrompido: 'documentos', revisaoSantander: 'documentos', extratosSobrepostos: 'documentos', competencia: 'documentos'
}

/**
 * Abre a rota Pendências e o cartão da fonte (aba do submódulo + cartão), deixando o componente de decisão REAL visível na gaveta ou no painel fixo.
 * Se o detalhe já está aberto para esse cartão, não reabre.
 */
export async function abrirPendencia(page: Page, id: IdCartao, opcoes: { navegar?: boolean; timeout?: number } = {}): Promise<void> {
  const t = opcoes.timeout ?? 20_000
  if (opcoes.navegar !== false) {
    // uma gaveta aberta cobre o menu lateral: fecha antes de navegar (como a pessoa faria)
    if (await page.getByTestId('gaveta-fechar').count()) await page.getByTestId('gaveta-fechar').click()
    await page.getByTestId('nav-pendencias').click({ timeout: Math.max(t, 30_000) })
  }
  await page.getByTestId(`pc-aba-${ABA_DO_CARTAO[id]}`).click({ timeout: t })
  const hospedado = page.getByTestId(`pc-hospedado-${id}`)
  if (await hospedado.count()) return
  await page.getByTestId(`pc-cartao-${id}`).click({ timeout: t })
  await expect(hospedado).toBeVisible({ timeout: Math.max(t, 15_000) })
}

/** Fecha o detalhe (gaveta ou painel fixo), se aberto. */
export async function fecharDetalhePendencia(page: Page): Promise<void> {
  const fundo = page.getByTestId('gaveta-fechar')
  if (await fundo.count()) {
    await fundo.click()
    return
  }
  const fixo = page.getByTestId('pc-detalhe-fechar')
  if (await fixo.count()) await fixo.click()
}

/** Aguarda o cartão de uma fonte aparecer (leituras assíncronas, como OCR): relê a rota até existir e então o abre. */
export async function aguardarEAbrirPendencia(page: Page, id: IdCartao, timeoutMs: number): Promise<void> {
  await fecharDetalhePendencia(page)
  await expect
    .poll(
      async () => {
        await page.getByTestId('nav-home').click()
        await page.getByTestId('nav-pendencias').click()
        await page.getByTestId(`pc-aba-${ABA_DO_CARTAO[id]}`).click()
        return page.getByTestId(`pc-cartao-${id}`).count()
      },
      { timeout: timeoutMs, intervals: [3_000, 5_000] }
    )
    .toBeGreaterThan(0)
  await abrirPendencia(page, id, { navegar: false })
}
