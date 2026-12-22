import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { ARIAL_DISPONIVEL, construirFaturaItauRasterSintetica } from '../unit/ingestion/itau-ocr/pdf-raster-sintetico.js'
import { irParaFinanceiro, parcelaDespesas } from './helpers-navegacao.js'

/**
 * OCR assistido no Electron REAL (worker + tesseract local + modelo português), sobre um PDF RASTER 100% sintético:
 * PDF raster → OCR → revisão assistida (classe C: nada vira fato sozinho) → decisão humana → promoção atômica → persistência →
 * reapresentação idempotente. Nenhum dado real; banco, perfil e LOCALAPPDATA descartáveis. Requer `npm run build`.
 */
test.skip(!ARIAL_DISPONIVEL, 'fonte Arial do sistema indisponível — a fixture raster sintética não pode ser gerada (skip explícito)')

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-ocr-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const dbPath = () => path.join(tempDir, 'ocr.db')

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

function consultar<T>(sql: string): T[] {
  const db = new Database(dbPath(), { readonly: true })
  try {
    return db.prepare(sql).all() as T[]
  } finally {
    db.close()
  }
}
const contar = (tabela: string, onde = '1=1') => (consultar<{ c: number }>(`SELECT COUNT(*) c FROM ${tabela} WHERE ${onde}`)[0]!.c)

async function importar(page: Page, arquivo: string, comAviso = true) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  // PDF escaneado: o Aureon avisa ANTES de qualquer OCR; a leitura só começa depois da confirmação explícita.
  // Documento já lido antes (reapresentação) NÃO exige OCR de novo: reabre a mesma revisão, sem aviso.
  if (comAviso) await page.getByTestId('aviso-ocr-continuar').click()
}

