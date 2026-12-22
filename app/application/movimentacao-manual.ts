import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  candidatosDeCoincidencia,
  validarChaveSolicitacao,
  validarDadosMovimentacaoManual,
  validarMotivoCancelamento,
  type DadosMovimentacaoManual
} from '../domain/movimentacao-manual.js'
import {
  cancelarNoBanco,
  contaDoDocumentoOrigem,
  ConflitoVersaoMovimentacaoManualError,
  decidirSaoDiferentes,
  entidadeAindaVigente,
  entidadeIdDoItem,
  gravarCadeiaDaManual,
  itemsDaCadeiaDaManual,
  lancamentosDeExtratoDaData,
  liberarCoincidencia,
  listarHistorico,
  listarMovimentacoes,
  marcarCoincidencia,
  obterPorChave,
  obterPorId,
  vincularEntidade,
  type MovimentacaoManualLinha
} from '../persistence/repositorio-movimentacao-manual.js'
import { confirmarItemEReavaliar } from './confirmar-item.js'

/**
 * Movimentação manual (M1/T1). Cadastro explícito, nunca automático: a pessoa informa data, valor com sentido e descrição, e o lançamento
 * entra na cadeia normal (registro → item → lançamento), logo conta no mês e é classificável como qualquer transação. A reapresentação do mesmo pedido (mesma chave)
 * devolve o que já existe. Se um extrato (agora ou depois) trouxer lançamento de mesma instituição/conta, data, valor e sentido, a manual vira "possivelmente já veio no
 * extrato" e sai dos totais (o documental conta); "são diferentes" a reinclui. Nada é apagado.
 */

export type CodigoErroMovimentacaoManual = 'nao-encontrada' | 'conflito-versao' | 'ja-cancelada' | 'sem-coincidencia'

export class MovimentacaoManualError extends Error {
  constructor(public readonly codigo: CodigoErroMovimentacaoManual) {
    super(codigo)
  }
}

export interface MovimentacaoManualAvaliada {
  linha: MovimentacaoManualLinha
  /** `true` quando há coincidência com extrato ainda sem decisão: a manual está fora dos totais. */
  possivelmenteJaVeioNoExtrato: boolean
}

const INSTITUICAO_POR_ORIGEM: Readonly<Record<string, string>> = { 'lancamento-santander': 'Santander', 'lancamento-c6': 'C6', 'lancamento-banco-a': 'Banco' }

function avaliar(linha: MovimentacaoManualLinha): MovimentacaoManualAvaliada {
  return { linha, possivelmenteJaVeioNoExtrato: linha.estado === 'ativa' && linha.coincidenciaEntidadeId !== null && linha.coincidenciaDecisao === null }
}

export interface CadastrarMovimentacaoManualInput {
  descricao: unknown
  valorCentavos: unknown
  data: unknown
  instituicao?: unknown
  chave: unknown
  /** Documento (extrato) de onde veio o aviso de divergência — só vínculo de rastreio e âncora da conta; nunca altera o documento. */
  documentoOrigemId?: string | null
}

async function criar(db: Kysely<Database>, dados: DadosMovimentacaoManual, chave: string, documentoOrigemId: string | null, substituiId: number | null): Promise<MovimentacaoManualLinha> {
  const agora = new Date().toISOString()
  const { movimentacaoId, itemPropostoId } = await gravarCadeiaDaManual(db, dados, chave, { documentoOrigemId, substituiId }, agora)
  await confirmarItemEReavaliar(db, { itemPropostoId })
  const entidadeId = await entidadeIdDoItem(db, itemPropostoId)
  if (entidadeId !== null) await vincularEntidade(db, movimentacaoId, entidadeId, agora)
  await reavaliarCoincidenciasManuais(db)
  const linha = await obterPorId(db, movimentacaoId)
  if (!linha) throw new MovimentacaoManualError('nao-encontrada')
  return linha
}

export async function cadastrarMovimentacaoManual(db: Kysely<Database>, input: CadastrarMovimentacaoManualInput): Promise<{ avaliada: MovimentacaoManualAvaliada; reaproveitada: boolean }> {
  const chave = validarChaveSolicitacao(input.chave)
  const existente = await obterPorChave(db, chave)
  if (existente) {
    await completarSeIncompleta(db, existente)
    return { avaliada: avaliar((await obterPorId(db, existente.id)) ?? existente), reaproveitada: true }
  }
  const dados = validarDadosMovimentacaoManual({ descricao: input.descricao, valorCentavos: input.valorCentavos, data: input.data, instituicao: input.instituicao })
  const linha = await criar(db, dados, chave, input.documentoOrigemId ?? null, null)
  return { avaliada: avaliar(linha), reaproveitada: false }
}

/** Retomada de um cadastro interrompido entre a gravação da cadeia e a promoção (mesma chave): completa sem duplicar. */
async function completarSeIncompleta(db: Kysely<Database>, linha: MovimentacaoManualLinha): Promise<void> {
  if (linha.entidadeId !== null) return
  const item = await itemsDaCadeiaDaManual(db, linha.chave)
  if (item === null) return
  await confirmarItemEReavaliar(db, { itemPropostoId: item })
  const entidadeId = await entidadeIdDoItem(db, item)
  if (entidadeId !== null) await vincularEntidade(db, linha.id, entidadeId, new Date().toISOString())
  await reavaliarCoincidenciasManuais(db)
}

