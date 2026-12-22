import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { compararFaturaOcr, impressaoDoPar, type ComparacaoFaturaOcr, type LinhaComparavel } from '../domain/correspondencia-fatura-ocr.js'
import { contarDecisoesManuaisPorDocumentoFatura } from './repositorio-escopo-fatura.js'

/**
 * Correspondência OCR ↔ fatura Itaú do mesmo vencimento e decisão humana (seção 12 — correção P0 de
 * dupla contabilização). A fatura lida por OCR não tem escopo textual (sem cartão/identidade), então a equivalência é provada por
 * CONTEÚDO CONFIRMADO: vencimento igual + todas as linhas confirmadas casam com linhas distintas do outro documento + total impresso
 * igual (`compararFaturaOcr`). Nada é inferido por nome de arquivo, hash, ordem de importação ou valor isolado.
 *
 * Só LEITURA aqui (recalculada a cada chamada, nunca cache) mais as escritas explícitas da decisão humana. Nada é apagado: o documento
 * excluído da contagem, as linhas, as classificações manuais e o histórico permanecem.
 */

export type EscolhaCorrespondencia = 'contar-ocr' | 'contar-par' | 'contar-ambos'

export type EstadoCorrespondencia =
  /** Equivalência provada; o OCR sai da contagem (o outro documento já traz todos os seus fatos). */
  | 'equivalente-automatica'
  /** Decisão humana ativa e válida para o conteúdo atual do par. */
  | 'decidida'
  /** Correspondência sem prova: AMBOS continuam contados e a pendência é declarada. */
  | 'pendente'

export interface ParaCorrespondencia {
  documentoOcrId: string
  documentoParId: string
  parOrigem: 'texto' | 'ocr'
  /** Vencimento do par. Quando o OCR não traz vencimento (`vencimentoOcrAusente`), é o da fatura textual correspondente comprovada pelo conteúdo. */
  vencimento: string
  /** O OCR não leu o vencimento: a correspondência foi procurada pelo CONTEÚDO, contra TODAS as faturas textuais vigentes. */
  vencimentoOcrAusente: boolean
  comparacao: ComparacaoFaturaOcr
  impressao: string
  estado: EstadoCorrespondencia
  escolha: EscolhaCorrespondencia | null
  decisaoId: number | null
  /** Havia decisão ativa, mas o conteúdo do par mudou desde então: ela NÃO vale e não é reaplicada. */
  decisaoInvalidadaPorMudanca: boolean
  /** Documentos que ficam FORA da contagem por este par. */
  excluidos: string[]
  correcoesManuaisOcr: number
  correcoesManuaisPar: number
  /** Lançamentos DEFINITIVOS e soma (centavos) de cada lado: o que realmente entra nos totais quando o documento conta. */
  lancamentosOcr: number
  totalOcrCentavos: number
  lancamentosPar: number
  totalParCentavos: number
}

export interface DocumentoOcrParaCorrespondencia {
  documentoFisicoId: string
  vencimento: string | null
}

export interface DocumentoTextualParaCorrespondencia {
  documentoFisicoId: string
  vencimento: string
  totalCentavos: number
}

async function carregarLinhasDefinitivas(db: Kysely<Database>, documentoIds: readonly string[]): Promise<Map<string, LinhaComparavel[]>> {
  const mapa = new Map<string, LinhaComparavel[]>(documentoIds.map((id) => [id, []]))
  for (let i = 0; i < documentoIds.length; i += 400) {
    const lote = documentoIds.slice(i, i + 400)
    const linhas = await db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .where('dp.excluido_em', 'is', null)
      .select(['dp.documento_fisico_id as documentoFisicoId', 'ed.valor_principal_centavos as centavos', 'ed.payload_json as payload'])
      .where('dp.formato', '=', 'itau-fatura')
      .where('ip.tipo', '=', 'lancamento-fatura-itau')
      .where('dp.documento_fisico_id', 'in', lote)
      .orderBy('ed.id')
      .execute()
    for (const l of linhas) {
      const p = JSON.parse(l.payload) as { data: string; descricao: string; parcela: { parcelaAtual: number; totalParcelas: number } | null }
      mapa.get(l.documentoFisicoId)!.push({ data: p.data, centavos: l.centavos, parcela: p.parcela ? `${p.parcela.parcelaAtual}/${p.parcela.totalParcelas}` : null, descricao: p.descricao })
    }
  }
  return mapa
}

interface DecisaoLinha {
  id: number
  documento_ocr_id: string
  documento_par_id: string
  impressao: string
  escolha: string
}

