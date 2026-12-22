import { dataIsoValida } from './receita-manual.js'

/**
 * Bem/patrimônio cadastrado manualmente ("Cadastro manual de patrimônio sem documento — imóvel, terreno
 * carro, participação em empresa"; requisito obrigatório da 1.0). Fato de origem MANUAL e DECLARADA pelo usuário (`origem: 'manual'`),
 * nunca indistinguível do documental e nunca apresentado como evidência documental.
 *
 * Fronteira de domínio (preservada): o bem declarado é uma FONTE SEPARADA — não entra no
 * "Patrimônio informado" (fonte Ativos), não vira posição observada, não é somado a nenhuma fonte documental sem regra de identidade
 * de escopo e nunca cria patrimônio consolidado. O valor é o que o usuário declarou na data de referência informada; nada é
 * estimado, corrigido, projetado nem inferido (sem cotação, sem depreciação, sem recorrência). Valor em centavos inteiros positivos.
 *
 * Este módulo é puro.
 */

export const ORIGEM_MANUAL = 'manual' as const
export type EstadoBemManual = 'ativo' | 'removido'

export class BemManualInvalidoError extends Error {
  constructor(public readonly campo: 'descricao' | 'tipo' | 'valor' | 'data' | 'chave', mensagem: string) {
    super(mensagem)
  }
}

const LIMITE_DESCRICAO = 200
const LIMITE_TIPO = 80

export interface DadosBemManual {
  descricao: string
  /** Natureza do bem em texto livre validado (ex.: Imóvel, Terreno, Veículo, Participação societária). Nunca infere classe patrimonial. */
  tipo: string
  /** Valor declarado em centavos inteiros, positivo. */
  valorCentavos: number
  /** ISO yyyy-mm-dd — a data à qual o valor declarado se refere. */
  dataReferencia: string
}

function colapsar(texto: string): string {
  return texto.normalize('NFC').replace(/\s+/g, ' ').trim()
}

/** Valida e normaliza (espaços colapsados). Nunca infere tipo, valor nem data. */
export function validarDadosBemManual(bruto: { descricao?: unknown; tipo?: unknown; valorCentavos?: unknown; dataReferencia?: unknown }): DadosBemManual {
  if (typeof bruto.descricao !== 'string' || colapsar(bruto.descricao) === '') throw new BemManualInvalidoError('descricao', 'descrição obrigatória')
  const descricao = colapsar(bruto.descricao)
  if (descricao.length > LIMITE_DESCRICAO) throw new BemManualInvalidoError('descricao', `descrição acima de ${LIMITE_DESCRICAO} caracteres`)
  if (typeof bruto.tipo !== 'string' || colapsar(bruto.tipo) === '') throw new BemManualInvalidoError('tipo', 'tipo do bem obrigatório')
  const tipo = colapsar(bruto.tipo)
  if (tipo.length > LIMITE_TIPO) throw new BemManualInvalidoError('tipo', `tipo acima de ${LIMITE_TIPO} caracteres`)
  if (typeof bruto.valorCentavos !== 'number' || !Number.isSafeInteger(bruto.valorCentavos) || bruto.valorCentavos <= 0) {
    throw new BemManualInvalidoError('valor', 'valor deve ser um inteiro positivo de centavos')
  }
  if (typeof bruto.dataReferencia !== 'string' || !dataIsoValida(bruto.dataReferencia)) {
    throw new BemManualInvalidoError('data', 'data de referência deve ser uma data ISO válida (aaaa-mm-dd)')
  }
  return { descricao, tipo, valorCentavos: bruto.valorCentavos, dataReferencia: bruto.dataReferencia }
}

export function validarChaveSolicitacaoBem(chave: unknown): string {
  if (typeof chave !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(chave)) {
    throw new BemManualInvalidoError('chave', 'chave de solicitação inválida (8–128 caracteres [A-Za-z0-9._:-])')
  }
  return chave
}

export interface BemParaResumo {
  chave: string
  valorCentavos: number
}

export interface ParticipacaoNoDeclarado {
  chave: string
  /** Participação do bem no subtotal declarado, em pontos-base (1/100 de %): inteiro, sem float. */
  pontosBase: number
}

/**
 * Subtotal DECLARADO e participação de cada bem nele — só entre bens manuais ativos. Aritmética inteira (centavos); a divisão por zero
 * não existe (sem bens → sem subtotal, `null`, nunca "0"). Nunca é um patrimônio total.
 */
export function resumirDeclarado(bens: readonly BemParaResumo[]): { subtotalCentavos: number | null; participacoes: ParticipacaoNoDeclarado[] } {
  if (bens.length === 0) return { subtotalCentavos: null, participacoes: [] }
  const subtotal = bens.reduce((s, b) => s + b.valorCentavos, 0)
  return {
    subtotalCentavos: subtotal,
    participacoes: bens.map((b) => ({ chave: b.chave, pontosBase: Math.round((b.valorCentavos * 10000) / subtotal) }))
  }
}
