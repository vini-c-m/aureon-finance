import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { grupoDocumental, escoposConferidos } from './continuidade-documental.js'
import {
  avaliarElegibilidadeEscolhaSantander,
  type DocumentoParaVigencia,
  type ResumoDiaVigencia
} from '../domain/vigencia-extrato-santander.js'
import {
  avaliarGrupoVigenciaSantander,
  contarDecisoesManuaisPorDocumentoSantander,
  mudarEstadoDecisaoVigenciaSantander
} from './repositorio-vigencia-extrato-santander.js'

/**
 * RESOLUÇÃO HUMANA da vigência Santander — backend. Contrato
 * - A decisão cobre um CONJUNTO EXATO de documentos (todos os do grupo conta+mês no momento). Qualquer
 *   documento novo no grupo — mesmo equivalente ou contido — invalida a aplicação automática (o registro e o
 *   histórico permanecem) e exige reavaliação EXPLÍCITA (nova decisão).
 * - Estado e conjunto são REVALIDADOS na mesma transação; decisão baseada em estado antigo é recusada
 *   (`impressaoEsperada`). Repetir a MESMA solicitação devolve o desfecho (chave de solicitação), sem duplicar.
 * - Escolher um extrato deixa os demais `substituido` (nada é apagado). As correções manuais dos demais ficam
 *   INATIVAS e o usuário precisa RECONHECER, com as quantidades que viu. Nenhuma classificação é copiada,
 *   apagada nem associada por semelhança entre linhas.
 * - Alterar = nova decisão (a anterior fica `substituida`); revogar = `revogada` + reavaliação pela regra.
 * Grupos com mais de dois documentos são suportados. Nenhuma consulta financeira usa nada disto (filtro desligado).
 */

export type CodigoRecusaDecisaoVigenciaSantander =
  | 'grupo-inexistente'
  | 'estado-antigo'
  | 'grupo-com-documento-nao-avaliavel'
  | 'grupo-sem-escolha'
  | 'documento-fora-do-grupo'
  | 'menor-cobertura'
  | 'reconhecimento-obrigatorio'
  | 'reconhecimento-divergente'
  | 'ja-decidido-por-escolha'
  | 'sem-vigente-definido'
  | 'sem-correcoes-a-reconhecer'
  | 'decisao-inexistente'
  | 'decisao-nao-ativa'

export class DecisaoVigenciaSantanderRecusadaError extends Error {
  constructor(public readonly codigo: CodigoRecusaDecisaoVigenciaSantander) {
    super(`decisão de vigência Santander recusada: ${codigo}`)
  }
}

export interface ReferenciaGrupoVigenciaSantander {
  contaId: string
  ano: number
  mes: number
}

export interface DocumentoDoGrupoVigenciaSantander {
  documentoFisicoId: string
  estado: string
  resumoDisponivel: boolean
  /** Correções manuais do usuário ligadas às transações deste documento. */
  correcoesManuais: number
}

export interface DecisaoDoGrupoVigenciaSantander {
  id: number
  tipo: string
  estado: string
  documentoEscolhidoId: string | null
  conjunto: string[]
  correcoesReconhecidas: Record<string, number>
  /** `true` só se ativa E cobrindo exatamente o conjunto atual. */
  aplicavel: boolean
}

export interface GrupoVigenciaSantander {
  referencia: ReferenciaGrupoVigenciaSantander
  /** Estado do grupo (documentos, versões, correções e decisões ativas): a decisão precisa devolvê-lo intacto. */
  impressao: string
  documentos: DocumentoDoGrupoVigenciaSantander[]
  decisoes: DecisaoDoGrupoVigenciaSantander[]
}

interface LinhaGrupo {
  documento_fisico_id: string
  estado: string
  versao: number
  dias_saldos_json: string
  resumo_dias_json: string
  resumo_dias_disponivel: number
}

