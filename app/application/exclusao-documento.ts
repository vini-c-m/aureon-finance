import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  ExclusaoDocumentoRecusadaError,
  excluirDocumento,
  listarExclusoes,
  previaExclusaoDocumento,
  reverterExclusao,
  type ModoExclusao
} from '../persistence/repositorio-exclusao-documento.js'
import type {
  ExclusaoDocumentoItemIpc,
  ExcluirDocumentoInput,
  PreviaExclusaoDocumentoIpc,
  ResultadoExclusaoDocumentoIpc,
  ResultadoReversaoExclusaoIpc
} from './ipc-contract.js'

/**
 * Exclusão de fatura importada, camada de aplicação/IPC: valida a entrada, devolve uma prévia segura (sem hash de conta, sem texto de
 * lançamento) e executa a exclusão LÓGICA do repositório. O modo "definitiva" remove também a cópia cifrada retida — o chamador (main) executa a remoção
 * DEPOIS do commit, só quando `removerCopia` vier verdadeiro (cópia não necessária a provas de continuidade/inventário). Os registros inativos de auditoria
 * permanecem no banco: nunca se apresenta isto como apagamento físico integral.
 */
export class EntradaExclusaoInvalidaError extends Error {}

const ID = /^[a-f0-9]{64}$/
const CHAVE = /^[A-Za-z0-9_-]{8,64}$/

const objeto = (b: unknown): Record<string, unknown> => {
  if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new EntradaExclusaoInvalidaError('payload')
  return b as Record<string, unknown>
}

export function validarDocumentoId(bruto: unknown): string {
  if (typeof bruto !== 'string' || !ID.test(bruto)) throw new EntradaExclusaoInvalidaError('documento')
  return bruto
}

export function validarExcluirDocumentoInput(bruto: unknown): ExcluirDocumentoInput {
  const o = objeto(bruto)
  const documentoFisicoId = validarDocumentoId(o['documentoFisicoId'])
  const modo = o['modo']
  if (modo !== 'reimportar' && modo !== 'definitiva') throw new EntradaExclusaoInvalidaError('modo')
  if (o['confirmar'] !== true) throw new EntradaExclusaoInvalidaError('confirmar')
  if (modo === 'definitiva' && o['confirmarRemocaoDaCopia'] !== true) throw new EntradaExclusaoInvalidaError('confirmar-remocao')
  if (typeof o['chaveSolicitacao'] !== 'string' || !CHAVE.test(o['chaveSolicitacao'])) throw new EntradaExclusaoInvalidaError('chave')
  return { documentoFisicoId, modo, confirmar: true, confirmarRemocaoDaCopia: modo === 'definitiva', chaveSolicitacao: o['chaveSolicitacao'] }
}

export async function previaExclusaoDocumentoIpc(db: Kysely<Database>, documentoFisicoId: string): Promise<PreviaExclusaoDocumentoIpc> {
  const p = await previaExclusaoDocumento(db, documentoFisicoId)
  return {
    nomeArquivo: p.nomeArquivo,
    lancamentos: p.lancamentos,
    valorComprasCentavos: p.valorComprasCentavos,
    decisoesManuais: p.decisoesManuais,
    classificacoesAutomaticas: p.classificacoesAutomaticas,
    lotesAfetados: p.lotesAfetados,
    pagamentosVinculados: p.pagamentosVinculados,
    decisoesVigenciaAfetadas: p.decisoesVigenciaAfetadas,
    regrasDesativadas: p.regrasDesativadas,
    regrasComMenosEvidencia: p.regrasComMenosEvidencia,
    equivalentesDependentes: p.equivalentesDependentes.map((d) => d.nomeArquivo),
    leituraImagem: p.leituraImagem,
    temCopiaRetida: p.temCopiaRetida,
    copiaRemovivel: p.copiaRemovivel,
    bloqueio: p.bloqueio
  }
}

export interface ExecucaoExclusao {
  resultado: ResultadoExclusaoDocumentoIpc
  /** Só quando a exclusão foi aplicada e o modo pede a remoção da cópia: o main remove o arquivo cifrado depois do commit. */
  removerCopiaDe: string | null
}

export async function excluirDocumentoIpc(db: Kysely<Database>, input: ExcluirDocumentoInput): Promise<ExecucaoExclusao> {
  try {
    const r = await excluirDocumento(db, { documentoFisicoId: input.documentoFisicoId, modo: input.modo as ModoExclusao, chaveSolicitacao: input.chaveSolicitacao })
    return {
      resultado: { resultado: 'excluida', exclusaoId: r.exclusaoId, modo: r.modo, lancamentos: r.previa.lancamentos, copiaRemovida: r.removerCopia },
      removerCopiaDe: r.removerCopia ? input.documentoFisicoId : null
    }
  } catch (e) {
    if (e instanceof ExclusaoDocumentoRecusadaError) return { resultado: { resultado: 'recusada', motivo: e.motivo as Extract<ResultadoExclusaoDocumentoIpc, { resultado: 'recusada' }>['motivo'] }, removerCopiaDe: null }
    console.error('[aureon] falha ao excluir fatura.')
    return { resultado: { resultado: 'recusada', motivo: 'erro' }, removerCopiaDe: null }
  }
}

export async function listarExclusoesIpc(db: Kysely<Database>): Promise<ExclusaoDocumentoItemIpc[]> {
  return (await listarExclusoes(db)).map((e) => ({ exclusaoId: e.id, documentoFisicoId: e.documentoFisicoId, nomeArquivo: e.nomeArquivo, modo: e.modo, estado: e.estado, criadoEm: e.criadoEm, podeReverter: e.podeReverter, lancamentos: e.lancamentos }))
}

export async function reverterExclusaoIpc(db: Kysely<Database>, exclusaoId: unknown): Promise<ResultadoReversaoExclusaoIpc> {
  if (typeof exclusaoId !== 'number' || !Number.isInteger(exclusaoId) || exclusaoId < 1) return { resultado: 'recusada', motivo: 'invalido' }
  try {
    const r = await reverterExclusao(db, exclusaoId)
    return { resultado: 'revertida', restauradas: r.restauradas }
  } catch (e) {
    if (e instanceof ExclusaoDocumentoRecusadaError) return { resultado: 'recusada', motivo: e.motivo as Extract<ResultadoReversaoExclusaoIpc, { resultado: 'recusada' }>['motivo'] }
    console.error('[aureon] falha ao reverter exclusão.')
    return { resultado: 'recusada', motivo: 'erro' }
  }
}