const mesmoPar = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`)

/**
 * Avalia TODOS os pares candidatos. `textuais` são só as faturas textuais JÁ vigentes pelo escopo/escolha de grupo (um documento
 * textual não vigente não é contado e portanto não duplica nada). Determinístico e independente da ordem de importação.
 */
export async function avaliarCorrespondenciasOcr(
  db: Kysely<Database>,
  ocr: readonly DocumentoOcrParaCorrespondencia[],
  textuais: readonly DocumentoTextualParaCorrespondencia[]
): Promise<ParaCorrespondencia[]> {
  const comVencimento = ocr.filter((o): o is DocumentoOcrParaCorrespondencia & { vencimento: string } => o.vencimento !== null)
  const semVencimento = ocr.filter((o) => o.vencimento === null)
  if (comVencimento.length === 0 && (semVencimento.length === 0 || textuais.length === 0)) return []

  const totaisOcr = new Map(
    (await db.selectFrom('ocr_documento').select(['documento_fisico_id', 'total_impresso_centavos']).where('documento_fisico_id', 'in', [...comVencimento, ...semVencimento].map((o) => o.documentoFisicoId)).execute()).map((r) => [r.documento_fisico_id, r.total_impresso_centavos])
  )
  const ids = [...new Set([...comVencimento, ...semVencimento].map((o) => o.documentoFisicoId).concat(textuais.map((t) => t.documentoFisicoId)))]
  const linhas = await carregarLinhasDefinitivas(db, ids)
  const manuais = await contarDecisoesManuaisPorDocumentoFatura(db)
  const decisoes = (await db
    .selectFrom('fatura_ocr_correspondencia_decisao')
    .select(['id', 'documento_ocr_id', 'documento_par_id', 'impressao', 'escolha'])
    .where('estado', '=', 'ativa')
    .execute()) as DecisaoLinha[]

  type Candidato = { ocrId: string; parId: string; parOrigem: 'texto' | 'ocr'; vencimento: string; totalPar: number | null; vencimentoOcrAusente: boolean }
  const candidatos: Candidato[] = []
  const ordenados = [...comVencimento].sort((a, b) => a.documentoFisicoId.localeCompare(b.documentoFisicoId))
  for (const o of ordenados) {
    for (const t of textuais) {
      if (t.vencimento === o.vencimento) candidatos.push({ ocrId: o.documentoFisicoId, parId: t.documentoFisicoId, parOrigem: 'texto', vencimento: o.vencimento, totalPar: t.totalCentavos, vencimentoOcrAusente: false })
    }
  }
  for (let i = 0; i < ordenados.length; i++) {
    for (let j = i + 1; j < ordenados.length; j++) {
      const a = ordenados[i]!
      const b = ordenados[j]!
      if (a.vencimento === b.vencimento) candidatos.push({ ocrId: a.documentoFisicoId, parId: b.documentoFisicoId, parOrigem: 'ocr', vencimento: a.vencimento, totalPar: totaisOcr.get(b.documentoFisicoId) ?? null, vencimentoOcrAusente: false })
    }
  }

  // OCR SEM vencimento: não há data para restringir o par; procura-se pelo CONTEÚDO contra todas as faturas textuais vigentes. Só vira candidato a par quando algo corrobora
  // (relação diferente de `distinta`, avaliada abaixo como qualquer outro par); a equivalência automática ainda exige par ÚNICO (ver `ambiguidadeSemVencimento`).
  for (const o of [...semVencimento].sort((a, b) => a.documentoFisicoId.localeCompare(b.documentoFisicoId))) {
    for (const t of textuais) candidatos.push({ ocrId: o.documentoFisicoId, parId: t.documentoFisicoId, parOrigem: 'texto', vencimento: t.vencimento, totalPar: t.totalCentavos, vencimentoOcrAusente: true })
  }

  const saida: ParaCorrespondencia[] = []
  // Sem vencimento no OCR, mais de uma fatura textual corroborada (equivalente OU ambígua) para o mesmo OCR é confusão possível entre faturas: nenhuma vira automática.
  const corroboradas = new Map<string, number>()
  const ambiguidadeSemVencimento = (ocrId: string) => (corroboradas.get(ocrId) ?? 0) > 1
  for (const c of candidatos) {
    if (!c.vencimentoOcrAusente) continue
    const comp = compararFaturaOcr(linhas.get(c.ocrId) ?? [], totaisOcr.get(c.ocrId) ?? null, linhas.get(c.parId) ?? [], c.totalPar)
    if (comp.relacao !== 'distinta') corroboradas.set(c.ocrId, (corroboradas.get(c.ocrId) ?? 0) + 1)
  }

  for (const c of candidatos) {
    const linhasOcr = linhas.get(c.ocrId) ?? []
    const linhasPar = linhas.get(c.parId) ?? []
    const totalOcr = totaisOcr.get(c.ocrId) ?? null
    let comparacao: ComparacaoFaturaOcr
    if (c.parOrigem === 'texto') {
      comparacao = compararFaturaOcr(linhasOcr, totalOcr, linhasPar, c.totalPar)
    } else {
      // Duas leituras OCR: nenhuma é fonte estruturada. Compara nos dois sentidos e fica com a relação MAIS forte (nunca "distinta" se algo corrobora).
      const ida = compararFaturaOcr(linhasOcr, totalOcr, linhasPar, c.totalPar)
      const volta = compararFaturaOcr(linhasPar, c.totalPar, linhasOcr, totalOcr)
      const candidatas = [ida, volta]
      comparacao = candidatas.find((x) => x.relacao === 'equivalente') ?? candidatas.find((x) => x.relacao === 'ambigua') ?? candidatas[0] ?? compararFaturaOcr(linhasOcr, totalOcr, linhasPar, null)
    }
    if (comparacao.relacao === 'distinta') continue

    const impressao = impressaoDoPar(c.ocrId, c.parId, linhasOcr, linhasPar)
    const ativa = decisoes.find((d) => d.documento_ocr_id === c.ocrId && d.documento_par_id === c.parId)
    const decisaoValida = ativa !== undefined && ativa.impressao === impressao
    let estado: EstadoCorrespondencia
    let escolha: EscolhaCorrespondencia | null = null
    let excluidos: string[]
    if (decisaoValida) {
      estado = 'decidida'
      escolha = ativa.escolha as EscolhaCorrespondencia
      excluidos = escolha === 'contar-ocr' ? [c.parId] : escolha === 'contar-par' ? [c.ocrId] : []
    } else if (comparacao.relacao === 'equivalente' && c.parOrigem === 'texto' && !(c.vencimentoOcrAusente && ambiguidadeSemVencimento(c.ocrId))) {
      estado = 'equivalente-automatica'
      excluidos = [c.ocrId]
    } else {
      estado = 'pendente'
      excluidos = []
    }
    saida.push({
      documentoOcrId: c.ocrId,
      documentoParId: c.parId,
      parOrigem: c.parOrigem,
      vencimento: c.vencimento,
      vencimentoOcrAusente: c.vencimentoOcrAusente,
      comparacao,
      impressao,
      estado,
      escolha,
      decisaoId: decisaoValida ? ativa.id : null,
      decisaoInvalidadaPorMudanca: ativa !== undefined && !decisaoValida,
      excluidos,
      correcoesManuaisOcr: manuais.get(c.ocrId) ?? 0,
      correcoesManuaisPar: manuais.get(c.parId) ?? 0,
      lancamentosOcr: linhasOcr.length,
      totalOcrCentavos: linhasOcr.reduce((t, l) => t + l.centavos, 0),
      lancamentosPar: linhasPar.length,
      totalParCentavos: linhasPar.reduce((t, l) => t + l.centavos, 0)
    })
  }
  return saida
}

// --- decisão humana ---------------------------------------------------------------------------------------------------

export type CodigoRecusaCorrespondencia = 'correspondencia-inexistente' | 'estado-antigo' | 'reconhecimento-obrigatorio' | 'reconhecimento-divergente' | 'decisao-inexistente' | 'decisao-nao-ativa'

export class CorrespondenciaRecusadaError extends Error {
  constructor(public readonly codigo: CodigoRecusaCorrespondencia) {
    super(`decisão de correspondência recusada: ${codigo}`)
  }
}

export const tokenDaCorrespondencia = (ocrId: string, parId: string) => 'c' + createHash('sha256').update(`${ocrId}|${parId}`).digest('hex').slice(0, 24)

export interface DecisaoCorrespondenciaInput {
  documentoOcrId: string
  documentoParId: string
  /** `impressao` do par na hora em que o usuário decidiu (completa ou prefixo opaco de 32 hex). */
  impressaoEsperada: string
  escolha: EscolhaCorrespondencia
  /** Correções manuais que ficarão INATIVAS (nos documentos que saem da contagem) com a quantidade que o usuário viu. */
  correcoesReconhecidas: number
  /** Pares atuais, já avaliados pelo chamador DENTRO da transação (nunca reaproveitados de uma leitura anterior). */
  pares: (db: Kysely<Database>) => Promise<ParaCorrespondencia[]>
}

function excluidosPorEscolha(par: ParaCorrespondencia, escolha: EscolhaCorrespondencia): string[] {
  return escolha === 'contar-ocr' ? [par.documentoParId] : escolha === 'contar-par' ? [par.documentoOcrId] : []
}

export async function aplicarDecisaoCorrespondencia(db: Kysely<Database>, input: DecisaoCorrespondenciaInput): Promise<{ decisaoId: number; reaproveitado: boolean }> {
  return db.transaction().execute(async (trx) => {
    const pares = await input.pares(trx)
    const par = pares.find((p) => p.documentoOcrId === input.documentoOcrId && p.documentoParId === input.documentoParId)
    if (!par) throw new CorrespondenciaRecusadaError('correspondencia-inexistente')
    const chave = createHash('sha256')
      .update(JSON.stringify({ t: 'correspondencia-ocr', o: par.documentoOcrId, p: par.documentoParId, e: input.escolha, k: input.correcoesReconhecidas, i: input.impressaoEsperada.slice(0, 32) }))
      .digest('hex')
    const ja = await trx.selectFrom('fatura_ocr_correspondencia_decisao').select('id').where('chave_solicitacao', '=', chave).executeTakeFirst()
    if (ja) return { decisaoId: ja.id, reaproveitado: true }
    if (input.impressaoEsperada.length < 32 || !par.impressao.startsWith(input.impressaoEsperada)) throw new CorrespondenciaRecusadaError('estado-antigo')

    const inativas = excluidosPorEscolha(par, input.escolha).reduce((s, id) => s + (id === par.documentoOcrId ? par.correcoesManuaisOcr : par.correcoesManuaisPar), 0)
    if (inativas > 0 && input.correcoesReconhecidas === 0) throw new CorrespondenciaRecusadaError('reconhecimento-obrigatorio')
    if (input.correcoesReconhecidas !== inativas) throw new CorrespondenciaRecusadaError('reconhecimento-divergente')

    const agora = new Date().toISOString()
    const anteriores = await trx
      .selectFrom('fatura_ocr_correspondencia_decisao')
      .select(['id', 'versao', 'impressao'])
      .where('documento_ocr_id', '=', par.documentoOcrId)
      .where('documento_par_id', '=', par.documentoParId)
      .where('estado', '=', 'ativa')
      .execute()
    for (const a of anteriores) {
      const valida = a.impressao === par.impressao
      await trx
        .updateTable('fatura_ocr_correspondencia_decisao')
        .set({ estado: valida ? 'substituida' : 'invalidada', motivo_estado: valida ? 'nova-decisao' : 'conteudo-mudou', versao: a.versao + 1, atualizado_em: agora })
        .where('id', '=', a.id)
        .execute()
    }
    const nova = await trx
      .insertInto('fatura_ocr_correspondencia_decisao')
      .values({
        documento_ocr_id: par.documentoOcrId,
        documento_par_id: par.documentoParId,
        impressao: par.impressao,
        escolha: input.escolha,
        correcoes_reconhecidas: inativas,
        chave_solicitacao: chave,
        estado: 'ativa',
        motivo_estado: null,
        versao: 1,
        criado_em: agora,
        atualizado_em: agora
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return { decisaoId: nova.id, reaproveitado: false }
  })
}

export async function revogarDecisaoCorrespondencia(db: Kysely<Database>, decisaoId: number): Promise<{ reaproveitado: boolean }> {
  return db.transaction().execute(async (trx) => {
    const d = await trx.selectFrom('fatura_ocr_correspondencia_decisao').select(['id', 'estado', 'versao']).where('id', '=', decisaoId).executeTakeFirst()
    if (!d) throw new CorrespondenciaRecusadaError('decisao-inexistente')
    if (d.estado === 'revogada') return { reaproveitado: true }
    if (d.estado !== 'ativa') throw new CorrespondenciaRecusadaError('decisao-nao-ativa')
    await trx
      .updateTable('fatura_ocr_correspondencia_decisao')
      .set({ estado: 'revogada', motivo_estado: 'revogada-pelo-usuario', versao: d.versao + 1, atualizado_em: new Date().toISOString() })
      .where('id', '=', decisaoId)
      .where('versao', '=', d.versao)
      .execute()
    return { reaproveitado: false }
  })
}