async function montarGrupo(db: Kysely<Database>, ref: ReferenciaGrupoVigenciaSantander) {
  const linhas = (await db
    .selectFrom('extrato_santander_escopo')
    .select(['documento_fisico_id', 'estado', 'versao', 'dias_saldos_json', 'resumo_dias_json', 'resumo_dias_disponivel'])
    .where('conta_id', 'in', await grupoDocumental(db, 'santander', ref.contaId))
    .where('competencia_ano', '=', ref.ano)
    .where('competencia_mes', '=', ref.mes)
    .orderBy('documento_fisico_id')
    .execute()) as LinhaGrupo[]
  const provas = await escoposConferidos(db, 'santander')
  for (const l of linhas) { const p = provas.get(l.documento_fisico_id); if (p) l.resumo_dias_json = JSON.stringify(p.resumoDias) }
  const manuais = await contarDecisoesManuaisPorDocumentoSantander(db)
  const conjuntoAtual = linhas.map((l) => l.documento_fisico_id)
  const decisoesLinhas = await db
    .selectFrom('vigencia_santander_decisao')
    .selectAll()
    .where('conta_id', 'in', await grupoDocumental(db, 'santander', ref.contaId))
    .where('competencia_ano', '=', ref.ano)
    .where('competencia_mes', '=', ref.mes)
    .orderBy('id')
    .execute()
  const decisoes: DecisaoDoGrupoVigenciaSantander[] = decisoesLinhas.map((d) => {
    const conjunto = JSON.parse(d.conjunto_json) as string[]
    return {
      id: d.id,
      tipo: d.tipo,
      estado: d.estado,
      documentoEscolhidoId: d.documento_escolhido_id,
      conjunto,
      correcoesReconhecidas: JSON.parse(d.correcoes_reconhecidas_json) as Record<string, number>,
      aplicavel: d.estado === 'ativa' && conjunto.length === conjuntoAtual.length && conjunto.every((id, i) => id === conjuntoAtual[i])
    }
  })
  const documentos: DocumentoDoGrupoVigenciaSantander[] = linhas.map((l) => ({
    documentoFisicoId: l.documento_fisico_id,
    estado: l.estado,
    resumoDisponivel: l.resumo_dias_disponivel === 1,
    correcoesManuais: manuais.get(l.documento_fisico_id) ?? 0
  }))
  const impressao = createHash('sha256')
    .update(
      JSON.stringify({
        docs: linhas.map((l) => [l.documento_fisico_id, l.estado, l.versao, l.resumo_dias_disponivel, manuais.get(l.documento_fisico_id) ?? 0]),
        decisoes: decisoesLinhas.map((d) => [d.id, d.estado, d.versao])
      })
    )
    .digest('hex')
  const paraDocumento = (l: LinhaGrupo): DocumentoParaVigencia => ({
    documentoFisicoId: l.documento_fisico_id,
    diasTabelaSaldos: JSON.parse(l.dias_saldos_json) as string[],
    resumoDias: JSON.parse(l.resumo_dias_json) as ResumoDiaVigencia[],
    resumoDisponivel: l.resumo_dias_disponivel === 1
  })
  return { grupo: { referencia: ref, impressao, documentos, decisoes } satisfies GrupoVigenciaSantander, paraVigencia: linhas.map(paraDocumento), manuais }
}

/** Estado atual do grupo, com a `impressao` que a decisão deve devolver. Só leitura. */
export async function consultarGrupoVigenciaSantander(db: Kysely<Database>, ref: ReferenciaGrupoVigenciaSantander): Promise<GrupoVigenciaSantander> {
  return (await montarGrupo(db, ref)).grupo
}

/** A impressão pode chegar completa (64) ou como prefixo opaco de 32 hex (IPC); menos que isso nunca confere. */
function impressaoConfere(atual: string, esperada: string): boolean {
  return esperada.length >= 32 && atual.startsWith(esperada)
}

const chaveSolicitacao = (partes: unknown) => createHash('sha256').update(JSON.stringify(partes)).digest('hex')

