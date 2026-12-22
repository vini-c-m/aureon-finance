import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { grupoDocumental, escoposConferidos } from './continuidade-documental.js'
import { avaliarElegibilidadeEscolhaFatura, type DocumentoParaEscolhaFatura, type MotivoNaoElegivelFatura } from '../domain/decisao-fatura.js'
import type { EstadoEscopoFatura } from '../domain/escopo-fatura.js'
import { contarDecisoesManuaisPorDocumentoFatura } from './repositorio-escopo-fatura.js'

/**
 * RESOLUÇÃO HUMANA de faturas Itaú (seção 9) — backend. Espelha o contrato da vigência Santander
 * (seção 6.2) sem presumir que uma fatura é um extrato
 * - A escolha cobre um CONJUNTO EXATO de documentos (todos os do grupo identidade + referência no momento). Qualquer documento novo
 *   no grupo invalida a escolha (`invalidada`, com histórico) e exige NOVA escolha — nunca reaproveita a anterior.
 * - Estado e conjunto são REVALIDADOS na mesma transação (`impressaoEsperada`); estado antigo é recusado. A MESMA solicitação devolve o
 *   desfecho (chave de solicitação), sem duplicar.
 * - As correções manuais dos documentos NÃO escolhidos ficam inativas para um futuro filtro: o usuário precisa RECONHECER as
 *   quantidades exatas que viu. NENHUMA classificação é copiada, apagada ou associada por semelhança entre linhas.
 * - Revogar = `revogada` (histórico preservado). Nada disto filtra transação alguma nem altera qualquer número.
 * Só grupos avaliados (`equivalente`, `conteudo-distinto`, `conflito`) são resolvíveis; documentos sem escopo, `bloqueado` ou
 * `indeterminado` ficam FORA da escolha.
 */

export type CodigoRecusaDecisaoFatura =
  | MotivoNaoElegivelFatura
  | 'grupo-inexistente'
  | 'estado-antigo'
  | 'reconhecimento-obrigatorio'
  | 'reconhecimento-divergente'
  | 'decisao-inexistente'
  | 'decisao-nao-ativa'

export class DecisaoFaturaRecusadaError extends Error {
  constructor(public readonly codigo: CodigoRecusaDecisaoFatura) {
    super(`decisão de fatura recusada: ${codigo}`)
  }
}

export interface ReferenciaGrupoFatura {
  instituicao: 'itau'
  identidadeId: string
  periodoReferencia: string
}

export interface DocumentoDoGrupoFatura {
  documentoFisicoId: string
  estado: EstadoEscopoFatura
  itensDigests: string[]
  itensQuantidade: number
  itensTotalCentavos: number
  emissaoDeclarada: string | null
  /** Correções manuais do usuário ligadas às transações deste documento. */
  correcoesManuais: number
}

export interface DecisaoDoGrupoFatura {
  id: number
  estado: string
  documentoEscolhidoId: string
  conjunto: string[]
  correcoesReconhecidas: Record<string, number>
  /** `true` só se ativa E cobrindo exatamente o conjunto atual. */
  aplicavel: boolean
}

export interface GrupoFatura {
  referencia: ReferenciaGrupoFatura
  /** Estado do grupo (documentos, estados, versões, correções e decisões): a decisão precisa devolvê-lo intacto. */
  impressao: string
  documentos: DocumentoDoGrupoFatura[]
  decisoes: DecisaoDoGrupoFatura[]
}

/** Membros do grupo: documentos com identidade, referência e conteúdo comprovados (em qualquer estado avaliado, inclusive indeterminado por colisão). */
export async function membrosDoGrupoFatura(db: Kysely<Database>, ref: ReferenciaGrupoFatura) {
  const linhas = await db
    .selectFrom('fatura_escopo')
    .select(['documento_fisico_id', 'estado', 'versao', 'itens_digests_json', 'itens_quantidade', 'itens_total_centavos', 'emissao_declarada'])
    .where('instituicao', '=', ref.instituicao)
    .where('identidade_id', 'in', await grupoDocumental(db, 'fatura', ref.identidadeId))
    .where('periodo_referencia', '=', ref.periodoReferencia)
    .where('itens_digests_json', 'is not', null)
    .where('estado', '!=', 'bloqueado')
    .orderBy('documento_fisico_id')
    .execute()
  const conferidos = await escoposConferidos(db, 'fatura')
  return linhas.map(l => ({ ...l, itens_digests_json: conferidos.has(l.documento_fisico_id) ? JSON.stringify(conferidos.get(l.documento_fisico_id)!.itensDigests) : l.itens_digests_json }))
}

