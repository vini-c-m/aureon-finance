import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { decidirLinhaOcr, listarLinhasRevisaoOcr, persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { avaliarVigenciaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { listarDocumentosFaturaSemEscopo } from '../../app/persistence/repositorio-escopo-fatura.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterResumoEscopoFaturas } from '../../app/application/escopo-faturas.js'
import { resolverRegimeDeLeitura } from '../../app/application/regime-de-leitura.js'
import type { ClassificacaoOcr, LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'

/**
 * Compra Itaú confirmada via OCR NÃO pode desaparecer no regime de produção (filtro de vigência Itaú ligado).
 * A confirmação humana da linha é a prova do fato; o documento OCR não tem escopo textual (`fatura_escopo`) e vigora pela regra
 * própria "pelo menos uma linha confirmada e promovida". OCR pendente ou só rejeitado não entra. Reemissão OCR NÃO é deduplicada
 * (não existe identidade segura): confirmar a mesma fatura duas vezes soma duas vezes, e isso é declarado. 100% sintético.
 */
const DOC_A = 'a'.repeat(64)
const DOC_B = 'b'.repeat(64)
const MARCO = { ano: 2026, mes: 3 }

function linha(documentoFisicoId: string, ordem: number, valorReais: number, classificacao: ClassificacaoOcr = 'B'): LinhaOcrItau {
  const bbox = { x: 100, y: 200 + ordem * 70, largura: 700, altura: 65 }
  const sugestao = { data: `0${ordem + 1}/03`, descricao: `ESTABELECIMENTO SINTETICO ${ordem + 1}`, parcela: null, valorReais, sinal: 'positivo' as const }
  const valorTexto = valorReais.toFixed(2).replace('.', ',')
  return {
    chave: `1:e:${ordem}`,
    documentoFisicoId,
    pagina: 1,
    bbox,
    secao: 'lancamentos-atuais',
    classificacao,
    motivoRetencao: classificacao === 'A' ? null : 'ambiguidade-critica',
    sugestao,
    evidencias: [
      { campo: 'data', bbox, textoEscolhido: sugestao.data, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: sugestao.data, confianca: 90, variante: 'cinza-contraste' }] },
      { campo: 'descricao', bbox, textoEscolhido: sugestao.descricao, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: sugestao.descricao, confianca: 80, variante: 'cinza-contraste' }] },
      { campo: 'valor', bbox, textoEscolhido: valorTexto, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: valorTexto, confianca: 90, variante: 'cinza-contraste' }] }
    ],
    recortePng: new Uint8Array([137, 80, 78, 71])
  }
}

function resultado(documentoFisicoId: string, valores: number[], vencimento: string | null = '2026-03-10'): ResultadoOcrItau {
  return {
    documentoFisicoId,
    paginas: 1,
    paginasVazias: [],
    linhasDocumentais: valores.length,
    lancamentosAtuais: valores.length,
    classificacoes: { A: valores.length, B: 0, C: 0 },
    vencimento,
    totalImpressoCentavos: Math.round(valores.reduce((s, v) => s + v, 0) * 100),
    linhas: valores.map((v, i) => linha(documentoFisicoId, i, v))
  }
}

const campos = (ordem: number, valorReais: number) => ({ data: `0${ordem + 1}/03`, descricao: `ESTABELECIMENTO SINTETICO ${ordem + 1}`, parcela: null, valorReais, sinal: 'positivo' as const })
let sequencia = 0
const chave = () => `chave-p106-${String(++sequencia).padStart(6, '0')}`

let pasta: string
let dbPath: string
let opened: OpenedDatabase
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-p106-'))
  dbPath = path.join(pasta, 'teste.db')
  opened = openDatabase(dbPath)
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function confirmar(documentoFisicoId: string, ordem: number, valorReais: number) {
  const { linhas } = await listarLinhasRevisaoOcr(opened.db, documentoFisicoId)
  const l = linhas[ordem]!
  await decidirLinhaOcr(opened.db, { linhaId: l.id, tipo: 'confirmada', campos: campos(ordem, valorReais), versaoEsperada: l.decisao?.versao ?? 0, chaveSolicitacao: chave() })
}
async function rejeitar(documentoFisicoId: string, ordem: number) {
  const { linhas } = await listarLinhasRevisaoOcr(opened.db, documentoFisicoId)
  const l = linhas[ordem]!
  await decidirLinhaOcr(opened.db, { linhaId: l.id, tipo: 'rejeitada', campos: null, versaoEsperada: l.decisao?.versao ?? 0, chaveSolicitacao: chave() })
}

/** Regime de PRODUÇÃO (gates ligados); `desligadoItau` usa o override explícito de teste. */
const regime = (db = opened.db, desligadoItau = false) =>
  resolverRegimeDeLeitura(db, desligadoItau ? { modoTeste: true, env: { AUREON_FILTRO_VIGENCIA_ITAU: '' } } : { modoTeste: false, env: {} })