export interface ResultadoDecisaoVigenciaSantander {
  decisaoId: number
  /** `true` quando a MESMA solicitação já tinha sido aplicada (nada foi escrito de novo). */
  reaproveitado: boolean
  /** Documentos do grupo que mudaram de estado de vigência nesta operação. */
  documentosAlterados: string[]
}

const semZeros = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).filter(([, n]) => n !== 0))

function conferirReconhecimento(esperado: Record<string, number>, informadoBruto: Record<string, number>, vazioEhDivergencia: boolean): void {
  // Reconhecimento só existe para correções que ficam inativas: entradas com 0 não reconhecem nada e são ignoradas
  // (a exigência e a conferência das contagens > 0 permanecem exatas).
  const informado = semZeros(informadoBruto)
  const chavesEsperadas = Object.keys(esperado).sort()
  if (chavesEsperadas.length === 0) {
    if (Object.keys(informado).length > 0) throw new DecisaoVigenciaSantanderRecusadaError('reconhecimento-divergente')
    return
  }
  if (Object.keys(informado).length === 0) throw new DecisaoVigenciaSantanderRecusadaError(vazioEhDivergencia ? 'reconhecimento-divergente' : 'reconhecimento-obrigatorio')
  const chavesInformadas = Object.keys(informado).sort()
  if (chavesEsperadas.length !== chavesInformadas.length || chavesEsperadas.some((c, i) => c !== chavesInformadas[i] || esperado[c] !== informado[c])) {
    throw new DecisaoVigenciaSantanderRecusadaError('reconhecimento-divergente')
  }
}

async function substituirAtivas(trx: Kysely<Database>, ref: ReferenciaGrupoVigenciaSantander, tipos: readonly string[], agora: string): Promise<void> {
  const ativas = await trx
    .selectFrom('vigencia_santander_decisao')
    .select(['id', 'versao'])
    .where('conta_id', 'in', await grupoDocumental(trx, 'santander', ref.contaId))
    .where('competencia_ano', '=', ref.ano)
    .where('competencia_mes', '=', ref.mes)
    .where('estado', '=', 'ativa')
    .where('tipo', 'in', tipos as string[])
    .execute()
  for (const a of ativas) await mudarEstadoDecisaoVigenciaSantander(trx, a.id, a.versao, 'ativa', 'substituida', 'nova-decisao', agora)
}