async function montarGrupo(db: Kysely<Database>, ref: ReferenciaGrupoFatura): Promise<GrupoFatura> {
  const linhas = await membrosDoGrupoFatura(db, ref)
  const manuais = await contarDecisoesManuaisPorDocumentoFatura(db)
  const conjuntoAtual = linhas.map((l) => l.documento_fisico_id)
  const decisoesLinhas = await db
    .selectFrom('fatura_vigencia_decisao')
    .selectAll()
    .where('instituicao', '=', ref.instituicao)
    .where('identidade_id', 'in', await grupoDocumental(db, 'fatura', ref.identidadeId))
    .where('periodo_referencia', '=', ref.periodoReferencia)
    .orderBy('id')
    .execute()
  const decisoes: DecisaoDoGrupoFatura[] = decisoesLinhas.map((d) => {
    const conjunto = JSON.parse(d.conjunto_json) as string[]
    return {
      id: d.id,
      estado: d.estado,
      documentoEscolhidoId: d.documento_escolhido_id,
      conjunto,
      correcoesReconhecidas: JSON.parse(d.correcoes_reconhecidas_json) as Record<string, number>,
      aplicavel: d.estado === 'ativa' && conjunto.length === conjuntoAtual.length && conjunto.every((id, i) => id === conjuntoAtual[i])
    }
  })
  const documentos: DocumentoDoGrupoFatura[] = linhas.map((l) => ({
    documentoFisicoId: l.documento_fisico_id,
    estado: l.estado as EstadoEscopoFatura,
    itensDigests: JSON.parse(l.itens_digests_json ?? '[]') as string[],
    itensQuantidade: l.itens_quantidade,
    itensTotalCentavos: l.itens_total_centavos,
    emissaoDeclarada: l.emissao_declarada,
    correcoesManuais: manuais.get(l.documento_fisico_id) ?? 0
  }))
  const impressao = createHash('sha256')
    .update(JSON.stringify({ docs: linhas.map((l) => [l.documento_fisico_id, l.estado, l.versao, manuais.get(l.documento_fisico_id) ?? 0]), decisoes: decisoesLinhas.map((d) => [d.id, d.estado, d.versao]) }))
    .digest('hex')
  return { referencia: ref, impressao, documentos, decisoes }
}

/** Estado atual do grupo, com a `impressao` que a decisão deve devolver. Só leitura. */
export async function consultarGrupoFatura(db: Kysely<Database>, ref: ReferenciaGrupoFatura): Promise<GrupoFatura> {
  return montarGrupo(db, ref)
}

/** Grupos resolvíveis: identidade + referência com pelo menos DOIS documentos comprovados. */
export async function listarGruposFatura(db: Kysely<Database>): Promise<ReferenciaGrupoFatura[]> {
  const linhas = await db
    .selectFrom('fatura_escopo')
    .select(['identidade_id', 'periodo_referencia'])
    .select((eb) => eb.fn.countAll().as('n'))
    .where('instituicao', '=', 'itau')
    .where('identidade_id', 'is not', null)
    .where('periodo_referencia', 'is not', null)
    .where('itens_digests_json', 'is not', null)
    .where('estado', '!=', 'bloqueado')
    .groupBy(['identidade_id', 'periodo_referencia'])
    .orderBy('periodo_referencia')
    .orderBy('identidade_id')
    .execute()
  const grupos = new Map<string, { referencia: ReferenciaGrupoFatura; n: number }>()
  for (const l of linhas) {
    const identidade = (await grupoDocumental(db, 'fatura', l.identidade_id!)).sort()[0]!
    const chave = `${identidade}|${l.periodo_referencia!}`, existente = grupos.get(chave)
    grupos.set(chave, { referencia: { instituicao: 'itau', identidadeId: identidade, periodoReferencia: l.periodo_referencia! }, n: (existente?.n ?? 0) + Number(l.n) })
  }
  return [...grupos.values()].filter(g => g.n >= 2).map(g => g.referencia)
}

/** A impressão pode chegar completa (64) ou como prefixo opaco de 32 hex (IPC); menos que isso nunca confere. */
function impressaoConfere(atual: string, esperada: string): boolean {
  return esperada.length >= 32 && atual.startsWith(esperada)
}

const chaveSolicitacao = (partes: unknown) => createHash('sha256').update(JSON.stringify(partes)).digest('hex')
const semZeros = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).filter(([, n]) => n !== 0))