export async function cancelarMovimentacaoManual(db: Kysely<Database>, input: { chave: unknown; versao: number; motivo: unknown }): Promise<MovimentacaoManualAvaliada> {
  const motivo = validarMotivoCancelamento(input.motivo)
  const atual = await obterPorChave(db, validarChaveSolicitacao(input.chave))
  if (!atual) throw new MovimentacaoManualError('nao-encontrada')
  if (atual.estado === 'cancelada') throw new MovimentacaoManualError('ja-cancelada')
  try {
    await cancelarNoBanco(db, atual, input.versao, motivo, new Date().toISOString())
  } catch (erro) {
    if (erro instanceof ConflitoVersaoMovimentacaoManualError) throw new MovimentacaoManualError('conflito-versao')
    throw erro
  }
  return avaliar((await obterPorId(db, atual.id)) ?? atual)
}

/**
 * Editar = cancelar a anterior (motivo "editada") e registrar a nova ligada a ela: o lançamento definitivo nunca é reescrito, e o histórico mostra a troca.
 * `chaveNova` é a chave de idempotência da nova movimentação.
 */
export async function editarMovimentacaoManual(
  db: Kysely<Database>,
  input: { chave: unknown; versao: number; chaveNova: unknown; descricao: unknown; valorCentavos: unknown; data: unknown; instituicao?: unknown }
): Promise<MovimentacaoManualAvaliada> {
  const chaveNova = validarChaveSolicitacao(input.chaveNova)
  const ja = await obterPorChave(db, chaveNova)
  if (ja) return avaliar(ja)
  const dados = validarDadosMovimentacaoManual({ descricao: input.descricao, valorCentavos: input.valorCentavos, data: input.data, instituicao: input.instituicao })
  const atual = await obterPorChave(db, validarChaveSolicitacao(input.chave))
  if (!atual) throw new MovimentacaoManualError('nao-encontrada')
  if (atual.estado === 'cancelada') throw new MovimentacaoManualError('ja-cancelada')
  try {
    await cancelarNoBanco(db, atual, input.versao, 'editada', new Date().toISOString())
  } catch (erro) {
    if (erro instanceof ConflitoVersaoMovimentacaoManualError) throw new MovimentacaoManualError('conflito-versao')
    throw erro
  }
  return avaliar(await criar(db, dados, chaveNova, atual.documentoOrigemId, atual.id))
}

export async function marcarSaoDiferentes(db: Kysely<Database>, input: { chave: unknown; versao: number }): Promise<MovimentacaoManualAvaliada> {
  const atual = await obterPorChave(db, validarChaveSolicitacao(input.chave))
  if (!atual) throw new MovimentacaoManualError('nao-encontrada')
  if (atual.estado === 'cancelada') throw new MovimentacaoManualError('ja-cancelada')
  if (atual.coincidenciaEntidadeId === null) throw new MovimentacaoManualError('sem-coincidencia')
  try {
    await decidirSaoDiferentes(db, atual, input.versao, new Date().toISOString())
  } catch (erro) {
    if (erro instanceof ConflitoVersaoMovimentacaoManualError) throw new MovimentacaoManualError('conflito-versao')
    throw erro
  }
  return avaliar((await obterPorId(db, atual.id)) ?? atual)
}

export async function listarMovimentacoesManuais(db: Kysely<Database>, incluirCanceladas = false): Promise<MovimentacaoManualAvaliada[]> {
  return (await listarMovimentacoes(db, incluirCanceladas)).map(avaliar)
}

export async function historicoMovimentacaoManual(db: Kysely<Database>, chave: string) {
  const linha = await obterPorChave(db, chave)
  return linha ? listarHistorico(db, linha.id) : []
}

/**
 * T1: reavalia a coincidência de cada manual ativa sem decisão. Marca as que agora têm lançamento de extrato igual (mesma instituição/conta, data, valor e sentido) e
 * libera as que perderam o candidato (documento excluído). Idempotente; "são diferentes" nunca é reavaliada. Chamada após cada promoção e a cada cadastro.
 */
export async function reavaliarCoincidenciasManuais(db: Kysely<Database>): Promise<void> {
  const ativas = (await listarMovimentacoes(db, false)).filter((l) => l.coincidenciaDecisao === null)
  const agora = new Date().toISOString()
  const jaCasadas = new Set((await listarMovimentacoes(db, false)).flatMap((l) => (l.coincidenciaEntidadeId !== null && l.coincidenciaDecisao === null ? [l.coincidenciaEntidadeId] : [])))
  for (const manual of ativas) {
    if (manual.coincidenciaEntidadeId !== null) {
      if (!(await entidadeAindaVigente(db, manual.coincidenciaEntidadeId))) await liberarCoincidencia(db, manual, agora)
      continue
    }
    const contaManual = await contaDoDocumentoOrigem(db, manual.documentoOrigemId)
    const doDia = await lancamentosDeExtratoDaData(db, manual.data)
    const candidatos = candidatosDeCoincidencia(
      manual,
      doDia
        .filter((l) => !jaCasadas.has(l.entidadeId) && (contaManual === null || l.contaId === null || l.contaId === contaManual))
        .map((l) => ({ entidadeId: l.entidadeId, data: manual.data, centavos: l.centavos, instituicao: INSTITUICAO_POR_ORIGEM[l.origemTipo] ?? 'Extrato' }))
    )
    if (candidatos.length > 0) {
      await marcarCoincidencia(db, manual, candidatos[0]!.entidadeId, agora)
      jaCasadas.add(candidatos[0]!.entidadeId) // um lançamento de extrato explica no máximo UMA manual
    }
  }
}