async function marco(db = opened.db, desligadoItau = false) {
  const f = await obterFinanceiroMensal(db, MARCO, await regime(db, desligadoItau))
  return { saidas: f.fluxo.saidasValor, quantidade: f.fluxo.saidasQuantidade, despesasItau: f.despesasIdentificadas.parcelas.compraFaturaItau }
}

describe('Fatura Itaú lida por OCR: vigência pela confirmação humana', () => {
  it('1. OCR aguardando revisão: não participa — nem como vigente nem como "sem escopo"', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [123.45, 45.6]))
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.has(DOC_A)).toBe(false)
    expect(v.documentosOcrConfirmados).toBe(0)
    expect((await marco()).quantidade).toBe(0)
    const resumo = await obterResumoEscopoFaturas(opened.db, true)
    expect(resumo).toMatchObject({ estado: 'ok', documentosOcrConfirmados: 0, semEscopo: 0 })
  })

  it('2. linha rejeitada (todas as linhas): não entra e não vira fato', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [123.45, 45.6]))
    await rejeitar(DOC_A, 0)
    await rejeitar(DOC_A, 1)
    expect((await avaliarVigenciaItau(opened.db)).documentosVigentes.has(DOC_A)).toBe(false)
    expect((await marco()).quantidade).toBe(0)
    expect(opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get()).toEqual({ n: 0 })
  })

  it('3 e 4. linha confirmada e promovida: entra no Financeiro (filtro Itaú ligado) e em Despesas; competência = vencimento do OCR', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [123.45, 45.6]))
    await confirmar(DOC_A, 0, 123.45)
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.has(DOC_A)).toBe(true)
    expect(v.competenciaPorDocumento.get(DOC_A)).toEqual({ ano: 2026, mes: 3 })
    expect(v.documentosOcrConfirmados).toBe(1)
    expect(v.coberturaGlobalConfirmada).toBe(true)
    expect((await regime()).filtroVigenciaItau).toBe(true)
    const m = await marco()
    expect(m).toMatchObject({ saidas: '123.45', quantidade: 1 })
    expect(m.despesasItau.quantidade).toBe(1)
    expect(m.despesasItau.total).toBe('123.45')
  })

  it('só o confirmado entra: a linha rejeitada e a pendente do mesmo documento seguem de fora', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [123.45, 45.6, 10]))
    await confirmar(DOC_A, 0, 123.45)
    await rejeitar(DOC_A, 1)
    expect(await marco()).toMatchObject({ saidas: '123.45', quantidade: 1 })
  })

  it('5. reabrir a leitura (novo processo de banco): o fato continua incluído', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [123.45]))
    await confirmar(DOC_A, 0, 123.45)
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    expect(await marco()).toMatchObject({ saidas: '123.45', quantidade: 1 })
  })

  it('6. filtro Itaú desligado (override explícito): a compra confirmada também aparece — coerente com o regime ligado', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [123.45]))
    await confirmar(DOC_A, 0, 123.45)
    expect((await regime(opened.db, true)).filtroVigenciaItau).toBe(false)
    expect((await marco(opened.db, true)).saidas).toBe('123.45')
  })

  it('sem vencimento no documento: segue vigente, mas sem mês atribuído (a data nunca é inventada)', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [50], null))
    await confirmar(DOC_A, 0, 50)
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.has(DOC_A)).toBe(true)
    expect(v.competenciaPorDocumento.has(DOC_A)).toBe(false)
    expect((await marco()).quantidade).toBe(0)
  })

  it('9. aviso honesto: documento OCR confirmado não é "sem escopo", é contado à parte e a cobertura continua confirmada', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [123.45]))
    await confirmar(DOC_A, 0, 123.45)
    expect(await listarDocumentosFaturaSemEscopo(opened.db)).toEqual([])
    expect(await obterResumoEscopoFaturas(opened.db, true)).toMatchObject({ estado: 'ok', documentosOcrConfirmados: 1, semEscopo: 0, coberturaGlobalConfirmada: true, requerAtencao: false })
    expect(await obterResumoEscopoFaturas(opened.db, false)).toMatchObject({ documentosOcrConfirmados: 1, semEscopo: 0 })
  })

  it('8. reemissão OCR NÃO é deduplicada: a mesma fatura confirmada duas vezes soma duas vezes — e os dois documentos são declarados', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, [123.45]))
    await persistirResultadoOcr(opened.db, resultado(DOC_B, [123.45]))
    await confirmar(DOC_A, 0, 123.45)
    await confirmar(DOC_B, 0, 123.45)
    expect(await marco()).toMatchObject({ saidas: '246.90', quantidade: 2 })
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosOcrConfirmados).toBe(2)
    expect((await obterResumoEscopoFaturas(opened.db, true))).toMatchObject({ documentosOcrConfirmados: 2 })
  })
})