function conferirReconhecimento(esperado: Record<string, number>, informadoBruto: Record<string, number>): void {
  // Reconhecimento só existe para correções que ficam inativas; entradas com 0 são ignoradas (a exigência e a conferência das contagens > 0 são exatas).
  const informado = semZeros(informadoBruto)
  const chavesEsperadas = Object.keys(esperado).sort()
  if (chavesEsperadas.length === 0) {
    if (Object.keys(informado).length > 0) throw new DecisaoFaturaRecusadaError('reconhecimento-divergente')
    return
  }
  if (Object.keys(informado).length === 0) throw new DecisaoFaturaRecusadaError('reconhecimento-obrigatorio')
  const chavesInformadas = Object.keys(informado).sort()
  if (chavesEsperadas.length !== chavesInformadas.length || chavesEsperadas.some((c, i) => c !== chavesInformadas[i] || esperado[c] !== informado[c])) {
    throw new DecisaoFaturaRecusadaError('reconhecimento-divergente')
  }
}

export interface ResultadoDecisaoFatura {
  decisaoId: number
  /** `true` quando a MESMA solicitação já tinha sido aplicada (nada foi escrito de novo). */
  reaproveitado: boolean
}

export interface EscolhaFaturaInput {
  referencia: ReferenciaGrupoFatura
  /** `impressao` de `consultarGrupoFatura` na hora em que o usuário decidiu. */
  impressaoEsperada: string
  documentoEscolhidoId: string
  /** Correções manuais (por documento) que ficarão INATIVAS, com as quantidades que o usuário viu. Vazio se não houver. */
  correcoesReconhecidas: Record<string, number>
}

async function mudarEstado(trx: Kysely<Database>, id: number, versao: number, de: string, para: string, motivo: string, agora: string): Promise<void> {
  const r = await trx
    .updateTable('fatura_vigencia_decisao')
    .set({ estado: para, motivo_estado: motivo, versao: versao + 1, atualizado_em: agora })
    .where('id', '=', id)
    .where('versao', '=', versao)
    .where('estado', '=', de)
    .executeTakeFirst()
  if (Number(r.numUpdatedRows) !== 1) throw new DecisaoFaturaRecusadaError('estado-antigo')
  await trx.insertInto('fatura_vigencia_decisao_historico').values({ decisao_id: id, estado_anterior: de, estado_novo: para, motivo, alterado_em: agora }).execute()
}

