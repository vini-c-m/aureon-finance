import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { CARTAO_B, construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 *  (fechamento) — reapresentação de fatura Santander JÁ incorporada por revisão humana, no Electron real (banco, perfil e LOCALAPPDATA
 * descartáveis; faturas 100% sintéticas): a mesma fatura reapresentada com bytes diferentes e extração corrigida (agora concilia sozinha, com o cartão
 * por coluna) NÃO duplica; a mesma fatura impressa com lançamentos diferentes e os mesmos lançamentos com outro cabeçalho ficam RETIDAS (nenhum fato
 * novo, aviso próprio); uma fatura diferente com lançamentos parecidos segue o fluxo normal; nada incorporado muda; tudo sobrevive ao reinício.
 * Requer `npm run build`.
 */
let pasta: string
let dbPath: string
test.beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-reapresentacao-'))
  dbPath = path.join(pasta, 'reapresentacao.db')
})
test.afterEach(() => {
  try {
    rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (erro) {
    console.warn(`[teste] não foi possível limpar ${pasta}: ${(erro as Error).message}`)
  }
})

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string | undefined> = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'referencias-inexistentes.json') }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

function consultar<T>(sql: string): T {
  const db = new Database(dbPath, { readonly: true })
  try {
    return db.prepare(sql).pluck().get() as T
  } finally {
    db.close()
  }
}
const contagem = (tabela: string): number => consultar<number>(`select count(*) from ${tabela}`)
/** Retrato dos fatos incorporados: qualquer alteração (valor, cartão, decisão, histórico) muda o texto. */
const retrato = (): string => {
  const db = new Database(dbPath, { readonly: true })
  try {
    return JSON.stringify(['item_proposto', 'entidade_definitiva', 'santander_revisao_decisao', 'santander_revisao_decisao_historico', 'santander_revisao_promocao'].map((t) => db.prepare(`select * from ${t} order by 1`).all()))
  } finally {
    db.close()
  }
}

async function importar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(path.join(pasta, arquivo))
  const item = page.getByTestId('documento-item').filter({ hasText: arquivo }).last()
  await expect(item.getByTestId('documento-estado')).toBeVisible({ timeout: 40_000 })
  await expect(item.getByTestId('documento-estado')).not.toHaveText(/Aguardando|Organizando/, { timeout: 40_000 })
  return item
}

