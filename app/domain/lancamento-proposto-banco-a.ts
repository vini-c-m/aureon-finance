import type { RegistroExtraidoContaCorrenteBancoA } from './registro-extraido.js'

/**
 * Estágio 2 do pipeline
 * para o extrato de conta corrente Banco A — fechando o gap identificado
 * na F2-A: era o único formato sem uma Proposta própria (F1-B contava
 * RegistroExtraido diretamente). Transformação 1:1 pura, mesmo padrão dos
 * demais formatos — sem Categoria, Tipo Econômico, Titular ou qualquer
 * inferência nova.
 */
export interface LancamentoPropostoBancoA {
  documentoFisicoId: string
  data: string
  descricaoLancamento: string
  detalheLancamento: string | null
  identificadorDocumentoBanco: string | null
  valor: number
  direcaoDeclarada: 'Entrada' | 'Saida' | null
}

export function paraLancamentoPropostoBancoA(
  registro: RegistroExtraidoContaCorrenteBancoA
): LancamentoPropostoBancoA {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    data: registro.dataLancamento,
    descricaoLancamento: registro.descricaoLancamento,
    detalheLancamento: registro.detalheLancamento,
    identificadorDocumentoBanco: registro.identificadorDocumentoBanco,
    valor: registro.valorNormalizado,
    direcaoDeclarada: registro.direcaoDeclarada
  }
}
