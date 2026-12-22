import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { MovimentacaoManualInvalidaError } from '../domain/movimentacao-manual.js'
import {
  cadastrarMovimentacaoManual,
  cancelarMovimentacaoManual,
  editarMovimentacaoManual,
  listarMovimentacoesManuais,
  marcarSaoDiferentes,
  MovimentacaoManualError,
  type MovimentacaoManualAvaliada
} from './movimentacao-manual.js'
import { parseValorInformado } from './receita-manual-ipc.js'
import type {
  CadastrarMovimentacaoManualIpcInput,
  CancelarMovimentacaoManualIpcInput,
  EditarMovimentacaoManualIpcInput,
  MovimentacaoManualIpc,
  ResultadoMovimentacaoManualIpc,
  SaoDiferentesMovimentacaoManualIpcInput
} from './ipc-contract.js'

/**
 * Movimentação manual — fronteira de IPC (M1/T1). Nenhum id interno sai daqui: a movimentação é referenciada pela `chave` opaca gerada
 * no cadastro. Dinheiro sai como texto decimal exato (sem sinal: o sentido vem em `sentido`) e entra como texto + sentido (o renderer não calcula nem infere sinal).
 */

function paraIpc({ linha, possivelmenteJaVeioNoExtrato }: MovimentacaoManualAvaliada): MovimentacaoManualIpc {
  return {
    chave: linha.chave,
    data: linha.data,
    descricao: linha.descricao,
    valor: formatarDinheiro({ centavos: Math.abs(linha.valorCentavos) }),
    sentido: linha.valorCentavos < 0 ? 'saida' : 'entrada',
    instituicao: linha.instituicao,
    estado: linha.estado,
    possivelmenteJaVeioNoExtrato,
    versao: linha.versao,
    ...(linha.cancelamentoMotivo !== null ? { cancelamentoMotivo: linha.cancelamentoMotivo } : {})
  }
}

function falha(erro: unknown): ResultadoMovimentacaoManualIpc {
  if (erro instanceof MovimentacaoManualInvalidaError) return { ok: false, motivo: 'campo-invalido', campo: erro.campo }
  if (erro instanceof MovimentacaoManualError) {
    if (erro.codigo === 'conflito-versao') return { ok: false, motivo: 'versao-antiga' }
    if (erro.codigo === 'nao-encontrada') return { ok: false, motivo: 'nao-encontrada' }
    if (erro.codigo === 'ja-cancelada') return { ok: false, motivo: 'ja-cancelada' }
    return { ok: false, motivo: 'sem-coincidencia' }
  }
  console.error('[aureon] falha inesperada na movimentação manual:', erro instanceof Error ? erro.name : 'erro')
  return { ok: false, motivo: 'erro' }
}

/** Valor digitado + sentido → centavos com sinal (negativo = saída). O sentido é sempre escolhido pela pessoa; nunca inferido. */
function centavosComSinal(valor: string, sentido: unknown): number {
  let centavos: number
  try {
    centavos = parseValorInformado(valor)
  } catch {
    throw new MovimentacaoManualInvalidaError('valor', 'valor inválido')
  }
  if (sentido !== 'entrada' && sentido !== 'saida') throw new MovimentacaoManualInvalidaError('valor', 'informe se é entrada ou saída')
  return sentido === 'saida' ? -centavos : centavos
}

export async function listarMovimentacoesManuaisIpc(db: Kysely<Database>, periodo: { ano: number; mes: number } | null): Promise<MovimentacaoManualIpc[]> {
  const todas = await listarMovimentacoesManuais(db, false)
  const doMes = periodo === null ? todas : todas.filter((m) => m.linha.data.startsWith(`${periodo.ano}-${String(periodo.mes).padStart(2, '0')}`))
  return doMes.map(paraIpc)
}