test('Electron real: fatura incorporada por revisão e reapresentada — equivalente não duplica, ambígua fica retida, outra fatura segue normal, tudo durável e sem alterar o incorporado', async () => {
  test.setTimeout(300_000)
  const arquivos: Record<string, Uint8Array> = {
    'original.pdf': construirFaturaSantanderRevisao({ valorLojaDois: '25,00' }),
    'corrigida.pdf': construirFaturaSantanderRevisao({ valorLojaDois: '250,00', bytesDiferentes: true }),
    'mesma-impressao-outros-lancamentos.pdf': construirFaturaSantanderRevisao({ valorLojaUm: '120,00', valorLojaDois: '230,00', bytesDiferentes: true }),
    'mesmos-lancamentos-outro-vencimento.pdf': construirFaturaSantanderRevisao({ valorLojaDois: '250,00', vencimento: '15/05/2026', bytesDiferentes: true }),
    'outra-fatura.pdf': construirFaturaSantanderRevisao({ valorLojaDois: '250,00', outraTerceiraCompra: true, vencimento: '15/06/2026', bytesDiferentes: true })
  }
  for (const [nome, bytes] of Object.entries(arquivos)) writeFileSync(path.join(pasta, nome), bytes)

  let { app, page } = await abrir()
  let incorporado = ''
  try {
    // 1) Fatura retida → revisão humana → incorporação (3 fatos; a LOJA TRES no cartão decidido B).
    await importar(page, 'original.pdf')
    await abrirPendencia(page, 'revisaoSantander')
    await page.locator('[data-testid^="pendencia-revisao-santander-abrir-"]').first().click()
    const revisao = page.getByTestId('rev-san')
    const dois = revisao.locator('[data-testid^="rev-san-linha-"]').filter({ hasText: 'LOJA DOIS' }).first()
    await dois.getByLabel('Valor').fill('250,00')
    await dois.getByRole('button', { name: 'Confirmar linha' }).click()
    // O cartão nunca bloqueia e a revisão se encerra sozinha (76ec6df): decidida a última linha pendente (LOJA TRES), a fatura é incorporada sem passo extra.
    await revisao.locator('[data-testid^="rev-san-linha-"]').filter({ hasText: 'LOJA TRES' }).first().getByRole('button', { name: 'Confirmar linha' }).click()
    await expect(revisao.getByTestId('rev-san-estado-documento')).toContainText('Incorporada aos totais', { timeout: 15_000 })
    expect(contagem('item_proposto')).toBe(3)
    expect(contagem('entidade_definitiva')).toBe(3)
    incorporado = retrato()

    // 2) Mesma fatura, bytes diferentes e extração CORRIGIDA (concilia sozinha, com o cartão por coluna): equivalente — nada duplica nem muda.
    const corrigida = await importar(page, 'corrigida.pdf')
    await expect(corrigida.getByTestId('documento-estado')).not.toContainText('fora dos totais')
    expect(contagem('item_proposto')).toBe(3)
    expect(contagem('entidade_definitiva')).toBe(3)
    expect(retrato()).toBe(incorporado)

    // 3) Mesma fatura impressa com lançamentos DIFERENTES: retida (ambiguidade), com aviso próprio; nenhum fato novo.
    const ambigua = await importar(page, 'mesma-impressao-outros-lancamentos.pdf')
    await expect(ambigua.getByTestId('documento-estado')).toContainText('Documento guardado, mas fora dos totais')
    await expect(ambigua.getByTestId('documento-orientacao')).toContainText('parece ser uma nova apresentação de outra que você já revisou')
    expect(contagem('item_proposto')).toBe(3)
    expect(retrato()).toBe(incorporado)

    // 4) Mesmos lançamentos com OUTRO vencimento e a decisão humana CONCORDANDO com a prova (cartão B): é a equivalência ordinária do conteúdo financeiro — nada duplica nem muda.
    // (A retenção "sem prova documental" só vale quando a decisão humana diverge da prova; esse caso está em tests/integration/revisao-santander-reapresentacao.test.ts.)
    const semProva = await importar(page, 'mesmos-lancamentos-outro-vencimento.pdf')
    await expect(semProva.getByTestId('documento-estado')).toContainText('Nenhum dado foi duplicado')
    expect(contagem('item_proposto')).toBe(3)
    expect(retrato()).toBe(incorporado)

    // 5) OUTRA fatura (outro vencimento, resumo e uma compra diferente) com lançamentos parecidos: fluxo normal, cria os seus próprios fatos.
    const outra = await importar(page, 'outra-fatura.pdf')
    await expect(outra.getByTestId('documento-estado')).toContainText('Documento organizado')
    expect(contagem('item_proposto')).toBe(6)
    expect(contagem('entidade_definitiva')).toBe(6)
    expect(consultar<string>("select json_extract(payload_json,'$.cartaoObservado') from item_proposto where payload_json like '%LOJA TRES%'")).toBe(CARTAO_B)
  } finally {
    await app.close()
  }

  // 6) Reinício: os fatos da fatura revisada seguem iguais; a retenção continua avisada; reimportar não muda nada.
  ;({ app, page } = await abrir())
  try {
    await page.getByTestId('nav-adicionar-documentos').click()
    const historico = page.getByTestId('documentos-organizados')
    await expect(historico).toBeVisible({ timeout: 20_000 })
    const retidas = historico.locator('[data-testid$="-fora-dos-totais"]')
    await expect(retidas).toHaveCount(1) // só a de lançamentos diferentes (ambígua) segue retida
    await expect(historico.locator('li', { hasText: 'mesma-impressao-outros-lancamentos.pdf' }).getByTestId('documento-orientacao')).toContainText('parece ser uma nova apresentação')
    expect(contagem('santander_revisao_promocao')).toBe(1)
    const registros = contagem('registro_extraido')
    const itens = contagem('item_proposto')
    for (const nome of ['corrigida.pdf', 'mesma-impressao-outros-lancamentos.pdf', 'original.pdf']) await importar(page, nome)
    expect(contagem('registro_extraido')).toBe(registros)
    expect(contagem('item_proposto')).toBe(itens)
    expect(contagem('entidade_definitiva')).toBe(6)
  } finally {
    await app.close()
  }
})
