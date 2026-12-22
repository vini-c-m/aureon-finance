import type { RegistroExtraidoPosicaoXp } from './registro-extraido.js'

/** Estágio 2 (em preparação, mutável) — transformação 1:1, sem Categoria/Tipo Econômico/decisão de domínio. */
export interface PosicaoPropostaXp {
  documentoFisicoId: string
  dataPosicao: string
  numeroConta: string
  titularObservado: string
  classeAtivo: string
  nomeAtivo: string
  valorPosicao: number
  percentualAlocacao: number
  rentabilidadeLiquida: number | null
  rentabilidadeBruta: number | null
  valorAplicado: number | null
  valorLiquido: number | null
}

export function paraPosicaoPropostaXp(registro: RegistroExtraidoPosicaoXp): PosicaoPropostaXp {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    dataPosicao: registro.dataPosicao,
    numeroConta: registro.numeroConta,
    titularObservado: registro.titularObservado,
    classeAtivo: registro.classeAtivo,
    nomeAtivo: registro.nomeAtivo,
    valorPosicao: registro.valorPosicao,
    percentualAlocacao: registro.percentualAlocacao,
    rentabilidadeLiquida: registro.rentabilidadeLiquida,
    rentabilidadeBruta: registro.rentabilidadeBruta,
    valorAplicado: registro.valorAplicado,
    valorLiquido: registro.valorLiquido
  }
}