test('Electron real: PDF raster → OCR → revisão assistida → decisão humana → promoção → reinício → reapresentação idempotente', async () => {
  test.setTimeout(420_000)
  const pdf = path.join(tempDir, 'fatura-raster-sintetica.pdf')
  writeFileSync(pdf, construirFaturaItauRasterSintetica())

  let { app, page } = await abrir()
  try {
    // 1. OCR local sobre o raster: a revisão assistida aparece; NADA vira fato antes da decisão humana.
    await importar(page, pdf)
    await expect(page.getByTestId('ocr-revisao')).toBeVisible({ timeout: 300_000 })
    await expect(page.getByTestId('ocr-revisao')).toContainText('5 lançamentos atuais')
    await expect(page.getByTestId('ocr-revisao')).toContainText('NÃO está completo')
    expect(contar('entidade_definitiva')).toBe(0)
    expect(contar('ocr_linha', "secao = 'lancamentos-atuais'")).toBe(5)
    expect(consultar<{ vencimento: string }>('SELECT vencimento FROM ocr_documento')[0]!.vencimento).toBe('2026-03-10')

    // Retenção documental (Fase 1): o PDF, ainda PENDENTE de revisão, já está retido — cifrado (nunca o PDF em claro), por hash, com a
    // chave selada ao lado do banco. Perfil, banco e LOCALAPPDATA deste teste são descartáveis (tempDir), sem dado ou credencial real.
    await expect.poll(() => contar('documento_retido'), { timeout: 15_000 }).toBe(1)
    const pastaRetencao = path.join(tempDir, 'retencao')
    const arquivosRetidos = readdirSync(pastaRetencao).filter((n) => n.endsWith('.enc'))
    expect(arquivosRetidos).toEqual([`${consultar<{ id: string }>('SELECT documento_fisico_id id FROM ocr_documento')[0]!.id}.enc`])
    expect(readFileSync(path.join(pastaRetencao, arquivosRetidos[0]!)).subarray(0, 4).toString('ascii')).toBe('AURR')
    expect(existsSync(path.join(tempDir, 'retencao.chave'))).toBe(true)

    // 1b.: o recorte CARREGA (CSP `img-src 'self' data:`) e é o PNG da linha certa (compara com o banco).
    const pastaEvidencia = process.env['AUREON_EVIDENCIA_DIR']
    const recortes = page.locator('img.ocr-linha__recorte')
    await expect(recortes).toHaveCount(5)
    await expect.poll(() => recortes.evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))).toBe(true)
    const doBanco = consultar<{ ordem: number; hex: string }>("SELECT ordem, lower(hex(recorte_png)) hex FROM ocr_linha WHERE secao = 'lancamentos-atuais' ORDER BY ordem")
    const srcs = await recortes.evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).src))
    expect(srcs.map((src) => Buffer.from(src.split(',')[1]!, 'base64').toString('hex'))).toEqual(doBanco.map((l) => l.hex))
    if (pastaEvidencia) await page.screenshot({ path: path.join(pastaEvidencia, '1-ocr-visivel-com-recorte.png') })

    // 1c.: com "Ocultar valores", NENHUM valor existe no DOM (texto, value, atributos) e o recorte (que mostra o valor) não é renderizado.
    const valoresVisiveis = await page.locator('[data-testid^="ocr-linha-"] label:has-text("Valor") input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))
    expect(valoresVisiveis.filter((v) => /\d/.test(v)).length).toBeGreaterThan(0)
    await page.getByTestId('botao-ocultar-valores').click()
    await expect(page.locator('img.ocr-linha__recorte')).toHaveCount(0)
    await expect(page.getByTestId('ocr-valor-oculto-' + (await page.locator('[data-testid^="ocr-linha-"]').first().getAttribute('data-testid'))!.replace('ocr-linha-', ''))).toBeVisible()
    const domOculto = await page.evaluate(() => {
      const partes: string[] = [document.body.innerHTML]
      for (const e of document.querySelectorAll('input, textarea, select')) partes.push((e as HTMLInputElement).value, (e as HTMLInputElement).placeholder)
      return partes.join('|')
    })
    for (const v of valoresVisiveis.filter((x) => /\d/.test(x))) {
      expect(domOculto, 'valor monetário vazou no DOM oculto').not.toContain(v)
      expect(domOculto, 'valor (formato com ponto) vazou').not.toContain(v.replace(/\./g, '').replace(',', '.'))
    }
    expect(domOculto).not.toContain('data:image')
    await expect(page.locator('[data-testid^="ocr-linha-"]').first().getByRole('button', { name: 'Confirmar linha' })).toBeDisabled()
    if (pastaEvidencia) await page.screenshot({ path: path.join(pastaEvidencia, '2-ocr-oculto.png') })

    // 1d. Oculto → visível não altera nenhum dado: os mesmos valores e recortes voltam.
    await page.getByTestId('botao-ocultar-valores').click()
    await expect(page.locator('img.ocr-linha__recorte')).toHaveCount(5)
    expect(await page.locator('[data-testid^="ocr-linha-"] label:has-text("Valor") input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(valoresVisiveis)
    await expect.poll(() => recortes.evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))).toBe(true)
    if (pastaEvidencia) await page.screenshot({ path: path.join(pastaEvidencia, '3-ocr-retorno-visivel.png') })

    // QA-OCR-01: a revisão não cria rolagem aninhada e os campos de cada linha cabem na largura da janela (sem rolagem horizontal).
    const layout = await page.evaluate(() => {
      const lista = document.querySelector('.ocr-revisao__linhas') as HTMLElement
      const campos = [...document.querySelectorAll('.ocr-linha__campos')] as HTMLElement[]
      return { overflowY: getComputedStyle(lista).overflowY, rolagemHorizontal: campos.some((c) => c.scrollWidth > c.clientWidth + 1), linhas: campos.length }
    })
    expect(layout).toEqual({ overflowY: 'visible', rolagemHorizontal: false, linhas: 5 })

    // 2. Decisão humana: o usuário corrige/preenche os campos e confirma UMA linha; rejeita outra.
    const linhas = page.locator('[data-testid^="ocr-linha-"]')
    await expect(linhas).toHaveCount(5)
    const primeira = linhas.nth(0)
    await primeira.getByLabel('Data').fill('05/03')
    await primeira.getByLabel('Descrição').fill('LOJA TESTE SINTETICA')
    await primeira.getByLabel('Valor').fill('123,45')
    await primeira.getByLabel('Sinal').selectOption('negativo')
    // Valor negativo em fatura é crédito de natureza não identificada — a revisão avisa antes de confirmar.
    await expect(primeira.getByTestId('ocr-sinal-negativo-aviso')).toContainText('fora de Entradas e Saídas até você identificar a natureza')
    await primeira.getByRole('button', { name: 'Confirmar linha' }).click()
    await expect(page.getByTestId('ocr-revisao')).toContainText('1 promovidas')
    await linhas.nth(1).getByRole('button', { name: 'Rejeitar linha' }).click()
    await expect(page.getByTestId('ocr-revisao')).toContainText('1 rejeitadas')
    await expect(page.getByTestId('ocr-revisao')).toContainText('3 pendentes')

    // 3. Promoção atômica e rastreável: um fato definitivo, ligado à linha de evidência; a rejeição não cria nada; nada vira zero.
    expect(contar('entidade_definitiva')).toBe(1)
    expect(contar('ocr_promocao')).toBe(1)
    expect(consultar<{ valor: number; ano: number; mes: number }>('SELECT valor_principal_centavos valor, periodo_ano ano, periodo_mes mes FROM entidade_definitiva')[0]).toEqual({ valor: -12345, ano: 2026, mes: 3 })
    expect(contar('ocr_decisao', "tipo = 'rejeitada'")).toBe(1)
    expect(contar('ocr_decisao_historico')).toBe(2)

    // 4. Persistência: fechar e reabrir; reapresentar o MESMO arquivo reabre a MESMA revisão (nenhum fato novo, nenhuma decisão perdida).
    await app.close()
    ;({ app, page } = await abrir())
    await importar(page, pdf, false)
    await expect(page.getByTestId('ocr-revisao')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('ocr-revisao')).toContainText('1 promovidas')
    await expect(page.getByTestId('ocr-revisao')).toContainText('1 rejeitadas')
    await expect(page.getByTestId('ocr-revisao')).toContainText('3 pendentes')
    expect(contar('entidade_definitiva')).toBe(1)
    expect(contar('documento_fisico')).toBe(1)
    expect(contar('documento_retido')).toBe(1) // reapresentação: nenhuma retenção duplicada
    expect(readdirSync(path.join(tempDir, 'retencao')).filter((n) => n.endsWith('.enc'))).toHaveLength(1)
    expect(contar('ocr_linha')).toBe(contar('ocr_linha', "secao = 'lancamentos-atuais'") + contar('ocr_linha', "secao <> 'lancamentos-atuais'"))

    // 5. — regime PADRÃO (sem variável de filtro: gates ligados, como na produção): o que o usuário confirmou NÃO desaparece.
    //    Só linhas confirmadas entram (a rejeitada e as pendentes não). A 1ª linha foi confirmada com sinal negativo (crédito de fatura:
    //    semântica própria, fora deste teste); confirma-se mais uma, com sinal positivo (compra: Saídas e Despesas identificadas).
    const terceira = page.locator('[data-testid^="ocr-linha-"]').nth(2)
    await terceira.getByLabel('Data').fill('07/03')
    await terceira.getByLabel('Descrição').fill('MERCADO FICTICIO')
    await terceira.getByLabel('Valor').fill('89,90')
    await terceira.getByLabel('Sinal').selectOption('positivo')
    await terceira.getByRole('button', { name: 'Confirmar linha' }).click()
    await expect(page.getByTestId('ocr-revisao')).toContainText('2 promovidas', { timeout: 15_000 })
    expect(contar('entidade_definitiva')).toBe(2)

    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('financeiro-saidas')).toContainText('89,90')
    expect((await parcelaDespesas(page, { ano: 2026, mes: 3 }, 'compraFaturaItau')).total).toBe('89.90')
    // Nota honesta: confirmadas incluídas. Sem alerta de pendência (não há outra fatura do mesmo vencimento para corresponder).
    await expect(page.getByTestId('financeiro-escopo-faturas-ocr')).toContainText('confirmou pela leitura assistida estão incluídas nos totais')
    await expect(page.getByTestId('financeiro-escopo-faturas')).toHaveCount(0)

    // Semântica na lista: a compra (positiva) é SAÍDA, nunca "Entrada"; o valor negativo é crédito de natureza não identificada
    //    (sem direção, sem zero, fora de Entradas e Saídas), pelo contrato canônico — não pelo sinal cru.
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    const compra = page.locator('.movimentacoes__linha', { hasText: 'MERCADO FICTICIO' })
    await expect(compra).toContainText('Saída não classificada')
    await expect(compra).not.toContainText('Entrada')
    const credito = page.locator('.movimentacoes__linha', { hasText: 'LOJA TESTE SINTETICA' })
    await expect(credito).toContainText('Crédito na fatura')
    await expect(credito).toContainText('Natureza não identificada')
    // A explicação legítima da linha diz que o valor "fica fora de Entradas e Saídas": o que se proíbe é o RÓTULO de direção (palavra inteira "Entrada"/"Saída"), não o plural do texto explicativo.
    await expect(credito).not.toContainText(/Entrada/)
    await expect(credito).not.toContainText(/Saída/)
    await expect(credito).toContainText('fora de Entradas e Saídas') // o aviso legítimo permanece na interface

    // 6. Reinício: o fato continua incluído.
    await app.close()
    ;({ app, page } = await abrir())
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('financeiro-saidas')).toContainText('89,90')
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await expect(page.locator('.movimentacoes__linha', { hasText: 'MERCADO FICTICIO' })).toContainText('Saída não classificada')
    await expect(page.locator('.movimentacoes__linha', { hasText: 'LOJA TESTE SINTETICA' })).toContainText('Crédito na fatura')
  } finally {
    await app.close()
  }
})