async function inserirDecisao(
  trx: Kysely<Database>,
  ref: ReferenciaGrupoVigenciaSantander,
  tipo: 'escolher-documento' | 'reconhecer-correcoes-inativas',
  escolhido: string | null,
  conjunto: string[],
  reconhecidas: Record<string, number>,
  chave: string,
  agora: string
): Promise<number> {
  const linha = await trx
    .insertInto('vigencia_santander_decisao')
    .values({
      conta_id: ref.contaId,
      competencia_ano: ref.ano,
      competencia_mes: ref.mes,
      tipo,
      documento_escolhido_id: escolhido,
      conjunto_json: JSON.stringify(conjunto),
      correcoes_reconhecidas_json: JSON.stringify(reconhecidas),
      chave_solicitacao: chave,
      estado: 'ativa',
      motivo_estado: null,
      versao: 1,
      criado_em: agora,
      atualizado_em: agora
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await trx.insertInto('vigencia_santander_decisao_historico').values({ decisao_id: linha.id, estado_anterior: null, estado_novo: 'ativa', motivo: tipo, alterado_em: agora }).execute()
  return linha.id
}

export interface EscolhaVigenciaSantanderInput {
  referencia: ReferenciaGrupoVigenciaSantander
  /** `impressao` de `consultarGrupoVigenciaSantander` na hora em que o usuário decidiu. */
  impressaoEsperada: string
  documentoEscolhidoId: string
  /** Correções manuais (por documento) que ficarão INATIVAS, com as quantidades que o usuário viu. Vazio se não houver. */
  correcoesReconhecidas: Record<string, number>
}

/** Escolha explícita de um extrato: vigente = o escolhido; os demais do conjunto ficam `substituido`. */
export async function aplicarEscolhaVigenciaSantander(db: Kysely<Database>, input: EscolhaVigenciaSantanderInput): Promise<ResultadoDecisaoVigenciaSantander> {
  return db.transaction().execute(async (trx) => {
    const { grupo, paraVigencia, manuais } = await montarGrupo(trx, input.referencia)
    if (grupo.documentos.length === 0) throw new DecisaoVigenciaSantanderRecusadaError('grupo-inexistente')
    const conjunto = grupo.documentos.map((d) => d.documentoFisicoId)
    const chave = chaveSolicitacao({ t: 'escolher', r: input.referencia, c: conjunto, e: input.documentoEscolhidoId, k: semZeros(input.correcoesReconhecidas), i: input.impressaoEsperada.slice(0, 32) })
    const ja = await trx.selectFrom('vigencia_santander_decisao').select('id').where('chave_solicitacao', '=', chave).executeTakeFirst()
    if (ja) return { decisaoId: ja.id, reaproveitado: true, documentosAlterados: [] } // mesma solicitação: recupera o desfecho

    if (!impressaoConfere(grupo.impressao, input.impressaoEsperada)) throw new DecisaoVigenciaSantanderRecusadaError('estado-antigo')
    if (grupo.documentos.some((d) => !d.resumoDisponivel)) throw new DecisaoVigenciaSantanderRecusadaError('grupo-com-documento-nao-avaliavel')
    const elegibilidade = avaliarElegibilidadeEscolhaSantander(paraVigencia, input.documentoEscolhidoId, manuais)
    if (!elegibilidade.elegivel) throw new DecisaoVigenciaSantanderRecusadaError(elegibilidade.motivo)

    const inativas: Record<string, number> = {}
    for (const d of grupo.documentos) if (d.documentoFisicoId !== input.documentoEscolhidoId && d.correcoesManuais > 0) inativas[d.documentoFisicoId] = d.correcoesManuais
    conferirReconhecimento(inativas, input.correcoesReconhecidas, false)

    const agora = new Date().toISOString()
    await substituirAtivas(trx, input.referencia, ['escolher-documento', 'reconhecer-correcoes-inativas'], agora)
    const decisaoId = await inserirDecisao(trx, input.referencia, 'escolher-documento', input.documentoEscolhidoId, conjunto, inativas, chave, agora)
    const documentosAlterados = await avaliarGrupoVigenciaSantander(trx, input.referencia.contaId, input.referencia.ano, input.referencia.mes)
    return { decisaoId, reaproveitado: false, documentosAlterados }
  })
}

export interface ReconhecimentoVigenciaSantanderInput {
  referencia: ReferenciaGrupoVigenciaSantander
  impressaoEsperada: string
  correcoesReconhecidas: Record<string, number>
}

/** Reconhecimento informado: com o vigente já definido pela regra, as correções dos demais ficam inativas. Não muda a vigência. */
export async function reconhecerCorrecoesInativasVigenciaSantander(db: Kysely<Database>, input: ReconhecimentoVigenciaSantanderInput): Promise<ResultadoDecisaoVigenciaSantander> {
  return db.transaction().execute(async (trx) => {
    const { grupo } = await montarGrupo(trx, input.referencia)
    if (grupo.documentos.length === 0) throw new DecisaoVigenciaSantanderRecusadaError('grupo-inexistente')
    const conjunto = grupo.documentos.map((d) => d.documentoFisicoId)
    const chave = chaveSolicitacao({ t: 'reconhecer', r: input.referencia, c: conjunto, k: semZeros(input.correcoesReconhecidas), i: input.impressaoEsperada.slice(0, 32) })
    const ja = await trx.selectFrom('vigencia_santander_decisao').select('id').where('chave_solicitacao', '=', chave).executeTakeFirst()
    if (ja) return { decisaoId: ja.id, reaproveitado: true, documentosAlterados: [] }

    if (!impressaoConfere(grupo.impressao, input.impressaoEsperada)) throw new DecisaoVigenciaSantanderRecusadaError('estado-antigo')
    if (grupo.documentos.some((d) => !d.resumoDisponivel)) throw new DecisaoVigenciaSantanderRecusadaError('grupo-com-documento-nao-avaliavel')
    if (grupo.decisoes.some((d) => d.aplicavel && d.tipo === 'escolher-documento')) throw new DecisaoVigenciaSantanderRecusadaError('ja-decidido-por-escolha')
    const vigente = grupo.documentos.find((d) => d.estado === 'vigente')
    if (!vigente) throw new DecisaoVigenciaSantanderRecusadaError('sem-vigente-definido')

    const inativas: Record<string, number> = {}
    for (const d of grupo.documentos) if (d.estado !== 'vigente' && d.correcoesManuais > 0) inativas[d.documentoFisicoId] = d.correcoesManuais
    if (Object.keys(inativas).length === 0) throw new DecisaoVigenciaSantanderRecusadaError('sem-correcoes-a-reconhecer')
    conferirReconhecimento(inativas, input.correcoesReconhecidas, false)

    const agora = new Date().toISOString()
    await substituirAtivas(trx, input.referencia, ['reconhecer-correcoes-inativas'], agora)
    const decisaoId = await inserirDecisao(trx, input.referencia, 'reconhecer-correcoes-inativas', vigente.documentoFisicoId, conjunto, inativas, chave, agora)
    const documentosAlterados = await avaliarGrupoVigenciaSantander(trx, input.referencia.contaId, input.referencia.ano, input.referencia.mes)
    return { decisaoId, reaproveitado: false, documentosAlterados }
  })
}

export interface RevogacaoVigenciaSantanderInput {
  decisaoId: number
  impressaoEsperada: string
}

/** Revoga uma decisão ativa (histórico preservado) e reavalia o grupo pela regra. Nada é apagado; correções intactas. */
export async function revogarDecisaoVigenciaSantander(db: Kysely<Database>, input: RevogacaoVigenciaSantanderInput): Promise<ResultadoDecisaoVigenciaSantander> {
  return db.transaction().execute(async (trx) => {
    const d = await trx.selectFrom('vigencia_santander_decisao').selectAll().where('id', '=', input.decisaoId).executeTakeFirst()
    if (!d) throw new DecisaoVigenciaSantanderRecusadaError('decisao-inexistente')
    if (d.estado === 'revogada') return { decisaoId: d.id, reaproveitado: true, documentosAlterados: [] } // repetição: desfecho já registrado
    if (d.estado !== 'ativa') throw new DecisaoVigenciaSantanderRecusadaError('decisao-nao-ativa')
    const ref = { contaId: d.conta_id, ano: d.competencia_ano, mes: d.competencia_mes }
    const { grupo } = await montarGrupo(trx, ref)
    if (!impressaoConfere(grupo.impressao, input.impressaoEsperada)) throw new DecisaoVigenciaSantanderRecusadaError('estado-antigo')
    await mudarEstadoDecisaoVigenciaSantander(trx, d.id, d.versao, 'ativa', 'revogada', 'revogada-pelo-usuario', new Date().toISOString())
    const documentosAlterados = await avaliarGrupoVigenciaSantander(trx, ref.contaId, ref.ano, ref.mes)
    return { decisaoId: d.id, reaproveitado: false, documentosAlterados }
  })
}

export interface HistoricoDecisaoVigenciaSantander {
  estadoAnterior: string | null
  estadoNovo: string
  motivo: string | null
}

export async function listarHistoricoDecisaoVigenciaSantander(db: Kysely<Database>, decisaoId: number): Promise<HistoricoDecisaoVigenciaSantander[]> {
  const linhas = await db.selectFrom('vigencia_santander_decisao_historico').selectAll().where('decisao_id', '=', decisaoId).orderBy('id').execute()
  return linhas.map((l) => ({ estadoAnterior: l.estado_anterior, estadoNovo: l.estado_novo, motivo: l.motivo }))
}
