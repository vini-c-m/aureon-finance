import type { ParcelaInfoItau, RegistroExtraidoFaturaItau, SecaoLancamentoFaturaItau } from './registro-extraido.js'

/**
 * Estágio 2 do pipeline
 * para a capacidade "fatura de cartão Itaú" — só para lançamentos
 * CORRENTES. Parcelas futuras (`ParcelaFuturaExtraida`) NUNCA
 * viram `LancamentoPropostoFaturaItau` — não há função de transformação
 * para elas nesta fatia, deliberadamente.
 *
 * Sem Categoria Aureon, Tipo Econômico, titularidade, conciliação,
 * recorrência ou aprendizado. `portadorObservado` é preservado como
 * evidência documental, não como titularidade resolvida.
 */
export interface LancamentoPropostoFaturaItau {
  documentoFisicoId: string
  portadorObservado: string | null
  data: string
  descricao: string
  valorReais: number
  parcela: ParcelaInfoItau | null
  secao: SecaoLancamentoFaturaItau
}

export function paraLancamentoPropostoFaturaItau(
  registro: RegistroExtraidoFaturaItau
): LancamentoPropostoFaturaItau {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    portadorObservado: registro.portadorObservado,
    data: registro.dataBruta,
    descricao: registro.estabelecimento,
    valorReais: registro.valorReais,
    parcela: registro.parcela,
    secao: registro.secao
  }
}
