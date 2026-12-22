import type { Page } from '@playwright/test'

/**
 * As seções de apoio de Patrimônio vêm recolhidas. Estes specs exercitam o CONTEÚDO delas, então um observador (só no teste) abre cada `details.pat-secao` assim que ela aparece.
 * O comportamento recolhido por padrão tem o seu próprio spec (patrimonio-simplificado.spec.ts), que NÃO usa este helper.
 */
export async function abrirSecoesPatrimonio(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __abreSecoesPatrimonio?: boolean }
    const abrir = () => document.querySelectorAll('details.pat-secao:not([open])').forEach((d) => d.setAttribute('open', ''))
    if (!w.__abreSecoesPatrimonio) {
      w.__abreSecoesPatrimonio = true
      new MutationObserver(abrir).observe(document.body, { childList: true, subtree: true })
    }
    abrir()
  })
}

/**
 * Patrimônio tem quatro abas (Visão geral, Carteira, Rentabilidade, Proventos e resultado) e UM mês na barra de abas. Estes helpers fazem o caminho do usuário: item do menu + aba.
 */
export async function irParaPatrimonio(page: Page): Promise<void> {
  await page.getByTestId('nav-patrimonio').click()
  await page.getByTestId('aba-patrimonio').click()
}

export async function irParaCarteira(page: Page): Promise<void> {
  await page.getByTestId('nav-patrimonio').click()
  await page.getByTestId('aba-patrimonio-carteira').click()
}

export async function irParaProventos(page: Page): Promise<void> {
  await page.getByTestId('nav-patrimonio').click()
  await page.getByTestId('aba-patrimonio-proventos').click()
}

/**
 * Na aba "Proventos e resultado" o mês é o do grupo (a data-base mais recente ao entrar). Os specs de proventos querem o mês em que há crédito: volta mês a mês pelo seletor da barra
 * de abas até o total de Meus Proventos aparecer (no máximo `limite` passos). Só navega no calendário; não interpreta nenhum valor.
 */
export async function irParaMesComProventos(page: Page, limite = 14): Promise<void> {
  const total = page.getByTestId('meus-proventos-total')
  for (let i = 0; i <= limite; i++) {
    await page.locator('[data-testid^="meus-proventos-carregando"]').first().waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined)
    if (await total.isVisible().catch(() => false)) return
    const anterior = page.getByTestId('patrimonio-mes-anterior')
    if (!(await anterior.isEnabled().catch(() => false))) break
    await anterior.click()
    await page.waitForTimeout(250)
  }
}

/** Escolhe o mês do grupo pelo seletor ‹ mês › da barra de abas (rótulo como exibido, ex.: "Abril de 2026"): recua até achar; se não achar, avança do início. */
export async function irParaMesDoGrupo(page: Page, rotulo: string, limite = 36): Promise<void> {
  const atual = page.getByTestId('patrimonio-mes-atual')
  const mostra = async () => ((await atual.textContent()) ?? '').includes(rotulo)
  for (let i = 0; i < limite && !(await mostra()); i++) {
    const anterior = page.getByTestId('patrimonio-mes-anterior')
    if (!(await anterior.isEnabled())) break
    await anterior.click()
  }
  for (let i = 0; i < limite && !(await mostra()); i++) {
    const seguinte = page.getByTestId('patrimonio-mes-seguinte')
    if (!(await seguinte.isEnabled())) break
    await seguinte.click()
  }
}

/** "mês não informado" mora na faixa de pendências de Patrimônio e o formulário abre na gaveta lateral. Abre a gaveta e espera o primeiro formulário. */
export async function abrirGavetaCompetencia(page: Page): Promise<void> {
  await page.getByTestId('faixa-precisa').click({ timeout: 20_000 })
  await page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').first().waitFor({ timeout: 20_000 })
}

/** Espera a declaração terminar (o formulário some) e fecha a gaveta com Esc, como o usuário. */
export async function fecharGavetaPatrimonio(page: Page): Promise<void> {
  await page.locator('[data-testid^="declarar-competencia-"]').first().waitFor({ state: 'detached', timeout: 20_000 }).catch(() => undefined)
  await page.keyboard.press('Escape')
  await page.locator('[data-testid^="gaveta-"]:not([data-testid="gaveta-fundo"])').first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined)
}

/** Abre a gaveta "Fontes e documentos" (mês e titular declarados) a partir da linha de contexto de Patrimônio. */
export async function abrirGavetaFontes(page: Page): Promise<void> {
  await page.getByTestId('patrimonio-fontes-documentos').click({ timeout: 20_000 })
  await page.getByTestId('gaveta-fontes').waitFor({ timeout: 10_000 })
}

/** Abre a gaveta "Minhas carteiras" a partir do recorte da aba Carteira. */
export async function abrirGavetaCarteiras(page: Page): Promise<void> {
  await page.getByTestId('patrimonio-minhas-carteiras').click({ timeout: 20_000 })
  await page.getByTestId('gaveta-carteiras').waitFor({ timeout: 10_000 })
}

/** Fecha a gaveta aberta com Esc (como o usuário) e espera ela sumir. */
export async function fecharGavetaAberta(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await page.locator('[data-testid^="gaveta-"]:not([data-testid="gaveta-fundo"])').first().waitFor({ state: 'detached', timeout: 10_000 })
}

/** Carteira com mês e sem titular é uma decisão. Exige que ela exista e a resolve pelo mesmo canal da tela, com confirmação explícita. Titular sintético. */
export async function resolverCarteirasSemTitular(page: Page): Promise<void> {
  const r = await page.evaluate(async () => {
    const { fontes } = await window.aureon.patrimonio.titularidadeListar()
    const itens = fontes.filter((f) => f.origem === 'Ativos' && f.titular === null).map((f) => ({ documentoFisicoId: f.referenciaDocumentoId, versaoEsperada: f.versao }))
    const pendentes = await window.aureon.patrimonio.ativosSemTitular()
    const quantidade = pendentes.estado === 'ok' ? pendentes.documentos.length : -1
    const resultado = await window.aureon.patrimonio.titularidadeVincular({ itens, titular: 'Titular Sintetico', confirmado: true })
    window.dispatchEvent(new Event('aureon:pendencias-mudaram'))
    return { quantidade, itens: itens.length, sucesso: resultado.sucesso }
  })
  if (r.quantidade < 1 || r.itens !== r.quantidade || !r.sucesso) throw new Error(`carteira sem titular não resolvida: ${JSON.stringify(r)}`)
}