test('Electron real: PDF escaneado interrompe ANTES do OCR com aviso; "Escolher outro arquivo" não importa nada; "Continuar mesmo assim" inicia a leitura', async () => {
  test.setTimeout(420_000)
  const pdf = path.join(tempDir, 'fatura-raster-sintetica.pdf')
  writeFileSync(pdf, construirFaturaItauRasterSintetica())

  const { app, page } = await abrir()
  try {
    // 1. O aviso aparece e NADA foi lido por imagem, gravado, retido nem marcado (nenhum OCR começou).
    await page.getByTestId('nav-adicionar-documentos').click()
    let chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(pdf)
    await expect(page.getByTestId('aviso-ocr-antes')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('aviso-ocr-texto')).toContainText('PDF com texto')
    await page.waitForTimeout(3_000) // se algum OCR tivesse começado, a revisão ou o marcador apareceriam
    expect(contar('documento_fisico')).toBe(0)
    expect(contar('ocr_documento')).toBe(0)
    expect(contar('ocr_processamento_pendente')).toBe(0)
    expect(contar('documento_retido')).toBe(0)
    await expect(page.getByTestId('ocr-processando')).toHaveCount(0)

    // 2. "Escolher outro arquivo" cancela sem importar (e abre o seletor de arquivos).
    chooser = page.waitForEvent('filechooser')
    await page.getByTestId('aviso-ocr-outro-arquivo').click()
    await chooser // seletor reaberto; fechar sem escolher nada
    await expect(page.getByTestId('aviso-ocr-antes')).toHaveCount(0)
    expect(contar('documento_fisico')).toBe(0)
    expect(contar('ocr_documento')).toBe(0)

    // 3. Importar de novo e autorizar: só agora o OCR roda e a revisão manual abre.
    chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(pdf)
    await page.getByTestId('aviso-ocr-continuar').click()
    await expect(page.getByTestId('ocr-revisao')).toBeVisible({ timeout: 300_000 })
    expect(contar('ocr_documento')).toBe(1)
    expect(contar('entidade_definitiva')).toBe(0) // nada vira fato antes da revisão humana
  } finally {
    await app.close()
  }
})

