import type { ParcelaInfoC6, RegistroExtraidoFaturaC6 } from './registro-extraido.js'

/**
 * Estágio 2 do pipeline
 * para a capacidade "fatura de cartão C6" — deliberadamente separado de
 * `LancamentoPropostoC6` (extrato de conta): a origem CARTÃO carrega
 * conceitos que não existem no extrato (parcelamento, categoria do
 * emissor, operação internacional) e não deve ser forçada num contrato
 * genérico só por conveniência (F1-E §5/§11).
 *
 * Autorizado só na forma mínima determinística — sem Categoria Aureon,
 * Tipo Econômico, conciliação, titularidade, recorrência ou projeção de
 * parcelas futuras. `finalCartao` e `cotacaoReais` não são carregados
 * adiante — evidência de cartão fica só em RegistroExtraido.
 */
export interface LancamentoPropostoFaturaC6 {
  documentoFisicoId: string
  data: string
  descricao: string
  categoriaEmissor: string | null
  parcela: ParcelaInfoC6
  valorReais: number
  sinalValor: 'Positivo' | 'Negativo'
  internacional: boolean
  valorDolares: number
}

export function paraLancamentoPropostoFatura(registro: RegistroExtraidoFaturaC6): LancamentoPropostoFaturaC6 {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    data: registro.dataCompra,
    descricao: registro.descricao,
    categoriaEmissor: registro.categoriaEmissor,
    parcela: registro.parcela,
    valorReais: registro.valorReais,
    sinalValor: registro.sinalValor,
    internacional: registro.internacional,
    valorDolares: registro.valorDolares
  }
}