/** Escolha explícita de UM documento para o conjunto exato do grupo. Não altera transações, classificações nem números. */
export async function aplicarEscolhaFatura(db: Kysely<Database>, input: EscolhaFaturaInput): Promise<ResultadoDecisaoFatura> {
  return db.transaction().execute(async (trx) => {
    const grupo = await montarGrupo(trx, input.referencia)
    if (grupo.documentos.length === 0) throw new DecisaoFaturaRecusadaError('grupo-inexistente')
    const conjunto = grupo.documentos.map((d) => d.documentoFisicoId)
    const chave = chaveSolicitacao({ t: 'escolher-fatura', r: input.referencia, c: conjunto, e: input.documentoEscolhidoId, k: semZeros(input.correcoesReconhecidas), i: input.impressaoEsperada.slice(0, 32) })
    const ja = await trx.selectFrom('fatura_vigencia_decisao').select('id').where('chave_solicitacao', '=', chave).executeTakeFirst()
    if (ja) return { decisaoId: ja.id, reaproveitado: true } // mesma solicitação: recupera o desfecho

    if (!impressaoConfere(grupo.impressao, input.impressaoEsperada)) throw new DecisaoFaturaRecusadaError('estado-antigo')
    const paraEscolha: DocumentoParaEscolhaFatura[] = grupo.documentos.map((d) => ({ documentoFisicoId: d.documentoFisicoId, estado: d.estado, itensDigests: d.itensDigests }))
    const elegibilidade = avaliarElegibilidadeEscolhaFatura(paraEscolha, input.documentoEscolhidoId)
    if (!elegibilidade.elegivel) throw new DecisaoFaturaRecusadaError(elegibilidade.motivo)

    const inativas: Record<string, number> = {}
    for (const d of grupo.documentos) if (d.documentoFisicoId !== input.documentoEscolhidoId && d.correcoesManuais > 0) inativas[d.documentoFisicoId] = d.correcoesManuais
    conferirReconhecimento(inativas, input.correcoesReconhecidas)

    const agora = new Date().toISOString()
    for (const a of grupo.decisoes.filter((d) => d.estado === 'ativa')) {
      const linha = await trx.selectFrom('fatura_vigencia_decisao').select('versao').where('id', '=', a.id).executeTakeFirstOrThrow()
      await mudarEstado(trx, a.id, linha.versao, 'ativa', 'substituida', 'nova-decisao', agora)
    }
    const nova = await trx
      .insertInto('fatura_vigencia_decisao')
      .values({
        instituicao: input.referencia.instituicao,
        identidade_id: input.referencia.identidadeId,
        periodo_referencia: input.referencia.periodoReferencia,
        documento_escolhido_id: input.documentoEscolhidoId,
        conjunto_json: JSON.stringify(conjunto),
        correcoes_reconhecidas_json: JSON.stringify(inativas),
        chave_solicitacao: chave,
        estado: 'ativa',
        motivo_estado: null,
        versao: 1,
        criado_em: agora,
        atualizado_em: agora
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await trx.insertInto('fatura_vigencia_decisao_historico').values({ decisao_id: nova.id, estado_anterior: null, estado_novo: 'ativa', motivo: 'escolher-documento', alterado_em: agora }).execute()
    return { decisaoId: nova.id, reaproveitado: false }
  })
}

export interface RevogacaoFaturaInput {
  decisaoId: number
  impressaoEsperada: string
}

/** Revoga uma decisão ativa (histórico preservado). Nada é apagado; classificações e números intactos. */
export async function revogarDecisaoFatura(db: Kysely<Database>, input: RevogacaoFaturaInput): Promise<ResultadoDecisaoFatura> {
  return db.transaction().execute(async (trx) => {
    const d = await trx.selectFrom('fatura_vigencia_decisao').selectAll().where('id', '=', input.decisaoId).executeTakeFirst()
    if (!d) throw new DecisaoFaturaRecusadaError('decisao-inexistente')
    if (d.estado === 'revogada') return { decisaoId: d.id, reaproveitado: true } // repetição: desfecho já registrado
    if (d.estado !== 'ativa') throw new DecisaoFaturaRecusadaError('decisao-nao-ativa')
    const grupo = await montarGrupo(trx, { instituicao: 'itau', identidadeId: d.identidade_id, periodoReferencia: d.periodo_referencia })
    if (!impressaoConfere(grupo.impressao, input.impressaoEsperada)) throw new DecisaoFaturaRecusadaError('estado-antigo')
    await mudarEstado(trx, d.id, d.versao, 'ativa', 'revogada', 'revogada-pelo-usuario', new Date().toISOString())
    return { decisaoId: d.id, reaproveitado: false }
  })
}

/**
 * Invalida as decisões ATIVAS do grupo cujo conjunto deixou de ser exatamente o atual (documento novo no grupo). Chamada pela
 * avaliação do grupo, na MESMA transação da importação/backfill. Registro e histórico permanecem; nunca reaplica uma escolha antiga.
 */
export async function invalidarDecisoesDesatualizadasFatura(trx: Kysely<Database>, ref: ReferenciaGrupoFatura): Promise<number> {
  const membros = (await membrosDoGrupoFatura(trx, ref)).map((m) => m.documento_fisico_id)
  const ativas = await trx
    .selectFrom('fatura_vigencia_decisao')
    .select(['id', 'versao', 'conjunto_json'])
    .where('instituicao', '=', ref.instituicao)
    .where('identidade_id', 'in', await grupoDocumental(trx, 'fatura', ref.identidadeId))
    .where('periodo_referencia', '=', ref.periodoReferencia)
    .where('estado', '=', 'ativa')
    .execute()
  const agora = new Date().toISOString()
  let n = 0
  for (const a of ativas) {
    const conjunto = JSON.parse(a.conjunto_json) as string[]
    if (conjunto.length === membros.length && conjunto.every((id, i) => id === membros[i])) continue
    await mudarEstado(trx, a.id, a.versao, 'ativa', 'invalidada', 'documento-novo-no-grupo', agora)
    n++
  }
  return n
}

export interface HistoricoDecisaoFatura {
  estadoAnterior: string | null
  estadoNovo: string
  motivo: string | null
}

export async function listarHistoricoDecisaoFatura(db: Kysely<Database>, decisaoId: number): Promise<HistoricoDecisaoFatura[]> {
  const linhas = await db.selectFrom('fatura_vigencia_decisao_historico').selectAll().where('decisao_id', '=', decisaoId).orderBy('id').execute()
  return linhas.map((l) => ({ estadoAnterior: l.estado_anterior, estadoNovo: l.estado_novo, motivo: l.motivo }))
}