test('Electron real: fatura lida por OCR pode ser EXCLUÍDA (com confirmação), some da revisão e pode ser importada de novo do zero', async () => {
  test.setTimeout(420_000)
  const pdf = path.join(tempDir, 'fatura-raster-sintetica.pdf')
  writeFileSync(pdf, construirFaturaItauRasterSintetica())

  const { app, page } = await abrir()
  try {
    await importar(page, pdf)
    await expect(page.getByTestId('ocr-revisao')).toBeVisible({ timeout: 300_000 })
    expect(contar('ocr_documento')).toBe(1)
    expect(contar('ocr_linha', "secao = 'lancamentos-atuais'")).toBe(5)

    // exclusão: prévia + confirmação explícita (o botão só habilita depois de confirmar)
    await page.getByTestId('ocr-excluir-fatura').click()
    await expect(page.getByTestId('excluir-fatura-ocr')).toContainText('5 linhas')
    await expect(page.getByTestId('excluir-executar')).toBeDisabled()
    await page.getByTestId('excluir-confirmar').check()
    await page.getByTestId('excluir-executar').click()
    await expect(page.getByTestId('excluir-fatura-resultado')).toBeVisible()
    await page.getByTestId('excluir-fatura-resultado-fechar').click()
    await expect(page.getByTestId('ocr-excluida')).toBeVisible()
    expect(contar('ocr_documento')).toBe(0)
    expect(contar('ocr_linha')).toBe(0)
    expect(contar('documento_exclusao', "estado = 'ativa'")).toBe(1)
    expect(contar('arq_ocr_linha')).toBe(5) // arquivada, não apagada
    expect(contar('entidade_definitiva', 'excluida_em IS NULL')).toBe(0)

    // importar de novo: aviso, nova leitura do zero (nada herdado)
    await page.getByTestId('limpar-resultados').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(pdf)
    await page.getByTestId('aviso-ocr-continuar').click()
    await expect(page.getByTestId('ocr-revisao')).toBeVisible({ timeout: 300_000 })
    await expect(page.getByTestId('ocr-revisao')).toContainText('5 lançamentos atuais')
    expect(contar('ocr_documento')).toBe(1)
    expect(contar('ocr_decisao')).toBe(0)
  } finally {
    await app.close()
  }
})
