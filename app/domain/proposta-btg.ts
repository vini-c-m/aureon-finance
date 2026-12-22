import type {
  RegistroExtraidoPosicaoBtgAcoes,
  RegistroExtraidoPosicaoBtgFundos,
  RegistroExtraidoPosicaoBtgRendaFixa,
  RegistroExtraidoReceitaBtgTransito,
  TipoProventoBtg
} from './registro-extraido.js'

/**
 * Estágio 2 do pipeline
 * em preparação, mutável, por domínio. Autorizado nesta F1-C só na forma
 * mínima determinística — sem Categoria, Tipo Econômico, Titular ou
 * qualquer decisão de domínio. A transformação de RegistroExtraido para
 * Proposta aqui é 1:1 e não descarta nem infere nenhum campo.
 */
export interface PosicaoPropostaAcaoBtg {
  documentoFisicoId: string
  classeAtivo: string
  dataReferencia: string | null
  codigoAtivo: string
  nomeAtivo: string
  quantidade: number
  precoFechamento: number
  precoMedio: number | null
  saldoBruto: number
}

export interface ReceitaPropostaBtg {
  documentoFisicoId: string
  descricao: string
  tipoProvento: TipoProventoBtg
  dataLiquidacao: string | null
  valor: number
}

export function paraPosicaoProposta(registro: RegistroExtraidoPosicaoBtgAcoes): PosicaoPropostaAcaoBtg {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    classeAtivo: registro.classeAtivo,
    dataReferencia: registro.dataReferencia,
    codigoAtivo: registro.codigoAtivo,
    nomeAtivo: registro.nomeAtivo,
    quantidade: registro.quantidade,
    precoFechamento: registro.precoFechamento,
    precoMedio: registro.precoMedio,
    saldoBruto: registro.saldoBruto
  }
}

export function paraReceitaProposta(registro: RegistroExtraidoReceitaBtgTransito): ReceitaPropostaBtg {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    descricao: registro.descricao,
    tipoProvento: registro.tipoProvento,
    dataLiquidacao: registro.dataLiquidacao,
    valor: registro.valor
  }
}

/** Fase 3 — BTG Renda Fixa. 1:1 com o RegistroExtraido, mesmo princípio das demais Propostas BTG. */
export interface PosicaoPropostaRendaFixaBtg {
  documentoFisicoId: string
  classeAtivo: string
  dataReferencia: string | null
  nomeAtivo: string
  codigoAtivo: string
  dataEmissao: string
  dataVencimento: string
  liquidez: string
  diasCarenciaLiquidez: number | null
  dataInicialLiquidez: string | null
  taxa: string
  quantidade: number
  preco: number
  saldoBruto: number
}

export function paraPosicaoPropostaRendaFixa(registro: RegistroExtraidoPosicaoBtgRendaFixa): PosicaoPropostaRendaFixaBtg {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    classeAtivo: registro.classeAtivo,
    dataReferencia: registro.dataReferencia,
    nomeAtivo: registro.nomeAtivo,
    codigoAtivo: registro.codigoAtivo,
    dataEmissao: registro.dataEmissao,
    dataVencimento: registro.dataVencimento,
    liquidez: registro.liquidez,
    diasCarenciaLiquidez: registro.diasCarenciaLiquidez,
    dataInicialLiquidez: registro.dataInicialLiquidez,
    taxa: registro.taxa,
    quantidade: registro.quantidade,
    preco: registro.preco,
    saldoBruto: registro.saldoBruto
  }
}

/** Fase 3 — BTG Fundos. 1:1 com o RegistroExtraido, mesmo princípio das demais Propostas BTG. */
export interface PosicaoPropostaFundosBtg {
  documentoFisicoId: string
  nomeAtivo: string
  dataReferencia: string
  saldoLiquidoAnterior: number | null
  quantidadeCotas: number
  cotacaoAtual: number
  saldoBruto: number
  provisaoIr: number | null
  provisaoIof: number | null
  saldoLiquido: number
  variacaoNominal: number
}

export function paraPosicaoPropostaFundos(registro: RegistroExtraidoPosicaoBtgFundos): PosicaoPropostaFundosBtg {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    nomeAtivo: registro.nomeAtivo,
    dataReferencia: registro.dataReferencia,
    saldoLiquidoAnterior: registro.saldoLiquidoAnterior,
    quantidadeCotas: registro.quantidadeCotas,
    cotacaoAtual: registro.cotacaoAtual,
    saldoBruto: registro.saldoBruto,
    provisaoIr: registro.provisaoIr,
    provisaoIof: registro.provisaoIof,
    saldoLiquido: registro.saldoLiquido,
    variacaoNominal: registro.variacaoNominal
  }
}