export async function cadastrarMovimentacaoManualIpc(db: Kysely<Database>, input: CadastrarMovimentacaoManualIpcInput): Promise<ResultadoMovimentacaoManualIpc> {
  try {
    const r = await cadastrarMovimentacaoManual(db, {
      chave: input.chave,
      descricao: input.descricao,
      valorCentavos: centavosComSinal(input.valor, input.sentido),
      data: input.data,
      instituicao: input.instituicao ?? null,
      documentoOrigemId: input.documentoOrigemId ?? null
    })
    return { ok: true, movimentacao: paraIpc(r.avaliada), ...(r.reaproveitada ? { reaproveitada: true } : {}) }
  } catch (erro) {
    return falha(erro)
  }
}

export async function editarMovimentacaoManualIpc(db: Kysely<Database>, input: EditarMovimentacaoManualIpcInput): Promise<ResultadoMovimentacaoManualIpc> {
  try {
    const r = await editarMovimentacaoManual(db, {
      chave: input.chave,
      versao: input.versaoEsperada,
      chaveNova: input.chaveNova,
      descricao: input.descricao,
      valorCentavos: centavosComSinal(input.valor, input.sentido),
      data: input.data,
      instituicao: input.instituicao ?? null
    })
    return { ok: true, movimentacao: paraIpc(r) }
  } catch (erro) {
    return falha(erro)
  }
}

export async function cancelarMovimentacaoManualIpc(db: Kysely<Database>, input: CancelarMovimentacaoManualIpcInput): Promise<ResultadoMovimentacaoManualIpc> {
  try {
    return { ok: true, movimentacao: paraIpc(await cancelarMovimentacaoManual(db, { chave: input.chave, versao: input.versaoEsperada, motivo: input.motivo })) }
  } catch (erro) {
    return falha(erro)
  }
}

export async function saoDiferentesMovimentacaoManualIpc(db: Kysely<Database>, input: SaoDiferentesMovimentacaoManualIpcInput): Promise<ResultadoMovimentacaoManualIpc> {
  try {
    return { ok: true, movimentacao: paraIpc(await marcarSaoDiferentes(db, { chave: input.chave, versao: input.versaoEsperada })) }
  } catch (erro) {
    return falha(erro)
  }
}

// ---------------------------------------------------------------------------- validação de fronteira (IPC)

const texto = (v: unknown) => (typeof v === 'string' ? v : '')
const versao = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : -1)
const PADRAO_DOCUMENTO = /^[0-9a-f]{64}$/

export function validarCadastrarMovimentacaoInput(bruto: unknown): CadastrarMovimentacaoManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  const doc = texto(b['documentoOrigemId'])
  return {
    chave: texto(b['chave']),
    descricao: texto(b['descricao']),
    valor: texto(b['valor']),
    sentido: texto(b['sentido']) as 'entrada' | 'saida',
    data: texto(b['data']),
    instituicao: b['instituicao'] === null || b['instituicao'] === undefined ? null : texto(b['instituicao']),
    documentoOrigemId: PADRAO_DOCUMENTO.test(doc) ? doc : null
  }
}

export function validarEditarMovimentacaoInput(bruto: unknown): EditarMovimentacaoManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return {
    chave: texto(b['chave']),
    versaoEsperada: versao(b['versaoEsperada']),
    chaveNova: texto(b['chaveNova']),
    descricao: texto(b['descricao']),
    valor: texto(b['valor']),
    sentido: texto(b['sentido']) as 'entrada' | 'saida',
    data: texto(b['data']),
    instituicao: b['instituicao'] === null || b['instituicao'] === undefined ? null : texto(b['instituicao'])
  }
}

export function validarCancelarMovimentacaoInput(bruto: unknown): CancelarMovimentacaoManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return { chave: texto(b['chave']), versaoEsperada: versao(b['versaoEsperada']), motivo: texto(b['motivo']) }
}

export function validarSaoDiferentesInput(bruto: unknown): SaoDiferentesMovimentacaoManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return { chave: texto(b['chave']), versaoEsperada: versao(b['versaoEsperada']) }
}
