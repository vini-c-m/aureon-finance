import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { decidirLinhaOcr, listarLinhasRevisaoOcr, persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { resolverRegimeDeLeitura } from '../../app/application/regime-de-leitura.js'
import type { ClassificacaoOcr, LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'
import { faturaItauPdf, type CompraItau } from '../integration/helpers-escopo-fatura.js'
import { irParaFinanceiro } from './helpers-navegacao.js'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * E2E Electron REAL da correspondência OCR ↔ fatura digital Itaú (correção P0 de dupla contabilização). Banco, perfil e
 * % DESCARTÁVEIS e SINTÉTICOS (nenhum dado real). Regime PADRÃO (gates ligados, como na produção). Prova, no app
 * executável: apresentação do card, decisão humana, persistência após reinício e EFEITO FINANCEIRO (saídas e quantidade do mês do
 * vencimento, lidos pelo mesmo caminho do produto) — o mesmo R$ 11.140,31 nunca soma duas vezes. Requer `npm run build`.
 */
const CRED = process.env['LOCALAPPDATA'] ? path.join(process.env['LOCALAPPDATA'], 'AureonFinancePortfolioDev', 'secrets', 'itau-fatura.dpapi') : ''
const disponivel = existsSync(CRED)
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

const COMPRAS: CompraItau[] = [
  { data: '05/02', estabelecimento: 'LOJA ALFA', valor: '5.000,00' },
  { data: '06/02', estabelecimento: 'MERCADO BETA', valor: '3.000,00' },
  { data: '07/02', estabelecimento: 'FARMACIA GAMA', valor: '2.140,31' },
  { data: '08/02', estabelecimento: 'POSTO DELTA', valor: '1.000,00' }
]
interface Linha {
  data: string
  descricao: string
  valorReais: number
}
const IGUAIS: Linha[] = [
  { data: '05/02', descricao: 'LOJA ALFA', valorReais: 5000 },
  { data: '06/02', descricao: 'MERCADO BETA', valorReais: 3000 },
  { data: '07/02', descricao: 'FARMACIA GAMA', valorReais: 2140.31 },
  { data: '08/02', descricao: 'POSTO DELTA', valorReais: 1000 }
]
/** Mesma fatura, mas a 4ª linha NÃO existe no PDF (compra legítima ou erro de leitura — o Aureon não decide sozinho). */
const PARCIAL: Linha[] = [...IGUAIS.slice(0, 3), { data: '09/02', descricao: 'LOJA OMEGA', valorReais: 999 }]
const OCR_ID = 'd'.repeat(64)

let tempDir: string
let dbPath: string
let seq = 0
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-correspondencia-ocr-'))
  dbPath = path.join(tempDir, 'e2e-correspondencia.db')
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

async function abrir(): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath } })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function importarPdf(window: Page, caminho: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  const item = window.getByTestId('documento-item').filter({ hasText: path.basename(caminho) })
  await expect(item.getByTestId('documento-estado')).toContainText('Fatura de cartão Itaú', { timeout: 30_000 })
}

function linhaOcr(ordem: number, l: Linha): LinhaOcrItau {
  const bbox = { x: 100, y: 200 + ordem * 70, largura: 700, altura: 65 }
  const valorTexto = l.valorReais.toFixed(2).replace('.', ',')
  const ev = (campo: 'data' | 'descricao' | 'valor', texto: string) => ({ campo, bbox, textoEscolhido: texto, origem: 'ocr' as const, motivoRetencao: null, leituras: [{ texto, confianca: 85, variante: 'cinza-contraste' as const }] })
  return {
    chave: `1:e:${ordem}`,
    documentoFisicoId: OCR_ID,
    pagina: 1,
    bbox,
    secao: 'lancamentos-atuais',
    classificacao: 'B' as ClassificacaoOcr, // Classe A entra sozinha; este cenário trata de decisões da pessoa
    motivoRetencao: null,
    sugestao: { data: l.data, descricao: l.descricao, parcela: null, valorReais: l.valorReais, sinal: 'positivo' as const },
    evidencias: [ev('data', l.data), ev('descricao', l.descricao), ev('valor', valorTexto)],
    recortePng: new Uint8Array([137, 80, 78, 71])
  }
}

