import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { avaliarVigenciaItau } from '../persistence/repositorio-vigencia-itau.js'
import {
  aplicarDecisaoCorrespondencia,
  CorrespondenciaRecusadaError,
  revogarDecisaoCorrespondencia,
  tokenDaCorrespondencia,
  type CodigoRecusaCorrespondencia,
  type ParaCorrespondencia
} from '../persistence/repositorio-correspondencia-fatura-ocr.js'
import type {
  CorrespondenciaOcrIpc,
  DecidirCorrespondenciaOcrInput,
  DocumentoCorrespondenciaOcrIpc,
  MotivoCorrespondenciaOcrIpc,
  ResultadoFaturaItauIpc,
  RevogarCorrespondenciaOcrInput
} from './ipc-contract.js'

/**
 * Correspondência OCR ↔ fatura do mesmo vencimento na camada de aplicação (seção 12). Só adapta o
 * backend já testado: nenhum identificador técnico, cartão, hash ou conteúdo de lançamento sai daqui (token opaco `c` + 24 hex,
 * impressão opaca de 32 hex). O cálculo vem de `avaliarVigenciaItau` — a MESMA fonte do filtro de leitura.
 */

const PADRAO_CORRESPONDENCIA = /^c[0-9a-f]{24}$/
const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/
const ESCOLHAS = ['contar-ocr', 'contar-par', 'contar-ambos'] as const

export class EntradaCorrespondenciaOcrInvalidaError extends Error {}

function objeto(bruto: unknown): Record<string, unknown> {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw new EntradaCorrespondenciaOcrInvalidaError('payload')
  return bruto as Record<string, unknown>
}
function token(v: unknown): string {
  if (typeof v !== 'string' || !PADRAO_CORRESPONDENCIA.test(v)) throw new EntradaCorrespondenciaOcrInvalidaError('correspondencia')
  return v
}

export function validarDecidirCorrespondenciaOcrInput(bruto: unknown): DecidirCorrespondenciaOcrInput {
  const o = objeto(bruto)
  const impressao = o['impressao']
  const escolha = o['escolha']
  const reconhecidas = o['correcoesReconhecidas']
  if (typeof impressao !== 'string' || !PADRAO_IMPRESSAO.test(impressao)) throw new EntradaCorrespondenciaOcrInvalidaError('impressao')
  if (typeof escolha !== 'string' || !(ESCOLHAS as readonly string[]).includes(escolha)) throw new EntradaCorrespondenciaOcrInvalidaError('escolha')
  if (typeof reconhecidas !== 'number' || !Number.isInteger(reconhecidas) || reconhecidas < 0 || reconhecidas > 1_000_000) throw new EntradaCorrespondenciaOcrInvalidaError('correcoesReconhecidas')
  return { correspondencia: token(o['correspondencia']), impressao, escolha: escolha as DecidirCorrespondenciaOcrInput['escolha'], correcoesReconhecidas: reconhecidas }
}

export function validarRevogarCorrespondenciaOcrInput(bruto: unknown): RevogarCorrespondenciaOcrInput {
  const o = objeto(bruto)
  const decisao = o['decisao']
  if (typeof decisao !== 'number' || !Number.isInteger(decisao) || decisao < 1) throw new EntradaCorrespondenciaOcrInvalidaError('decisao')
  return { correspondencia: token(o['correspondencia']), decisao }
}

async function metaDocumentos(db: Kysely<Database>): Promise<Map<string, { nome: string | null; importadoEm: string }>> {
  const linhas = await db.selectFrom('documento_fisico').select(['id', 'nome_arquivo_original', 'criado_em']).execute()
  return new Map(linhas.map((l) => [l.id, { nome: l.nome_arquivo_original, importadoEm: l.criado_em }]))
}

function motivoParaTela(p: ParaCorrespondencia): MotivoCorrespondenciaOcrIpc {
  if (p.parOrigem === 'ocr') return 'dois-ocr'
  return (p.comparacao.motivo === 'sem-correspondencia' ? 'linhas-sem-correspondencia' : p.comparacao.motivo) as MotivoCorrespondenciaOcrIpc
}

