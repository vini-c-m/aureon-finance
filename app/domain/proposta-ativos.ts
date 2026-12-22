import type { RegistroExtraidoAtivo } from './registro-extraido.js'

/** Estágio 2 (em preparação, mutável) — transformação 1:1, sem Categoria/Tipo Econômico/decisão de domínio. */
export interface PosicaoPropostaAtivo {
  documentoFisicoId: string
  ativo: string
  quantidade: number | null
  precoMedio: number | null
  precoAquisicao: number | null
  operacao: string | null
  corretora: string | null
  opcao: string | null
  valorInvestido: number
  precoAtual: number | null
  valorAtual: number
  ganho: number
  percentualGanho: number
  setor: string
}

export function paraPosicaoPropostaAtivo(registro: RegistroExtraidoAtivo): PosicaoPropostaAtivo {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    ativo: registro.ativo,
    quantidade: registro.quantidade,
    precoMedio: registro.precoMedio,
    precoAquisicao: registro.precoAquisicao,
    operacao: registro.operacao,
    corretora: registro.corretora,
    opcao: registro.opcao,
    valorInvestido: registro.valorInvestido,
    precoAtual: registro.precoAtual,
    valorAtual: registro.valorAtual,
    ganho: registro.ganho,
    percentualGanho: registro.percentualGanho,
    setor: registro.setor
  }
}