/** Grava, com o app FECHADO, uma leitura assistida (OCR) sintética com todas as linhas confirmadas — o caminho oficial do repositório. */
async function semearOcr(linhas: Linha[], totalCentavos: number) {
  const aberto = openDatabase(dbPath)
  try {
    const ocr: ResultadoOcrItau = {
      documentoFisicoId: OCR_ID,
      paginas: 1,
      paginasVazias: [],
      linhasDocumentais: linhas.length,
      lancamentosAtuais: linhas.length,
      classificacoes: { A: 0, B: linhas.length, C: 0 },
      vencimento: '2026-03-10',
      totalImpressoCentavos: totalCentavos,
      linhas: linhas.map((l, i) => linhaOcr(i, l))
    }
    await persistirResultadoOcr(aberto.db, ocr)
    const { linhas: revisao } = await listarLinhasRevisaoOcr(aberto.db, OCR_ID)
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i]!
      await decidirLinhaOcr(aberto.db, {
        linhaId: revisao[i]!.id,
        tipo: 'confirmada',
        campos: { data: l.data, descricao: l.descricao, parcela: null, valorReais: l.valorReais, sinal: 'positivo' },
        versaoEsperada: 0,
        chaveSolicitacao: `chave-e2e-corr-${String(++seq).padStart(6, '0')}`
      })
    }
  } finally {
    await closeDatabase(aberto)
  }
}

/** Efeito financeiro do mês do vencimento, lido pelo MESMO caminho do produto (regime padrão), com o app fechado. */
async function totaisDeMarco(): Promise<{ saidas: string; quantidade: number }> {
  const aberto = openDatabase(dbPath)
  try {
    const regime = await resolverRegimeDeLeitura(aberto.db, { modoTeste: false, env: {} })
    const f = await obterFinanceiroMensal(aberto.db, { ano: 2026, mes: 3 }, regime)
    return { saidas: f.fluxo.saidasValor, quantidade: f.fluxo.saidasQuantidade }
  } finally {
    await closeDatabase(aberto)
  }
}
function contar(tabela: string): number {
  const db = new Database(dbPath, { readonly: true })
  try {
    return (db.prepare(`SELECT COUNT(*) c FROM ${tabela}`).get() as { c: number }).c
  } finally {
    db.close()
  }
}

async function abrirPendencias(window: Page) {
  await window.getByTestId('nav-home').click()
  await abrirPendencia(window, 'itau')
  await expect(window.getByTestId('faturas-itau-correspondencias-ocr')).toBeVisible({ timeout: 20_000 })
}
const card = (window: Page) => window.locator('li[data-testid^="correspondencia-c"]')
async function saidasNoFinanceiro(window: Page) {
  await irParaFinanceiro(window)
  await expect(window.getByTestId('financeiro-resumo')).toBeVisible({ timeout: 20_000 })
  return window.getByTestId('financeiro-saidas')
}
async function escolher(window: Page, escolha: 'contar-par' | 'contar-ocr' | 'contar-ambos', estadoFinal = 'decidida') {
  await window.locator(`[data-testid^="correspondencia-opcao-"][data-testid$="-${escolha}"]`).check()
  await window.locator('[data-testid^="correspondencia-confirmar-c"]').click()
  await expect(card(window)).toHaveAttribute('data-estado', estadoFinal, { timeout: 15_000 })
}

const TOTAL_PDF = { saidas: '11140.31', quantidade: 4 }

test('Electron real: PDF primeiro, leitura assistida da MESMA fatura depois — equivalência provada, OCR fora dos totais, nada apagado, persiste ao reiniciar', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(300_000)
  const pdf = path.join(tempDir, 'fatura-digital.pdf')
  writeFileSync(pdf, faturaItauPdf({ compras: COMPRAS }))

  const s1 = await abrir()
  try {
    await importarPdf(s1.window, pdf)
  } finally {
    await s1.app.close()
  }
  expect(await totaisDeMarco()).toEqual(TOTAL_PDF)
  await semearOcr(IGUAIS, 1_114_031)
  expect(await totaisDeMarco()).toEqual(TOTAL_PDF)
  expect(contar('entidade_definitiva')).toBe(8) // fatos do PDF e do OCR preservados

  for (let sessao = 1; sessao <= 2; sessao++) {
    // sessão 2 = reinício: a equivalência (recalculada do conteúdo) persiste
    const s = await abrir()
    try {
      await abrirPendencias(s.window)
      await expect(card(s.window)).toHaveCount(1)
      await expect(card(s.window)).toHaveAttribute('data-estado', 'equivalente-automatica')
      await expect(card(s.window)).toContainText('é a mesma fatura. A leitura assistida não é somada de novo.')
      await expect(card(s.window)).toContainText('fora dos totais')
      await expect(card(s.window)).toContainText('4 de 4 lançamentos confirmados coincidem')
      await expect(s.window.getByTestId('faturas-itau-cabecalho')).not.toContainText('precisa de você')
      await expect(await saidasNoFinanceiro(s.window)).toContainText('11.140,31')
    } finally {
      await s.app.close()
    }
    expect(await totaisDeMarco()).toEqual(TOTAL_PDF) // NÃO dobra
    expect(contar('entidade_definitiva')).toBe(8)
    expect(contar('fatura_ocr_correspondencia_decisao')).toBe(0) // equivalência automática não grava decisão humana
  }
})

