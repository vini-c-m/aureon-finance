import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { decidirLinhaOcr, listarLinhasRevisaoOcr, listarRevisoesOcrPendentes, persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import type { LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'

/**
 * Revisões OCR pendentes vêm do que está PERSISTIDO: sobrevivem a fechar/reabrir o banco, não duplicam nem reprocessam o
 * documento, e saem da lista só quando não resta nenhuma linha sem decisão (confirmada ou rejeitada). Sintético.
 */
const DOC_A = 'a'.repeat(64)
const DOC_B = 'b'.repeat(64)

function linha(doc: string, ordem: number): LinhaOcrItau {
  const bbox = { x: 100, y: 200 + ordem * 70, largura: 700, altura: 65 }
  const sugestao = { data: `0${ordem + 1}/03`, descricao: `ITEM ${ordem + 1}`, parcela: null, valorReais: 10 + ordem, sinal: 'positivo' as const }
  return {
    chave: `1:e:${ordem}`,
    documentoFisicoId: doc,
    pagina: 1,
    bbox,
    secao: 'lancamentos-atuais',
    classificacao: 'B', // Classe A entra sozinha; aqui a revisão é humana
    motivoRetencao: null,
    sugestao,
    evidencias: [{ campo: 'valor', bbox, textoEscolhido: '10,00', origem: 'ocr', motivoRetencao: null, leituras: [{ texto: '10,00', confianca: 90, variante: 'cinza-contraste' }] }],
    recortePng: new Uint8Array([137, 80, 78, 71])
  }
}
const resultado = (doc: string, n: number): ResultadoOcrItau => ({
  documentoFisicoId: doc,
  paginas: 1,
  paginasVazias: [],
  linhasDocumentais: n,
  lancamentosAtuais: n,
  classificacoes: { A: 0, B: n, C: 0 },
  vencimento: '2026-03-10',
  totalImpressoCentavos: null,
  linhas: Array.from({ length: n }, (_, i) => linha(doc, i))
})

let pasta: string
let dbPath: string
let opened: OpenedDatabase
let seq = 0
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-p103-'))
  dbPath = path.join(pasta, 'teste.db')
  opened = openDatabase(dbPath)
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function decidir(doc: string, ordem: number, tipo: 'confirmada' | 'rejeitada') {
  const { linhas } = await listarLinhasRevisaoOcr(opened.db, doc)
  const l = linhas[ordem]!
  await decidirLinhaOcr(opened.db, {
    linhaId: l.id,
    tipo,
    campos: tipo === 'confirmada' ? { data: `0${ordem + 1}/03`, descricao: `ITEM ${ordem + 1}`, parcela: null, valorReais: 10 + ordem, sinal: 'positivo' } : null,
    versaoEsperada: 0,
    chaveSolicitacao: `chave-p103-${String(++seq).padStart(6, '0')}`
  })
}
const contar = (t: string) => (opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n

describe('ListarRevisoesOcrPendentes', () => {
  it('sem OCR: lista vazia', async () => {
    expect(await listarRevisoesOcrPendentes(opened.db)).toEqual([])
  })

  it('revisão recém-criada (nenhuma decisão) é pendência, com nome do arquivo e contagens', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, 3), 'fatura-a.pdf')
    const [p, ...resto] = await listarRevisoesOcrPendentes(opened.db)
    expect(resto).toEqual([])
    expect(p).toMatchObject({ documentoFisicoId: DOC_A, nomeArquivo: 'fatura-a.pdf', resumo: { pendentes: 3, promovidas: 0, rejeitadas: 0 } })
  })

  it('parcialmente decidida continua pendente; some só quando toda linha tem decisão (confirmada ou rejeitada)', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, 3), 'fatura-a.pdf')
    await decidir(DOC_A, 0, 'confirmada')
    await decidir(DOC_A, 1, 'rejeitada')
    expect((await listarRevisoesOcrPendentes(opened.db))[0]!.resumo).toMatchObject({ pendentes: 1, promovidas: 1, rejeitadas: 1 })
    await decidir(DOC_A, 2, 'confirmada')
    expect(await listarRevisoesOcrPendentes(opened.db)).toEqual([])
  })

  it('documento todo rejeitado não é pendência (não há mais o que decidir) e não cria fato', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, 2))
    await decidir(DOC_A, 0, 'rejeitada')
    await decidir(DOC_A, 1, 'rejeitada')
    expect(await listarRevisoesOcrPendentes(opened.db)).toEqual([])
    expect(contar('entidade_definitiva')).toBe(0)
  })

  it('várias revisões: lista só as pendentes, uma por documento', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, 1), 'a.pdf')
    await persistirResultadoOcr(opened.db, resultado(DOC_B, 2), 'b.pdf')
    await decidir(DOC_A, 0, 'confirmada')
    expect((await listarRevisoesOcrPendentes(opened.db)).map((p) => p.documentoFisicoId)).toEqual([DOC_B])
  })

  it('reinício (fechar e reabrir o banco): a revisão continua pendente, sem duplicar nem reprocessar', async () => {
    await persistirResultadoOcr(opened.db, resultado(DOC_A, 3), 'fatura-a.pdf')
    await decidir(DOC_A, 0, 'confirmada')
    const antes = { docs: contar('ocr_documento'), linhas: contar('ocr_linha'), decisoes: contar('ocr_decisao'), entidades: contar('entidade_definitiva') }
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    const lista = await listarRevisoesOcrPendentes(opened.db)
    expect(lista).toHaveLength(1)
    expect(lista[0]!.resumo).toMatchObject({ pendentes: 2, promovidas: 1 })
    // Listar não escreve nada: nenhuma duplicação, nenhuma nova revisão, nenhum fato novo.
    expect({ docs: contar('ocr_documento'), linhas: contar('ocr_linha'), decisoes: contar('ocr_decisao'), entidades: contar('entidade_definitiva') }).toEqual(antes)
    // A revisão retomada é a mesma (linhas e decisão anterior preservadas).
    const revisao = await listarLinhasRevisaoOcr(opened.db, DOC_A)
    expect(revisao.linhas.map((l) => l.decisao?.tipo ?? null)).toEqual(['confirmada', null, null])
  })
})
