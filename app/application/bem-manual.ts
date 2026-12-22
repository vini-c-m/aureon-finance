import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { BemManualInvalidoError, validarChaveSolicitacaoBem, validarDadosBemManual, type DadosBemManual } from '../domain/bem-manual.js'
import {
  atualizarBem,
  ConflitoVersaoBemManualError,
  inserirBem,
  listarBens,
  obterBemPorChave,
  removerBemNoBanco,
  type BemManualLinha
} from '../persistence/repositorio-bem-manual.js'

/**
 * Bem manual — casos de uso (requisito obrigatório da 1.0). Fonte SEPARADA e declarada: nada aqui
 * toca patrimônio informado, posições, receitas ou qualquer total documental. Cadastro idempotente pela chave de solicitação;
 * edição e remoção com controle otimista de versão; remover nunca apaga (estado + histórico).
 */

export type CodigoErroBemManual = 'nao-encontrado' | 'bem-removido' | 'conflito-de-versao' | 'chave-reutilizada-com-dados-diferentes'

export class BemManualError extends Error {
  constructor(public readonly codigo: CodigoErroBemManual) {
    super(`bem manual: ${codigo}`)
  }
}

const agoraIso = () => new Date().toISOString()

function mesmosDados(l: BemManualLinha, d: DadosBemManual): boolean {
  return l.descricao === d.descricao && l.tipo === d.tipo && l.valorCentavos === d.valorCentavos && l.dataReferencia === d.dataReferencia
}

export interface CadastrarBemManualInput {
  chaveSolicitacao: unknown
  descricao: unknown
  tipo: unknown
  valorCentavos: unknown
  dataReferencia: unknown
}

export async function cadastrarBemManual(
  db: Kysely<Database>,
  entrada: CadastrarBemManualInput,
  agora: string = agoraIso()
): Promise<{ bem: BemManualLinha; reaproveitado: boolean }> {
  const chave = validarChaveSolicitacaoBem(entrada.chaveSolicitacao)
  const dados = validarDadosBemManual(entrada)
  const existente = await obterBemPorChave(db, chave)
  if (existente) {
    if (!mesmosDados(existente, dados)) throw new BemManualError('chave-reutilizada-com-dados-diferentes')
    return { bem: existente, reaproveitado: true }
  }
  await db.transaction().execute((trx) => inserirBem(trx, dados, chave, agora))
  return { bem: (await obterBemPorChave(db, chave))!, reaproveitado: false }
}

export interface EditarBemManualInput {
  chave: string
  versaoEsperada: number
  descricao?: unknown
  tipo?: unknown
  valorCentavos?: unknown
  dataReferencia?: unknown
}

/** Edita com controle de versão: só os campos informados mudam; o histórico registra cada campo alterado. */
export async function editarBemManual(db: Kysely<Database>, entrada: EditarBemManualInput, agora: string = agoraIso()): Promise<BemManualLinha> {
  const atual = await obterBemPorChave(db, entrada.chave)
  if (!atual) throw new BemManualError('nao-encontrado')
  if (atual.estado === 'removido') throw new BemManualError('bem-removido')
  const novos = validarDadosBemManual({
    descricao: entrada.descricao ?? atual.descricao,
    tipo: entrada.tipo ?? atual.tipo,
    valorCentavos: entrada.valorCentavos ?? atual.valorCentavos,
    dataReferencia: entrada.dataReferencia ?? atual.dataReferencia
  })
  try {
    await db.transaction().execute((trx) => atualizarBem(trx, atual, entrada.versaoEsperada, novos, agora))
  } catch (e) {
    if (e instanceof ConflitoVersaoBemManualError) throw new BemManualError('conflito-de-versao')
    throw e
  }
  return (await obterBemPorChave(db, entrada.chave))!
}

export async function removerBemManual(
  db: Kysely<Database>,
  entrada: { chave: string; versaoEsperada: number; motivo: string | null },
  agora: string = agoraIso()
): Promise<BemManualLinha> {
  const atual = await obterBemPorChave(db, entrada.chave)
  if (!atual) throw new BemManualError('nao-encontrado')
  if (atual.estado === 'removido') throw new BemManualError('bem-removido')
  try {
    await db.transaction().execute((trx) => removerBemNoBanco(trx, atual, entrada.versaoEsperada, entrada.motivo?.trim() === '' ? null : (entrada.motivo ?? null), agora))
  } catch (e) {
    if (e instanceof ConflitoVersaoBemManualError) throw new BemManualError('conflito-de-versao')
    throw e
  }
  return (await obterBemPorChave(db, entrada.chave))!
}

export async function listarBensManuais(db: Kysely<Database>, incluirRemovidos = true): Promise<BemManualLinha[]> {
  return listarBens(db, incluirRemovidos)
}

export { BemManualInvalidoError }
