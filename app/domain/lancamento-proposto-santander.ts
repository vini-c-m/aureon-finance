import type { RegistroExtraidoContaCorrenteSantander } from './registro-extraido.js'

/** Estágio 2 (transformação 1:1, sem Categoria/Tipo Econômico/decisão de domínio) — Santander extrato de conta corrente. */
export interface LancamentoPropostoSantander {
  documentoFisicoId: string
  data: string
  descricaoLancamento: string
  complemento: string | null
  valor: number
}

export function paraLancamentoPropostoSantander(registro: RegistroExtraidoContaCorrenteSantander): LancamentoPropostoSantander {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    data: registro.dataLancamento,
    descricaoLancamento: registro.descricaoLancamento,
    complemento: registro.complemento,
    valor: registro.valorNormalizado
  }
}
