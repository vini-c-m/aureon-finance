import { normalizarPalavraChave } from './taxonomia.js'

/**
 * Compras para TERCEIROS — domínio puro. Uma compra do cartão que a pessoa fez para outra (ex.: R$ 200 → "João") continua na fatura e na
 * conciliação, mas sai das despesas PESSOAIS. Isto é um TRATAMENTO financeiro (`TipoEconomico = 'CompraTerceiros'`), independente da categoria.
 *
 * Aprendizado (decisão do usuário): ao decidir, a pessoa escolhe entre "só esta compra" e "ensinar o padrão". O padrão é ESPECÍFICO — descrição do
 * estabelecimento SOZINHA nunca basta: a identidade inclui a origem do documento, o cartão/portador (quando o documento o traz) e, para compra parcelada,
 * o plano de parcelas (total e valor da parcela). Assim as parcelas da MESMA compra compartilham o tratamento e uma compra própria no mesmo
 * estabelecimento, em outro cartão, não é capturada. Sem identificação segura, o aprendizado não é oferecido (só "esta compra").
 */
export const TAMANHO_MAXIMO_NOME_TERCEIRO = 60
const ORIGENS_FATURA = ['lancamento-fatura-c6', 'lancamento-fatura-itau', 'lancamento-fatura-santander'] as const
const CONTROLE = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]')

export class NomeTerceiroInvalidoError extends Error {
  constructor(readonly motivo: 'vazio' | 'longo' | 'caractere-invalido') {
    super(motivo)
  }
}

/** Nome do terceiro: NFC, espaços colapsados, sem caractere de controle. Obrigatório quando o tratamento é "Compra de terceiros". */
export function normalizarNomeTerceiro(valor: unknown): string {
  if (typeof valor !== 'string') throw new NomeTerceiroInvalidoError('vazio')
  if (CONTROLE.test(valor)) throw new NomeTerceiroInvalidoError('caractere-invalido')
  const nome = valor.normalize('NFC').replace(/\s+/g, ' ').trim()
  if (nome === '') throw new NomeTerceiroInvalidoError('vazio')
  if ([...nome].length > TAMANHO_MAXIMO_NOME_TERCEIRO) throw new NomeTerceiroInvalidoError('longo')
  return nome
}

/** Compra para terceiros só existe em fatura de cartão (é compra do cartão); extrato e investimentos ficam de fora. */
export function origemAceitaTerceiros(origemTipo: string): boolean {
  return (ORIGENS_FATURA as readonly string[]).includes(origemTipo)
}

/** Remove marcadores de parcela do texto ("03/10", "PARC 2 DE 5", "(1/3)") — a identidade da compra não muda de uma parcela para outra. */
export function descricaoSemParcela(descricao: string): string {
  return normalizarPalavraChave(
    descricao
      .replace(/\(?\s*\b\d{1,2}\s*\/\s*\d{1,2}\b\s*\)?/g, ' ')
      .replace(/\bparc(?:ela)?\.?\s*\d{1,2}\s*(?:de|\/)\s*\d{1,2}\b/gi, ' ')
  )
}

export interface DadosIdentidadeTerceiros {
  origemTipo: string
  descricao: string
  /** Cartão (Santander) ou portador (Itaú) observado no documento; `null` onde o formato não o traz (C6). */
  cartaoOuPortador: string | null
  parcela: { atual: number; total: number } | null
  centavos: number
}

export type ResultadoIdentidadeTerceiros =
  | { segura: true; chave: string; parcelada: boolean }
  | { segura: false; motivo: 'origem' | 'texto-vazio' | 'sem-cartao-nem-parcelas' }

const ultimosDigitos = (v: string): string => {
  const d = v.replace(/\D/g, '')
  return d.length >= 4 ? d.slice(-4) : normalizarPalavraChave(v)
}

/**
 * Identidade SEGURA da compra para o aprendizado — ou o motivo de não haver. Parcelada: descrição + plano (total, valor da parcela) [+ cartão se houver].
 * Não parcelada: exige cartão/portador (descrição igual, isolada, nunca basta). Valor e data só entram no plano de parcelas.
 */
export function identidadeTerceiros(d: DadosIdentidadeTerceiros): ResultadoIdentidadeTerceiros {
  if (!origemAceitaTerceiros(d.origemTipo)) return { segura: false, motivo: 'origem' }
  const texto = descricaoSemParcela(d.descricao)
  if (texto === '') return { segura: false, motivo: 'texto-vazio' }
  const cartao = d.cartaoOuPortador !== null && d.cartaoOuPortador.trim() !== '' ? ultimosDigitos(d.cartaoOuPortador) : null
  const parcelada = d.parcela !== null && d.parcela.total >= 2
  if (!parcelada && cartao === null) return { segura: false, motivo: 'sem-cartao-nem-parcelas' }
  const plano = parcelada ? `p${d.parcela!.total}:${Math.abs(d.centavos)}` : 'u'
  return { segura: true, parcelada, chave: [d.origemTipo, texto, cartao ?? '-', plano].join('|') }
}

/** Extrai os dados de identidade do payload de uma compra de fatura (os três formatos). Nunca inventa o que o documento não traz. */
export function dadosIdentidadeDoPayload(origemTipo: string, payload: Record<string, unknown>, centavos: number): DadosIdentidadeTerceiros {
  const descricao = String(payload['descricao'] ?? '')
  const cartaoOuPortador =
    typeof payload['cartaoObservado'] === 'string' && payload['cartaoObservado'] !== ''
      ? (payload['cartaoObservado'] as string)
      : typeof payload['portadorObservado'] === 'string' && payload['portadorObservado'] !== ''
        ? (payload['portadorObservado'] as string)
        : null
  const p = payload['parcela'] as Record<string, unknown> | null | undefined
  let parcela: { atual: number; total: number } | null = null
  if (p && typeof p === 'object') {
    const atual = Number(p['parcelaAtual'])
    const total = Number(p['totalParcelas'])
    if (Number.isInteger(atual) && Number.isInteger(total) && total >= 2 && atual >= 1 && atual <= total) parcela = { atual, total }
  }
  return { origemTipo, descricao, cartaoOuPortador, parcela, centavos }
}
