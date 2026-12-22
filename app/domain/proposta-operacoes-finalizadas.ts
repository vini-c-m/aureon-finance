import type { RegistroExtraidoOperacaoFinalizada } from './registro-extraido.js'

/** Estágio 2 (em preparação, mutável) — transformação 1:1, sem Categoria/Tipo Econômico/decisão de domínio. */
export interface PropostaOperacaoFinalizada {
  documentoFisicoId: string
  ativo: string
  operacao: string
  data: string
  tipo: string
  corretora: string
  precoMedio: number | null
  quantidade: number | null
  precoLiquidacao: number | null
  precoLiquidacaoTextoDeclarado: string | null
  totalLiquidacao: number
  resultado: number
  percentualResultado: number
}

export function paraPropostaOperacaoFinalizada(registro: RegistroExtraidoOperacaoFinalizada): PropostaOperacaoFinalizada {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    ativo: registro.ativo,
    operacao: registro.operacao,
    data: registro.data,
    tipo: registro.tipo,
    corretora: registro.corretora,
    precoMedio: registro.precoMedio,
    quantidade: registro.quantidade,
    precoLiquidacao: registro.precoLiquidacao,
    precoLiquidacaoTextoDeclarado: registro.precoLiquidacaoTextoDeclarado,
    totalLiquidacao: registro.totalLiquidacao,
    resultado: registro.resultado,
    percentualResultado: registro.percentualResultado
  }
}