/** Lista as correspondências (provadas, decididas e pendentes) — erro de leitura NUNCA vira "nenhuma pendência" (o chamador devolve `erro`). */
export async function listarCorrespondenciasOcr(db: Kysely<Database>): Promise<CorrespondenciaOcrIpc[]> {
  const vigencia = await avaliarVigenciaItau(db)
  const meta = await metaDocumentos(db)
  const doc = (id: string, origem: 'texto' | 'ocr', lancamentos: number, centavos: number, correcoes: number, fora: boolean): DocumentoCorrespondenciaOcrIpc => ({
    origem,
    nomeArquivo: meta.get(id)?.nome ?? null,
    importadoEm: meta.get(id)?.importadoEm ?? '',
    lancamentos,
    total: formatarDinheiro({ centavos }),
    correcoesManuais: correcoes,
    foraDosTotais: fora
  })
  return vigencia.correspondenciasOcr.map((p) => ({
    correspondencia: tokenDaCorrespondencia(p.documentoOcrId, p.documentoParId),
    vencimento: p.vencimento,
    estado: p.estado,
    motivo: motivoParaTela(p),
    linhasConfirmadas: p.comparacao.linhasOcr,
    linhasCasadas: p.comparacao.linhasCasadas,
    linhasFracas: p.comparacao.linhasFracas,
    totalIgual: p.comparacao.totalIgual,
    impressao: p.impressao.slice(0, 32),
    documentoOcr: doc(p.documentoOcrId, 'ocr', p.lancamentosOcr, p.totalOcrCentavos, p.correcoesManuaisOcr, p.excluidos.includes(p.documentoOcrId)),
    documentoPar: doc(p.documentoParId, p.parOrigem, p.lancamentosPar, p.totalParCentavos, p.correcoesManuaisPar, p.excluidos.includes(p.documentoParId)),
    decisaoAtiva: p.decisaoId !== null && p.escolha !== null ? { id: p.decisaoId, escolha: p.escolha } : null,
    decisaoInvalidadaPorMudanca: p.decisaoInvalidadaPorMudanca
  }))
}

const MENSAGENS: Record<CodigoRecusaCorrespondencia, { mensagem: string; revisao: boolean }> = {
  'correspondencia-inexistente': { mensagem: 'Esta correspondência não existe mais (o conteúdo das faturas mudou). Atualize a tela.', revisao: true },
  'estado-antigo': { mensagem: 'O conteúdo destas faturas mudou desde que você abriu esta decisão. Revise as informações e decida de novo.', revisao: true },
  'reconhecimento-obrigatorio': { mensagem: 'Confirme que entende que as correções listadas ficarão inativas na fatura que sai da contagem.', revisao: false },
  'reconhecimento-divergente': { mensagem: 'As correções mudaram desde que você abriu esta decisão. Revise e confirme de novo.', revisao: true },
  'decisao-inexistente': { mensagem: 'Esta decisão não existe mais. Atualize a tela.', revisao: true },
  'decisao-nao-ativa': { mensagem: 'Esta decisão já não está ativa. Revise a correspondência.', revisao: true }
}

function recusa(codigo: CodigoRecusaCorrespondencia): ResultadoFaturaItauIpc {
  const m = MENSAGENS[codigo]
  return { resultado: 'recusado', motivo: codigo === 'estado-antigo' ? 'estado-antigo' : 'recusada', mensagem: m.mensagem, requerRevisao: m.revisao }
}

async function resolver(db: Kysely<Database>, tokenCorrespondencia: string): Promise<ParaCorrespondencia> {
  const par = (await avaliarVigenciaItau(db)).correspondenciasOcr.find((p) => tokenDaCorrespondencia(p.documentoOcrId, p.documentoParId) === tokenCorrespondencia)
  if (!par) throw new CorrespondenciaRecusadaError('correspondencia-inexistente')
  return par
}

export async function decidirCorrespondenciaOcr(db: Kysely<Database>, input: DecidirCorrespondenciaOcrInput): Promise<ResultadoFaturaItauIpc> {
  try {
    const par = await resolver(db, input.correspondencia)
    const r = await aplicarDecisaoCorrespondencia(db, {
      documentoOcrId: par.documentoOcrId,
      documentoParId: par.documentoParId,
      impressaoEsperada: input.impressao,
      escolha: input.escolha,
      correcoesReconhecidas: input.correcoesReconhecidas,
      pares: async (trx) => (await avaliarVigenciaItau(trx)).correspondenciasOcr
    })
    return { resultado: r.reaproveitado ? 'reaproveitado' : 'aplicado' }
  } catch (erro) {
    if (erro instanceof CorrespondenciaRecusadaError) return recusa(erro.codigo)
    console.error('[aureon] falha ao registrar a decisão de correspondência de fatura Itaú.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível registrar a decisão. Nada foi alterado. Tente de novo.', requerRevisao: true }
  }
}

export async function revogarCorrespondenciaOcr(db: Kysely<Database>, input: RevogarCorrespondenciaOcrInput): Promise<ResultadoFaturaItauIpc> {
  try {
    const par = await resolver(db, input.correspondencia)
    if (par.decisaoId !== input.decisao) throw new CorrespondenciaRecusadaError('decisao-nao-ativa')
    const r = await revogarDecisaoCorrespondencia(db, input.decisao)
    return { resultado: r.reaproveitado ? 'reaproveitado' : 'aplicado' }
  } catch (erro) {
    if (erro instanceof CorrespondenciaRecusadaError) return recusa(erro.codigo)
    console.error('[aureon] falha ao revogar a decisão de correspondência de fatura Itaú.')
    return { resultado: 'recusado', motivo: 'erro', mensagem: 'Não foi possível revogar a decisão. Nada foi alterado. Tente de novo.', requerRevisao: true }
  }
}
