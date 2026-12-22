import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { abrirAppComDadosSinteticos, capturar } from './helpers-insights.js'

/**
 * Aureon Insights no Electron real, com banco descartável e % sintéticos (nenhum dado real, nenhum corpus, nenhuma credencial).
 * Cobre: faixa da Home que segue o mês do Fluxo, clique que leva ao dado com "← Voltar" no mesmo mês, pausa lembrada depois de recarregar,
 * movimento reduzido, "Ocultar valores", faixa de Despesas e de Patrimônio, e nenhum erro de console.
 */
let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-insights-'))
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`[teste] não foi possível limpar ${dir}: ${(e as Error).message}`)
  }
})

test('Aureon Insights: Home, Despesas e Patrimônio no app real', async () => {
  test.setTimeout(240_000)
  const { app, page, erros } = await abrirAppComDadosSinteticos(dir)
  try {
    // ----- Home: a faixa segue o mês escolhido no gráfico de Fluxo -----
    await page.getByTestId('nav-home').click()
    const faixaHome = page.getByTestId('insights-home')
    await expect(faixaHome).toBeVisible({ timeout: 20_000 })
    await expect(faixaHome).toContainText('Maio de 2026 · mês escolhido no Fluxo')
    const resultado = page.getByTestId('insight-home-resultado')
    await expect(resultado).toContainText('Resultado do mês')
    await expect(page.getByTestId('insight-numero-home-resultado')).toHaveText('+ R$ 1.270,00') // 1.300,00 − 30,00
    await expect(page.getByTestId('insight-numero-home-variacao-resultado')).toHaveText('- R$ 150,00') // vs abril (1.420,00): com o próprio sinal, sem rótulo de juízo

    // troca o mês no gráfico: a faixa refaz para o mês escolhido
    await page.locator('[data-testid^="home-fluxo-mes-"]').nth(1).click() // meses em ordem: mar, abr, mai
    await expect(faixaHome).toContainText('Abril de 2026 · mês escolhido no Fluxo')
    await expect(page.getByTestId('insight-numero-home-resultado')).toHaveText('+ R$ 1.420,00')

    // clique leva ao dado do MESMO mês e "Voltar" retorna ao mesmo mês (o cursor sobre a faixa pausa o Marquee, como a pessoa faria ao mirar)
    await faixaHome.hover()
    await page.getByTestId('insight-home-resultado').click()
    await expect(page.getByTestId('financeiro-modulo-mes')).toBeVisible()
    await expect(page.getByTestId('financeiro-resultado')).toContainText('1.420,00')
    await expect(page.getByTestId('insight-voltar')).toContainText('Home · Abril de 2026')
    await page.getByTestId('insight-voltar-botao').click()
    await expect(page.getByTestId('insights-home')).toContainText('Abril de 2026 · mês escolhido no Fluxo')
    await expect(page.getByTestId('insight-voltar')).toHaveCount(0)

    // com categorias: "maior categoria" e "o que mais mudou" aparecem e levam ao dado do mesmo mês
    await expect(page.getByTestId('insight-home-maior-categoria')).toContainText('Alimentacao')
    await page.getByTestId('insights-home').hover() // o cursor sobre a lista a mantém parada enquanto se clica
    await page.getByTestId('insight-home-maior-categoria').click()
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
    await expect(page.getByTestId('insight-voltar')).toContainText('Home · Abril de 2026')
    await page.getByTestId('insight-voltar-botao').click()
    await expect(page.getByTestId('insights-home')).toContainText('Abril de 2026 · mês escolhido no Fluxo')

    // ----- pausa lembrada: sobrevive a recarregar o app -----
    // Home com mais de 3 destaques: o Marquee vertical rola e o botão de pausa existe.
    const pausa = page.getByTestId('insights-home-pausa')
    await expect(pausa).toBeVisible()
    await expect(page.getByTestId('insights-home-contador')).toHaveText(/^\d+ destaques$/)
    await pausa.click()
    await expect(pausa).toHaveAttribute('aria-pressed', 'true')
    await page.reload()
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('insights-home-pausa')).toHaveAttribute('aria-pressed', 'true')
    // parada: com o cursor fora, o trilho do Marquee não se move
    await page.mouse.move(5, 5)
    const posicao = () => page.locator('[data-testid="insights-home-lista"] > .marquee__trilho').first().evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).m42)
    const p0 = await posicao()
    await page.waitForTimeout(2_000)
    expect(await posicao()).toBe(p0)
    await page.getByTestId('insights-home-pausa').click() // retoma e devolve ao padrão
    await expect(page.getByTestId('insights-home-pausa')).toHaveAttribute('aria-pressed', 'false')
    await capturar(page, 'home')

    // ----- Ocultar valores: nenhum valor em R$ na faixa -----
    await page.getByTestId('botao-ocultar-valores').click()
    const textoOculto = await page.getByTestId('insights-home').innerText()
    expect(textoOculto).not.toMatch(/R\$\s?\d/)
    await page.getByTestId('botao-ocultar-valores').click()

    // ----- movimento reduzido: nada se move sozinho -----
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.getByTestId('insights-home')).toHaveClass(/ins--reduzido/)
    await expect(page.getByTestId('insights-home-pausa')).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    // ----- Despesas: destaques do mês (Maio: Transporte entra, Alimentação sai de cena) -----
    await page.getByTestId('nav-movimentacoes').click()
    await page.getByTestId('aba-financeiro').click()
    const faixaDesp = page.getByTestId('insights-despesas')
    await expect(faixaDesp).toBeVisible({ timeout: 20_000 })
    await expect(faixaDesp).toContainText('Destaques do mês')
    await page.emulateMedia({ reducedMotion: 'reduce' }) // lista estática: todos os destaques no DOM, sem depender da alternância
    await expect(page.getByTestId('insight-numero-despesas-alta')).toHaveText('+ R$ 30,00') // Transporte: 0 → 30
    await expect(page.getByTestId('insight-numero-despesas-queda')).toHaveText('- R$ 80,00') // Alimentação: 80 → 0
    await expect(page.getByTestId('insight-numero-despesas-concentracao')).toHaveText('100%')
    await expect(page.getByTestId('insight-numero-despesas-maior')).toHaveText('R$ 30,00')
    // os números dos destaques são os do backend: o KPI de Saídas do Resumo e a faixa não se contradizem
    await expect(page.getByTestId('financeiro-saidas')).toContainText('30,00')
    await capturar(page, 'despesas')
    // "maior despesa" leva às Movimentações do mês já filtradas pela descrição, com Voltar
    await page.getByTestId('insight-despesas-maior').click()
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
    await expect(page.locator('.movimentacoes__busca')).toHaveValue(/Compra sintetica C/)
    await expect(page.getByTestId('insight-voltar')).toContainText('Despesas · Maio de 2026')
    await page.getByTestId('insight-voltar-botao').click()
    await expect(page.getByTestId('insights-despesas')).toBeVisible()
    // "categoria em alta" abre "O que mudou" (recolhido) e marca o alvo
    await page.getByTestId('insight-despesas-alta').click()
    await expect(page.getByTestId('financeiro-mudou-recolhivel')).toHaveJSProperty('open', true)
    await expect(page.getByTestId('financeiro-comparativo-categoria-Transporte')).toContainText('gastou mais')
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    // ----- Patrimônio: faixa da Visão geral com a composição da fonte Ativos -----
    await page.getByTestId('nav-patrimonio').click()
    await expect(page.getByTestId('patrimonio-visao-geral')).toBeVisible({ timeout: 20_000 })
    const faixaPat = page.getByTestId('insights-patrimonio')
    await expect(faixaPat).toBeVisible({ timeout: 20_000 })
    await expect(faixaPat).toContainText('Todos os titulares · Maio de 2026')
    await expect(page.getByTestId('insight-patrimonio-maior-ativo')).toContainText('Participação na fonte Ativos.') // Texto curto do cartão
    await capturar(page, 'patrimonio')
    // clique em "Sem classe identificada" abre a gaveta de classificação no mesmo mês, com Voltar (cursor sobre o letreiro: pausa)
    const semClasse = page.getByTestId('insight-patrimonio-sem-classe')
    if (await semClasse.count()) {
      await faixaPat.hover()
      await semClasse.click()
      await expect(page.getByTestId('insight-voltar')).toContainText('Patrimônio · Maio de 2026')
    }

    expect(erros.filter((e) => !/Autofill|DevTools/i.test(e))).toEqual([])
  } finally {
    await app.close()
  }
})