test('Electron real: leitura assistida primeiro, PDF depois (ordem invertida) — mesmo efeito: R$ 11.140,31 uma única vez', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(300_000)
  const pdf = path.join(tempDir, 'fatura-digital.pdf')
  writeFileSync(pdf, faturaItauPdf({ compras: COMPRAS }))

  await semearOcr(IGUAIS, 1_114_031)
  expect(await totaisDeMarco()).toEqual(TOTAL_PDF) // o OCR sozinho conta (única fonte)

  const s = await abrir()
  try {
    await importarPdf(s.window, pdf)
    await abrirPendencias(s.window)
    await expect(card(s.window)).toHaveAttribute('data-estado', 'equivalente-automatica')
    await expect(await saidasNoFinanceiro(s.window)).toContainText('11.140,31')
  } finally {
    await s.app.close()
  }
  expect(await totaisDeMarco()).toEqual(TOTAL_PDF)
  expect(contar('entidade_definitiva')).toBe(8)
})

test('Electron real: correspondência AMBÍGUA nunca é aprovada sozinha — pendente com as duas somadas; cada decisão humana conta UMA fonte; persiste; revogar volta ao estado anterior', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(420_000)
  const pdf = path.join(tempDir, 'fatura-digital.pdf')
  writeFileSync(pdf, faturaItauPdf({ compras: COMPRAS }))
  const SOMA_PDF = { saidas: '11140.31', quantidade: 4 }
  const SOMA_OCR = { saidas: '11154.72', quantidade: 4 }
  const SOMA_AMBOS = { saidas: '22310.44', quantidade: 8 }

  const s1 = await abrir()
  try {
    await importarPdf(s1.window, pdf)
  } finally {
    await s1.app.close()
  }
  await semearOcr(PARCIAL, 1_115_472)
  // Sem prova completa: nada é aprovado automaticamente — as duas leituras continuam somadas.
  expect(await totaisDeMarco()).toEqual(SOMA_AMBOS)

  let s = await abrir()
  try {
    await abrirPendencias(s.window)
    await expect(card(s.window)).toHaveCount(1)
    await expect(card(s.window)).toHaveAttribute('data-estado', 'pendente')
    await expect(card(s.window)).toContainText('Enquanto você não decidir, as duas continuam somadas nos totais.')
    await expect(card(s.window)).toContainText('3 de 4 lançamentos confirmados coincidem')
    await expect(s.window.getByTestId('faturas-itau-cabecalho')).toContainText('precisa de você')
    await expect(await saidasNoFinanceiro(s.window)).toContainText('22.310,44')

    // Decisão humana 1: só o PDF conta.
    await abrirPendencias(s.window)
    await escolher(s.window, 'contar-par')
    await expect(card(s.window)).toContainText('Sua escolha está registrada.')
    await expect(await saidasNoFinanceiro(s.window)).toContainText('11.140,31')
  } finally {
    await s.app.close()
  }
  expect(await totaisDeMarco()).toEqual(SOMA_PDF) // não soma as duas
  expect(contar('entidade_definitiva')).toBe(8) // nada apagado

  // Reinício: a decisão persiste; troca para só a leitura assistida — continua UMA fonte.
  s = await abrir()
  try {
    await abrirPendencias(s.window)
    await expect(card(s.window)).toHaveAttribute('data-estado', 'decidida')
    await expect(await saidasNoFinanceiro(s.window)).toContainText('11.140,31')
    await abrirPendencias(s.window)
    await escolher(s.window, 'contar-ocr')
  } finally {
    await s.app.close()
  }
  expect(await totaisDeMarco()).toEqual(SOMA_OCR)
  expect(contar('entidade_definitiva')).toBe(8)

  // Revogar: volta ao estado anterior (pendente, as duas somadas); nada apagado. Depois, "são faturas diferentes" é decisão explícita.
  s = await abrir()
  try {
    await abrirPendencias(s.window)
    await s.window.locator('[data-testid^="correspondencia-revogar-"]').click()
    await s.window.locator('[data-testid^="correspondencia-confirmar-revogacao-"]').click()
    await expect(card(s.window)).toHaveAttribute('data-estado', 'pendente', { timeout: 15_000 })
  } finally {
    await s.app.close()
  }
  expect(await totaisDeMarco()).toEqual(SOMA_AMBOS)

  s = await abrir()
  try {
    await abrirPendencias(s.window)
    await escolher(s.window, 'contar-ambos')
  } finally {
    await s.app.close()
  }
  expect(await totaisDeMarco()).toEqual(SOMA_AMBOS) // soma das duas só por decisão explícita
  expect(contar('entidade_definitiva')).toBe(8)
  expect(contar('fatura_ocr_correspondencia_decisao')).toBeGreaterThanOrEqual(3) // histórico preservado
})
