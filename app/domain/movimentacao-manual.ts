/**
 * Movimentação manual (M1 e T1). Lançamento digitado pela pessoa quando um extrato não traz uma movimentação (por exemplo
 * quando o saldo impresso não fecha). Fato de origem MANUAL, explícito e rastreável, nunca indistinguível do documental. Nunca é criada nem ajustada
 * automaticamente. Valor em centavos inteiros com sinal (negativo = saída, positivo = entrada), nunca zero.
 *
 * Coincidência (T1): lançamento de extrato da MESMA instituição (quando a manual a informa), data, valor e sentido iguais é só um AVISO de que a manual
 * "possivelmente já veio no extrato": o documental conta, a manual sai dos totais, nada é apagado, e a pessoa pode dizer "são diferentes". Este módulo é puro.
 */

export const ORIGEM_MANUAL = 'manual' as const
export const TIPO_ITEM_MANUAL = 'lancamento-manual' as const
export const TIPO_REGISTRO_MANUAL = 'movimentacao-manual' as const
export const FORMATO_MANUAL = 'manual' as const

export class MovimentacaoManualInvalidaError extends Error {
  constructor(public readonly campo: 'descricao' | 'valor' | 'data' | 'instituicao' | 'chave' | 'motivo', mensagem: string) {
    super(mensagem)
  }
}

const LIMITE_DESCRICAO = 200
const LIMITE_INSTITUICAO = 60
const PADRAO_ISO = /^(\d{4})-(\d{2})-(\d{2})$/

export interface DadosMovimentacaoManual {
  descricao: string
  /** Centavos inteiros com sinal: negativo = saída, positivo = entrada. */
  valorCentavos: number
  /** ISO yyyy-mm-dd. */
  data: string
  instituicao: string | null
}

function colapsar(texto: string): string {
  return texto.normalize('NFC').replace(/\s+/g, ' ').trim()
}

export function dataIsoValida(data: string): boolean {
  const m = PADRAO_ISO.exec(data)
  if (!m) return false
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const d = new Date(Date.UTC(ano, mes - 1, dia))
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia
}

/** Valida e normaliza (espaços colapsados). Nunca infere data, valor nem sentido. */
export function validarDadosMovimentacaoManual(bruto: { descricao?: unknown; valorCentavos?: unknown; data?: unknown; instituicao?: unknown }): DadosMovimentacaoManual {
  if (typeof bruto.descricao !== 'string' || colapsar(bruto.descricao) === '') throw new MovimentacaoManualInvalidaError('descricao', 'descrição obrigatória')
  const descricao = colapsar(bruto.descricao)
  if (descricao.length > LIMITE_DESCRICAO) throw new MovimentacaoManualInvalidaError('descricao', `descrição acima de ${LIMITE_DESCRICAO} caracteres`)
  if (typeof bruto.valorCentavos !== 'number' || !Number.isSafeInteger(bruto.valorCentavos) || bruto.valorCentavos === 0) {
    throw new MovimentacaoManualInvalidaError('valor', 'valor deve ser um inteiro de centavos diferente de zero')
  }
  if (typeof bruto.data !== 'string' || !dataIsoValida(bruto.data)) throw new MovimentacaoManualInvalidaError('data', 'data deve ser uma data ISO válida (aaaa-mm-dd)')
  let instituicao: string | null = null
  if (bruto.instituicao !== undefined && bruto.instituicao !== null) {
    if (typeof bruto.instituicao !== 'string') throw new MovimentacaoManualInvalidaError('instituicao', 'instituição inválida')
    const c = colapsar(bruto.instituicao)
    if (c.length > LIMITE_INSTITUICAO) throw new MovimentacaoManualInvalidaError('instituicao', `instituição acima de ${LIMITE_INSTITUICAO} caracteres`)
    instituicao = c === '' ? null : c
  }
  return { descricao, valorCentavos: bruto.valorCentavos, data: bruto.data, instituicao }
}

export function validarChaveSolicitacao(chave: unknown): string {
  if (typeof chave !== 'string' || chave.trim() === '' || chave.length > 120) throw new MovimentacaoManualInvalidaError('chave', 'chave de solicitação obrigatória')
  return chave.trim()
}

export function validarMotivoCancelamento(motivo: unknown): string {
  if (typeof motivo !== 'string' || colapsar(motivo) === '' || colapsar(motivo).length > 200) throw new MovimentacaoManualInvalidaError('motivo', 'motivo do cancelamento obrigatório (até 200 caracteres)')
  return colapsar(motivo)
}

export interface LancamentoDeExtratoParaCoincidir {
  entidadeId: number
  /** ISO yyyy-mm-dd. */
  data: string
  centavos: number
  /** Rótulo da instituição do extrato (ex.: 'Santander', 'C6'). */
  instituicao: string
}

/**
 * Candidatos de coincidência (T1) para uma movimentação manual: mesma data, mesmo valor com sinal (logo, mesmo sentido) e — quando a manual informa a
 * instituição — a mesma instituição (comparação sem acento/caixa). Devolve TODOS os candidatos em ordem estável; a escolha do vínculo é do chamador.
 */
export function candidatosDeCoincidencia(
  manual: { data: string; valorCentavos: number; instituicao: string | null },
  extrato: readonly LancamentoDeExtratoParaCoincidir[]
): LancamentoDeExtratoParaCoincidir[] {
  const norm = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
  return extrato
    .filter((l) => l.data === manual.data && l.centavos === manual.valorCentavos && (manual.instituicao === null || norm(l.instituicao) === norm(manual.instituicao)))
    .sort((a, b) => a.entidadeId - b.entidadeId)
}
