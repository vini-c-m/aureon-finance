import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { resolverCarteirasSemTitular } from './helpers-patrimonio.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures'
import { clicarNav } from './helpers-navegacao.js'

/** Espera a leitura ficar idêntica em `amostras` leituras seguidas (animação de entrada dos insights); passado o limite segue com o que houver e a comparação posterior acusa. */
async function aguardarEstavel(ler: () => Promise<unknown>, amostras = 4, intervaloMs = 250, limiteMs = 20_000): Promise<void> {
  let anterior = ''
  let iguais = 0
  const fim = Date.now() + limiteMs
  while (Date.now() < fim) {
    const atual = JSON.stringify(await ler())
    iguais = atual === anterior ? iguais + 1 : 0
    anterior = atual
    if (iguais >= amostras - 1) return
    await new Promise((r) => setTimeout(r, intervaloMs))
  }
}

for (const extremo of [false, true]) {
test(`F3${extremo ? '.1 — valores e nomes extensos' : ' — responsividade principal'}: 900, 1200 e 1440 px`, async () => {
  test.setTimeout(120_000)
  const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-f3-e2e-'))
  const diagnostico = process.env.AUREON_F3_DIAGNOSTICO === 'true'
  const env = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(pasta, 'teste.db'), APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'referencias-inexistentes.json') }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env })
  try {
    const page = await app.firstWindow()
    const conta = await construirBancoASintetico([
      ['02/03/2026', 'Compra sintética', 'Loja Teste', '1', '-50,00', 'Saída'],
      ['02/04/2026', 'Receita sintética', 'Origem Teste', '2', '1.200,00', 'Entrada'],
      ['03/04/2026', 'Compra sintética', 'Loja Teste', '3', '-75,00', 'Saída']
    ])
    let documentoId = ''
    const nomeExtenso = 'Fundo Sintético Multimercado de Investimento Internacional com Estratégia Diversificada de Longo Prazo e Identificação Integral para Consulta Acessível Série Especial'
    const ativos = extremo ? new TextEncoder().encode(new TextDecoder().decode(construirAtivosSintetico()).replace('Fundo Teste Multimercado', nomeExtenso).replace('15.429,84', '12.329.243,90').replace('32.029,84', '12.345.843,90')) : construirAtivosSintetico()
    const totalEsperado = extremo ? '12.345.678,90' : '31.864,84'
    for (const [nome, bytes] of [['conta-sintetica.xlsx', conta], ['ativos-sinteticos.xls', ativos]] as const) {
      const r = await page.evaluate(async ({ nome, bytes }) => window.aureon.documentos.processarArquivo({ nomeArquivo: nome, bytes: new Uint8Array(bytes) }), { nome, bytes: [...bytes] })
      expect(r.reconhecido).toBe(true)
      if (r.reconhecido && r.modelo === 'multi-capacidade') documentoId = r.documentoFisicoId!
    }
    const dados = () => page.evaluate(async () => ({
      posicoes: await window.aureon.patrimonio.listarPosicoes(),
      movimentacoes: await window.aureon.movimentacoes.listar()
    }))
    const financeiroAntes = await dados()
    await page.getByTestId('nav-adicionar-documentos').click()
    const medicoes: unknown[] = []
    const textos: Record<string, string> = {}
    for (const estado of ['pendente', 'declarado']) {
      if (estado === 'declarado') {
        expect(await page.evaluate((documentoFisicoId) => window.aureon.patrimonio.declararCompetencia({ documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } }), documentoId)).toMatchObject({ sucesso: true })
        await resolverCarteirasSemTitular(page) // Com o mês informado, a carteira sem titular é a decisão seguinte
      }
      for (const largura of [1440, 1200, 900]) {
        await app.evaluate(({ BrowserWindow }, largura) => BrowserWindow.getAllWindows()[0]!.setContentSize(largura, 900), largura)
        // Patrimônio tem abas: a Visão geral (total, fontes, bens declarados) e a Carteira (recorte e classificação das posições) são medidas separadamente.
        for (const [tela, aba] of [['home', ''], ['patrimonio', 'patrimonio'], ['patrimonio', 'patrimonio-carteira']] as const) {
          await clicarNav(page, `nav-${tela}`)
          if (aba) await page.getByTestId(`aba-${aba}`).click()
          await expect(page.locator(tela === 'home' ? '.home3' : '.patrimonio')).toBeVisible()
          await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(estado === 'pendente' ? 1 : 0)
          if (aba === 'patrimonio-carteira') await expect(page.getByTestId('patrimonio-valor-recorte')).toContainText(totalEsperado)
          if (aba === 'patrimonio') {
            if (estado === 'declarado') await expect(page.getByTestId('resumo-carteira-patrimonio-total-valor')).toContainText(totalEsperado)
            for (const secao of ['fontes', 'bens']) { // seções recolhíveis (details): abertas como a pessoa faria, pelo título
              const detalhes = page.getByTestId(`pat-secao-${secao}`)
              if (await detalhes.count() && !(await detalhes.evaluate((e) => (e as HTMLDetailsElement).open))) await page.getByTestId(`pat-secao-${secao}-titulo`).click()
            }
            await page.getByTestId('bens-manuais-novo').focus()
            await page.keyboard.press('Enter')
            await expect(page.getByTestId('bem-manual-form')).toBeVisible()
            await page.getByTestId('bem-manual-campo-descricao').fill('Bem sintético de teste')
          }
          await page.evaluate(() => document.fonts.ready)
          const raiz = page.locator(tela === 'home' ? '.home3' : '.patrimonio')
          await aguardarEstavel(() => raiz.textContent()) // a Home revela os insights em sequência: o texto só vale depois de assentar
          const texto = (await raiz.textContent())!.replace(/\s+/g, ' ').trim()
          const chave = `${estado}-${tela}${aba === 'patrimonio-carteira' ? '-carteira' : ''}`
          if (textos[chave]) expect(texto).toBe(textos[chave])
          else textos[chave] = texto
          if (extremo && estado === 'declarado') {
            if (tela === 'home') await expect(page.getByTestId('home-hero-patrimonio-valor')).toContainText(totalEsperado)
            else if (aba === 'patrimonio') {
              const fonte = page.getByTestId('resumo-carteira-fonte-Ativos')
              const sumario = fonte.locator('summary')
              await sumario.focus()
              await page.keyboard.press('Enter')
              await expect(fonte.locator('details')).toHaveAttribute('open', '')
              const verAtivos = fonte.getByTestId('resumo-carteira-fonte-Ativos-ver-detalhes')
              await page.keyboard.press('Tab')
              await expect(verAtivos).toBeFocused()
              await page.keyboard.press('Space')
              await expect(fonte.getByTestId('resumo-carteira-fonte-Ativos-ativos')).toContainText(nomeExtenso)
            }
          }
          if (aba === 'patrimonio-carteira') {
            await page.locator('[data-testid^="classificacao-patrimonial-editar-"]').first().click()
            await expect(page.locator('.classificacao-patrimonial-form')).toBeVisible()
          }
          const medicao = await page.evaluate(() => {
            const scroller = document.querySelector('.app-content__corpo')!
            const limite = scroller.getBoundingClientRect()
            const fora: unknown[] = []
            const cortados: unknown[] = []
            const sobreposicoes: unknown[] = []
            for (const e of document.querySelectorAll<HTMLElement>('body *')) {
              if (!(e instanceof HTMLElement) || !e.getClientRects().length) continue
              const r = e.getBoundingClientRect()
              const css = getComputedStyle(e)
              const item = { tag: e.tagName, classe: e.className, id: e.dataset.testid, x: Math.round(r.x), direita: Math.round(r.right), largura: Math.round(r.width), scroll: e.scrollWidth, client: e.clientWidth }
              if (r.right > innerWidth + 1 || r.left < -1 || (scroller.contains(e) && (r.right > limite.right + 1 || r.left < limite.left - 1))) fora.push(item)
              const somenteLeitorDeTela = css.position === 'absolute' && e.clientWidth <= 1 // texto acessível propositalmente recortado (1px/clip), não é corte visual
              if (!somenteLeitorDeTela && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1 && ['hidden', 'clip', 'auto', 'scroll'].includes(css.overflowX)) cortados.push(item)
            }
            const valor = document.querySelector('.home3-pat__valor')
            const grafico = document.querySelector('.home3-pat__graf')
            if (valor && grafico) {
              const range = document.createRange()
              range.selectNodeContents(valor)
              const texto = range.getBoundingClientRect()
              const lado = valor.parentElement!.getBoundingClientRect()
              const graf = grafico.getBoundingClientRect()
              if (texto.right > lado.right + 1 || (texto.right > graf.left + 1 && texto.left < graf.right && texto.bottom > graf.top && texto.top < graf.bottom)) sobreposicoes.push({ direitaTexto: texto.right, direitaColuna: lado.right, inicioGrafico: graf.left })
            }
            for (const nome of document.querySelectorAll<HTMLElement>('.pat-fontes__det .resumo-carteira__composicao-nome')) {
              if (!nome.getClientRects().length) continue
              const limite = nome.getBoundingClientRect()
              const range = document.createRange()
              range.selectNodeContents(nome)
              const percentual = nome.nextElementSibling!.getBoundingClientRect()
              for (const linha of range.getClientRects()) {
                if (linha.right > limite.right + 1 || linha.bottom > limite.bottom + 1 || linha.right > percentual.left + 1) sobreposicoes.push({ nome: nome.textContent, direitaTexto: linha.right, direitaNome: limite.right, inicioPercentual: percentual.left })
              }
            }
            return { viewport: innerWidth, documento: document.documentElement.scrollWidth, larguraConteudo: scroller.clientWidth, larguraRolavel: scroller.scrollWidth, fora, cortados, sobreposicoes }
          })
          medicoes.push({ tela, estado, largura, ...medicao })
          await page.locator('.app-content__corpo').evaluate((e) => { e.scrollTop = 0; e.scrollLeft = 0 })
          await page.screenshot({ path: path.join(pasta, `${chave}-${largura}.png`) })
          if (aba === 'patrimonio-carteira') await page.locator('[data-testid^="classificacao-patrimonial-cancelar-"]').click()
          if (aba === 'patrimonio') {
            await page.getByTestId('bem-manual-salvar').scrollIntoViewIfNeeded()
            await page.screenshot({ path: path.join(pasta, `${chave}-${largura}-form.png`) })
            await page.getByTestId('bem-manual-descartar').click()
            if (extremo && estado === 'declarado') {
              await page.getByTestId('resumo-carteira-fonte-Ativos-ativos').scrollIntoViewIfNeeded()
              await page.screenshot({ path: path.join(pasta, `${chave}-${largura}-ativos.png`) })
            }
          }
          if (tela === 'home') {
            await page.locator('.home3').evaluate((e) => e.lastElementChild?.scrollIntoView({ block: 'end' }))
            await page.screenshot({ path: path.join(pasta, `${chave}-${largura}-composicao.png`) })
          }
          if (!diagnostico) {
            expect(medicao.fora, `${chave} ${largura}: fora da janela`).toEqual([])
            expect(medicao.cortados, `${chave} ${largura}: corte interno`).toEqual([])
            expect(medicao.larguraRolavel).toBeLessThanOrEqual(medicao.larguraConteudo + 1)
            expect(medicao.documento).toBeLessThanOrEqual(medicao.viewport)
            expect(medicao.sobreposicoes, `${chave} ${largura}: sobreposição interna`).toEqual([])
          }
        }
      }
    }
    const financeiroDepois = await dados()
    // A declaração muda apenas a competência efetiva; os valores observados não mudam com o layout.
    const valores = (d: typeof financeiroAntes) => ({ posicoes: d.posicoes.map((p) => ({ id: p.id, quantidade: p.quantidade, saldoBruto: p.saldoBruto, valorAplicado: p.valorAplicado, ganho: p.ganho })), movimentacoes: d.movimentacoes.map((m) => ({ id: m.id, valor: m.valor })) })
    expect(valores(financeiroDepois)).toEqual(valores(financeiroAntes))
    const evidencia = { baseline: '90fe84ff7baf51c3a98916dc243a59d9b43cee5f', medicoes, textos, valores: valores(financeiroDepois) }
    const registroAntes = extremo ? process.env.AUREON_F3_1_ANTES : process.env.AUREON_F3_ANTES
    if (registroAntes) {
      const antes = JSON.parse(readFileSync(registroAntes, 'utf8')) as typeof evidencia
      expect(evidencia.valores).toEqual(antes.valores)
      expect(evidencia.textos).toEqual(antes.textos)
    }
    writeFileSync(path.join(pasta, 'evidencia.json'), JSON.stringify(evidencia, null, 2))
    console.log(`Evidência F3: ${pasta}`)
  } finally { await app.close() }
})
}
