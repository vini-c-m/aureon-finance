import type { ParcelaInfoSantanderFatura, RegistroExtraidoFaturaSantander } from './registro-extraido.js'
import type { NaturezaLancamentoSantanderFatura } from '../ingestion/santander-fatura/estrutura.js'

export interface LancamentoPropostoFaturaSantander {
  documentoFisicoId: string
  natureza: Exclude<NaturezaLancamentoSantanderFatura, 'pagamento'>
  titularObservado: string | null
  cartaoObservado: string | null
  produtoObservado: string | null
  dataOriginal: string
  descricao: string
  parcela: ParcelaInfoSantanderFatura | null
  valorReais: number
  valorDolares: number | null
  internacional: boolean
}

/**
 * Valor do lançamento proposto. O crédito da fatura (`credito-nao-classificado`) é gravado com valor NEGATIVO — a mesma convenção dos créditos das faturas Itaú e C6
 * : sentido ambíguo pelo contrato canônico, fora de Entradas e Saídas, nunca categoria de despesa automática. As demais naturezas mantêm o valor lido.
 */
export function valorPropostoSantander(natureza: Exclude<NaturezaLancamentoSantanderFatura, 'pagamento'>, valorReais: number): number {
  return natureza === 'credito-nao-classificado' ? -Math.abs(valorReais) : valorReais
}

/**
 * Lançamento proposto de uma linha da fatura Santander. Só o PAGAMENTO fica fora (já é preservado fora das despesas e conciliado com o extrato). O crédito entra
 * : antes era descartado, e a fatura Santander era o único emissor sem os seus créditos no banco.
 */
export function paraLancamentoPropostoFaturaSantander(
  registro: RegistroExtraidoFaturaSantander
): LancamentoPropostoFaturaSantander | null {
  if (registro.natureza === 'pagamento') return null
  return {
    documentoFisicoId: registro.documentoFisicoId,
    natureza: registro.natureza,
    titularObservado: registro.titularObservado,
    cartaoObservado: registro.cartaoObservado,
    produtoObservado: registro.produtoObservado,
    dataOriginal: registro.dataOriginal,
    descricao: registro.descricaoOriginal,
    parcela: registro.parcela,
    valorReais: valorPropostoSantander(registro.natureza, registro.valorReais),
    valorDolares: registro.valorDolares,
    internacional: registro.internacional
  }
}
