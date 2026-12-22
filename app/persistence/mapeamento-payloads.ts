import type {
  RegistroExtraidoContaCorrenteBancoA,
  RegistroExtraidoPosicaoBtgAcoes,
  RegistroExtraidoPosicaoBtgFundos,
  RegistroExtraidoPosicaoBtgPrevidencia,
  RegistroExtraidoPosicaoBtgOpcoes,
  RegistroExtraidoBtgSumarioCompleto,
  RegistroExtraidoBtgTransitoLancamento,
  RegistroExtraidoBtgTransitoTotal,
  RegistroExtraidoBtgSaldoContaCorrente,
  RegistroExtraidoBtgAluguelResultado,
  RegistroExtraidoBtgAluguelTotal,
  RegistroExtraidoFundosDocumentoBtg,
  RegistroExtraidoRetornoFundoBtg,
  RegistroExtraidoPosicaoBtgRendaFixa,
  RegistroExtraidoReceitaBtgTransito,
  RegistroExtraidoFluxoContaBtg,
  RegistroExtraidoRendaRecebidaBtgContaCorrente,
  LinhaRendaPendenteQualificacaoBtg,
  RegistroExtraidoAluguelAcoesBtg,
  RegistroExtraidoContaCorrenteC6,
  RegistroExtraidoFaturaC6,
  RegistroExtraidoFaturaItau,
  RegistroExtraidoFaturaSantander,
  EvidenciaDocumentoFaturaSantander,
  RegistroExtraidoContaCorrenteSantander,
  RegistroExtraidoPosicaoXp,
  RegistroExtraidoAtivo,
  RegistroExtraidoOperacaoFinalizada,
  ParcelaFuturaExtraida
} from '../domain/registro-extraido.js'
import type { LancamentoPropostoBancoA } from '../domain/lancamento-proposto-banco-a.js'
import type {
  PosicaoPropostaAcaoBtg,
  PosicaoPropostaFundosBtg,
  PosicaoPropostaRendaFixaBtg,
  ReceitaPropostaBtg
} from '../domain/proposta-btg.js'
import type { LancamentoPropostoC6 } from '../domain/lancamento-proposto.js'
import type { LancamentoPropostoFaturaC6 } from '../domain/lancamento-proposto-fatura-c6.js'
import type { LancamentoPropostoFaturaItau } from '../domain/lancamento-proposto-fatura-itau.js'
import type { LancamentoPropostoFaturaSantander } from '../domain/lancamento-proposto-fatura-santander.js'
import type { LancamentoPropostoSantander } from '../domain/lancamento-proposto-santander.js'
import type { PosicaoPropostaXp } from '../domain/proposta-xp.js'
import type { PosicaoPropostaAtivo } from '../domain/proposta-ativos.js'
import type { PropostaOperacaoFinalizada } from '../domain/proposta-operacoes-finalizadas.js'

/**
 * Converte objetos de domínio em payloads persistíveis (sem
 * `documentoFisicoId`/`provenancia` — já colunas próprias em
 * `registro_extraido`). Espelha exatamente os campos que
 * `app/persistence/validadores-payload.ts` espera na leitura — os dois
 * arquivos descrevem a mesma forma, um na escrita e outro na leitura.
 */

export function payloadRegistroBancoA(r: RegistroExtraidoContaCorrenteBancoA) {
  return {
    dataLancamento: r.dataLancamento,
    descricaoLancamento: r.descricaoLancamento,
    detalheLancamento: r.detalheLancamento,
    identificadorDocumentoBanco: r.identificadorDocumentoBanco,
    valorNormalizado: r.valorNormalizado,
    direcaoDeclarada: r.direcaoDeclarada
  }
}

export function payloadPropostaBancoA(p: LancamentoPropostoBancoA) {
  return {
    data: p.data,
    descricaoLancamento: p.descricaoLancamento,
    detalheLancamento: p.detalheLancamento,
    identificadorDocumentoBanco: p.identificadorDocumentoBanco,
    valor: p.valor,
    direcaoDeclarada: p.direcaoDeclarada
  }
}

export function payloadRegistroBtgPosicao(r: RegistroExtraidoPosicaoBtgAcoes) {
  return {
    classeAtivo: r.classeAtivo,
    dataReferencia: r.dataReferencia,
    codigoAtivo: r.codigoAtivo,
    nomeAtivo: r.nomeAtivo,
    quantidade: r.quantidade,
    precoFechamento: r.precoFechamento,
    precoMedio: r.precoMedio,
    saldoBruto: r.saldoBruto
  }
}

export function payloadPropostaBtgPosicao(p: PosicaoPropostaAcaoBtg) {
  return {
    classeAtivo: p.classeAtivo,
    dataReferencia: p.dataReferencia,
    codigoAtivo: p.codigoAtivo,
    nomeAtivo: p.nomeAtivo,
    quantidade: p.quantidade,
    precoFechamento: p.precoFechamento,
    precoMedio: p.precoMedio,
    saldoBruto: p.saldoBruto
  }
}

export function payloadRegistroBtgReceita(r: RegistroExtraidoReceitaBtgTransito) {
  return { descricao: r.descricao, tipoProvento: r.tipoProvento, dataLiquidacao: r.dataLiquidacao, valor: r.valor }
}

export function payloadRegistroBtgRendaRecebida(r: RegistroExtraidoRendaRecebidaBtgContaCorrente) {
  return {
    descricaoOriginal: r.descricaoOriginal,
    natureza: r.natureza,
    dataCredito: r.dataCredito,
    valorCreditado: r.valorCreditado,
    ticker: r.ticker,
    // Só o JCP sem qualificação comprovado pelo razão leva subtipo e prova; os demais payloads ficam idênticos aos de antes.
    ...(r.modalidade !== undefined ? { modalidade: r.modalidade } : {}),
    ...(r.comprovacao !== undefined ? { comprovacao: { aba: r.comprovacao.aba, linha: r.comprovacao.linha } } : {})
  }
}

/** Mesma forma de payload da renda recebida, mas com `naturezaBase` em vez de `natureza` — a natureza final só existe após decisão humana (ver `renda_pendente_qualificacao_decisao`). */
export function payloadRegistroBtgRendaPendenteQualificacao(r: LinhaRendaPendenteQualificacaoBtg) {
  return {
    descricaoOriginal: r.descricaoOriginal,
    naturezaBase: r.naturezaBase,
    dataCredito: r.dataCredito,
    valorCreditado: r.valorCreditado,
    ticker: r.ticker
  }
}

/** Pacote 4 ETAPA 3: a remuneração do empréstimo em si e seus descontos — sempre em módulo, o sinal depende só de `componente`. */
export function payloadRegistroBtgAluguelAcoes(r: RegistroExtraidoAluguelAcoesBtg) {
  return {
    descricaoOriginal: r.descricaoOriginal,
    componente: r.componente,
    dataCredito: r.dataCredito,
    valor: r.valor,
    ticker: r.ticker
  }
}

export function payloadRegistroBtgFundosDocumento(r: RegistroExtraidoFundosDocumentoBtg) {
  return {
    contaId: r.contaId,
    contaMascarada: r.contaMascarada,
    periodoInicio: r.periodoInicio,
    periodoFim: r.periodoFim,
    emitidoEm: r.emitidoEm
  }
}

export function payloadRegistroBtgRetornoFundo(r: RegistroExtraidoRetornoFundoBtg) {
  return {
    nomeFundo: r.nomeFundo,
    benchmark: r.benchmark,
    mes: r.mes,
    ano: r.ano,
    dozeMeses: r.dozeMeses,
    posicao: r.posicao,
    aplicacoesLiquidas: r.aplicacoesLiquidas,
    resgatesLiquidos: r.resgatesLiquidos
  }
}

export function payloadPropostaBtgReceita(p: ReceitaPropostaBtg) {
  return { descricao: p.descricao, tipoProvento: p.tipoProvento, dataLiquidacao: p.dataLiquidacao, valor: p.valor }
}

export function payloadRegistroBtgRendaFixa(r: RegistroExtraidoPosicaoBtgRendaFixa) {
  return {
    classeAtivo: r.classeAtivo,
    dataReferencia: r.dataReferencia,
    nomeAtivo: r.nomeAtivo,
    codigoAtivo: r.codigoAtivo,
    dataEmissao: r.dataEmissao,
    dataVencimento: r.dataVencimento,
    liquidez: r.liquidez,
    diasCarenciaLiquidez: r.diasCarenciaLiquidez,
    dataInicialLiquidez: r.dataInicialLiquidez,
    taxa: r.taxa,
    quantidade: r.quantidade,
    preco: r.preco,
    saldoBruto: r.saldoBruto
  }
}

export function payloadPropostaBtgRendaFixa(p: PosicaoPropostaRendaFixaBtg) {
  return {
    classeAtivo: p.classeAtivo,
    dataReferencia: p.dataReferencia,
    nomeAtivo: p.nomeAtivo,
    codigoAtivo: p.codigoAtivo,
    dataEmissao: p.dataEmissao,
    dataVencimento: p.dataVencimento,
    liquidez: p.liquidez,
    diasCarenciaLiquidez: p.diasCarenciaLiquidez,
    dataInicialLiquidez: p.dataInicialLiquidez,
    taxa: p.taxa,
    quantidade: p.quantidade,
    preco: p.preco,
    saldoBruto: p.saldoBruto
  }
}

export function payloadRegistroBtgFundos(r: RegistroExtraidoPosicaoBtgFundos) {
  return {
    nomeAtivo: r.nomeAtivo,
    dataReferencia: r.dataReferencia,
    saldoLiquidoAnterior: r.saldoLiquidoAnterior,
    quantidadeCotas: r.quantidadeCotas,
    cotacaoAtual: r.cotacaoAtual,
    saldoBruto: r.saldoBruto,
    provisaoIr: r.provisaoIr,
    provisaoIof: r.provisaoIof,
    saldoLiquido: r.saldoLiquido,
    variacaoNominal: r.variacaoNominal
  }
}

export function payloadRegistroBtgPrevidencia(r: RegistroExtraidoPosicaoBtgPrevidencia) {
  return {
    origemAba: r.origemAba,
    certificado: r.certificado,
    produto: r.produto,
    nomeAtivo: r.nomeAtivo,
    cnpj: r.cnpj,
    dataReferencia: r.dataReferencia,
    quantidadeCotas: r.quantidadeCotas,
    cotacaoAtual: r.cotacaoAtual,
    saldoBruto: r.saldoBruto
  }
}

export function payloadRegistroBtgOpcoes(r: RegistroExtraidoPosicaoBtgOpcoes) {
  return {
    codigo: r.codigo,
    ativoReferencia: r.ativoReferencia,
    quantidade: r.quantidade,
    precoExercicio: r.precoExercicio,
    dataExercicio: r.dataExercicio,
    tipo: r.tipo,
    posicao: r.posicao,
    premioMercado: r.premioMercado,
    valorMercado: r.valorMercado,
    precoPremio: r.precoPremio
  }
}

export function payloadRegistroBtgSumarioCompleto(r: RegistroExtraidoBtgSumarioCompleto) {
  return { datas: r.datas, mercados: r.mercados, totais: r.totais }
}

export function payloadRegistroBtgTransitoLancamento(r: RegistroExtraidoBtgTransitoLancamento) {
  return { dataLiquidacao: r.dataLiquidacao, descricao: r.descricao, valor: r.valor, natureza: r.natureza }
}

export function payloadRegistroBtgTransitoTotal(r: RegistroExtraidoBtgTransitoTotal) {
  return { totalImpresso: r.totalImpresso }
}

export function payloadRegistroBtgSaldoContaCorrente(r: RegistroExtraidoBtgSaldoContaCorrente) {
  return {
    dataPosicao: r.dataPosicao,
    saldoPosicao: r.saldoPosicao,
    dataSaldoAnterior: r.dataSaldoAnterior,
    saldoAnterior: r.saldoAnterior,
    totalCreditos: r.totalCreditos,
    totalDebitos: r.totalDebitos
  }
}

export function payloadRegistroBtgAluguelResultado(r: RegistroExtraidoBtgAluguelResultado) {
  return { codigo: r.codigo, quantidade: r.quantidade, posicao: r.posicao, valorContratado: r.valorContratado, resultadoAcumuladoLiquido: r.resultadoAcumuladoLiquido }
}

export function payloadRegistroBtgAluguelTotal(r: RegistroExtraidoBtgAluguelTotal) {
  return { valorContratadoImpresso: r.valorContratadoImpresso, resultadoAcumuladoImpresso: r.resultadoAcumuladoImpresso }
}

export function payloadPropostaBtgFundos(p: PosicaoPropostaFundosBtg) {
  return {
    nomeAtivo: p.nomeAtivo,
    dataReferencia: p.dataReferencia,
    saldoLiquidoAnterior: p.saldoLiquidoAnterior,
    quantidadeCotas: p.quantidadeCotas,
    cotacaoAtual: p.cotacaoAtual,
    saldoBruto: p.saldoBruto,
    provisaoIr: p.provisaoIr,
    provisaoIof: p.provisaoIof,
    saldoLiquido: p.saldoLiquido,
    variacaoNominal: p.variacaoNominal
  }
}

export function payloadRegistroC6ContaCorrente(r: RegistroExtraidoContaCorrenteC6) {
  return {
    dataLancamento: r.dataLancamento,
    dataContabil: r.dataContabil,
    titulo: r.titulo,
    descricao: r.descricao,
    entrada: r.entrada,
    saida: r.saida,
    valorNormalizado: r.valorNormalizado,
    direcao: r.direcao
  }
}

export function payloadPropostaC6(p: LancamentoPropostoC6) {
  return {
    dataPrincipal: p.dataPrincipal,
    dataContabil: p.dataContabil,
    titulo: p.titulo,
    descricao: p.descricao,
    valor: p.valor,
    direcao: p.direcao
  }
}

export function payloadRegistroC6Fatura(r: RegistroExtraidoFaturaC6) {
  return {
    dataCompra: r.dataCompra,
    finalCartao: r.finalCartao,
    categoriaEmissor: r.categoriaEmissor,
    descricao: r.descricao,
    parcela: r.parcela,
    valorDolares: r.valorDolares,
    cotacaoReais: r.cotacaoReais,
    internacional: r.internacional,
    valorReais: r.valorReais,
    sinalValor: r.sinalValor
  }
}

export function payloadPropostaC6Fatura(p: LancamentoPropostoFaturaC6) {
  return {
    data: p.data,
    descricao: p.descricao,
    categoriaEmissor: p.categoriaEmissor,
    parcela: p.parcela,
    valorReais: p.valorReais,
    sinalValor: p.sinalValor,
    internacional: p.internacional,
    valorDolares: p.valorDolares
  }
}

export function payloadRegistroItauCorrente(r: RegistroExtraidoFaturaItau) {
  return {
    portadorObservado: r.portadorObservado,
    dataBruta: r.dataBruta,
    estabelecimento: r.estabelecimento,
    linhaComplementar: r.linhaComplementar,
    valorReais: r.valorReais,
    parcela: r.parcela,
    secao: r.secao
  }
}

export function payloadPropostaItauFatura(p: LancamentoPropostoFaturaItau) {
  return {
    portadorObservado: p.portadorObservado,
    data: p.data,
    descricao: p.descricao,
    valorReais: p.valorReais,
    parcela: p.parcela,
    secao: p.secao
  }
}

export function payloadRegistroItauParcelaFutura(r: ParcelaFuturaExtraida) {
  return {
    portadorObservado: r.portadorObservado,
    dataBruta: r.dataBruta,
    estabelecimento: r.estabelecimento,
    valorReais: r.valorReais,
    parcela: r.parcela
  }
}

export function payloadDocumentoFaturaSantander(e: EvidenciaDocumentoFaturaSantander) {
  return { ...e }
}

export function payloadRegistroFaturaSantander(r: RegistroExtraidoFaturaSantander) {
  return {
    natureza: r.natureza,
    secaoOriginal: r.secaoOriginal,
    titularObservado: r.titularObservado,
    cartaoObservado: r.cartaoObservado,
    produtoObservado: r.produtoObservado,
    dataOriginal: r.dataOriginal,
    descricaoOriginal: r.descricaoOriginal,
    parcela: r.parcela,
    valorReais: r.valorReais,
    valorDolares: r.valorDolares,
    internacional: r.internacional,
    textoValorReaisOriginal: r.textoValorReaisOriginal,
    textoValorDolaresOriginal: r.textoValorDolaresOriginal,
    ...(r.cartaoPorOrdemDeLeitura !== undefined ? { cartaoPorOrdemDeLeitura: r.cartaoPorOrdemDeLeitura } : {}),
    ...(r.titularPorOrdemDeLeitura !== undefined ? { titularPorOrdemDeLeitura: r.titularPorOrdemDeLeitura } : {}),
    ...(r.subtotalDoCartao !== undefined ? { subtotalDoCartao: r.subtotalDoCartao } : {}),
    ...(r.cartaoImaterialPorRegra ? { cartaoImaterialPorRegra: true } : {}),
    ...(r.cartaoNaoConferido ? { cartaoNaoConferido: true } : {}),
    ...(r.cartaoPorColuna !== undefined ? { cartaoPorColuna: r.cartaoPorColuna, titularPorColuna: r.titularPorColuna ?? null } : {}),
    ...(r.leituraImagem ? { leituraImagem: r.leituraImagem } : {})
  }
}

export function payloadPropostaFaturaSantander(p: LancamentoPropostoFaturaSantander) {
  return {
    natureza: p.natureza,
    titularObservado: p.titularObservado,
    cartaoObservado: p.cartaoObservado,
    produtoObservado: p.produtoObservado,
    dataOriginal: p.dataOriginal,
    descricao: p.descricao,
    parcela: p.parcela,
    valorReais: p.valorReais,
    valorDolares: p.valorDolares,
    internacional: p.internacional
  }
}

export function payloadRegistroSantander(r: RegistroExtraidoContaCorrenteSantander) {
  return {
    dataLancamento: r.dataLancamento,
    descricaoLancamento: r.descricaoLancamento,
    complemento: r.complemento,
    valorNormalizado: r.valorNormalizado
  }
}

export function payloadPropostaSantander(p: LancamentoPropostoSantander) {
  return { data: p.data, descricaoLancamento: p.descricaoLancamento, complemento: p.complemento, valor: p.valor }
}

export function payloadRegistroXpPosicao(r: RegistroExtraidoPosicaoXp) {
  return {
    dataPosicao: r.dataPosicao,
    numeroConta: r.numeroConta,
    titularObservado: r.titularObservado,
    classeAtivo: r.classeAtivo,
    nomeAtivo: r.nomeAtivo,
    valorPosicao: r.valorPosicao,
    percentualAlocacao: r.percentualAlocacao,
    rentabilidadeLiquida: r.rentabilidadeLiquida,
    rentabilidadeBruta: r.rentabilidadeBruta,
    valorAplicado: r.valorAplicado,
    valorLiquido: r.valorLiquido
  }
}

export function payloadPropostaXpPosicao(p: PosicaoPropostaXp) {
  return {
    dataPosicao: p.dataPosicao,
    numeroConta: p.numeroConta,
    titularObservado: p.titularObservado,
    classeAtivo: p.classeAtivo,
    nomeAtivo: p.nomeAtivo,
    valorPosicao: p.valorPosicao,
    percentualAlocacao: p.percentualAlocacao,
    rentabilidadeLiquida: p.rentabilidadeLiquida,
    rentabilidadeBruta: p.rentabilidadeBruta,
    valorAplicado: p.valorAplicado,
    valorLiquido: p.valorLiquido
  }
}

export function payloadRegistroAtivos(r: RegistroExtraidoAtivo) {
  return {
    ativo: r.ativo,
    quantidade: r.quantidade,
    precoMedio: r.precoMedio,
    precoAquisicao: r.precoAquisicao,
    operacao: r.operacao,
    corretora: r.corretora,
    opcao: r.opcao,
    valorInvestido: r.valorInvestido,
    precoAtual: r.precoAtual,
    valorAtual: r.valorAtual,
    ganho: r.ganho,
    percentualGanho: r.percentualGanho,
    setor: r.setor
  }
}

export function payloadPropostaAtivos(p: PosicaoPropostaAtivo) {
  return {
    ativo: p.ativo,
    quantidade: p.quantidade,
    precoMedio: p.precoMedio,
    precoAquisicao: p.precoAquisicao,
    operacao: p.operacao,
    corretora: p.corretora,
    opcao: p.opcao,
    valorInvestido: p.valorInvestido,
    precoAtual: p.precoAtual,
    valorAtual: p.valorAtual,
    ganho: p.ganho,
    percentualGanho: p.percentualGanho,
    setor: p.setor
  }
}

/**
 * Operações Finalizadas (Resultado Realizado).
 * `precoLiquidacaoTextoDeclarado` é o texto decimal EXATO preservado sem
 * conversão — nunca substituído pelo `precoLiquidacao` (float, conveniência
 * de leitura) como fonte canônica; ambos persistidos lado a lado, igual ao
 * contrato de extração
 */
export function payloadRegistroOperacoesFinalizadas(r: RegistroExtraidoOperacaoFinalizada) {
  return {
    ativo: r.ativo,
    operacao: r.operacao,
    data: r.data,
    tipo: r.tipo,
    corretora: r.corretora,
    precoMedio: r.precoMedio,
    quantidade: r.quantidade,
    precoLiquidacao: r.precoLiquidacao,
    precoLiquidacaoTextoDeclarado: r.precoLiquidacaoTextoDeclarado,
    totalLiquidacao: r.totalLiquidacao,
    resultado: r.resultado,
    percentualResultado: r.percentualResultado
  }
}

export function payloadPropostaOperacoesFinalizadas(p: PropostaOperacaoFinalizada) {
  return {
    ativo: p.ativo,
    operacao: p.operacao,
    data: p.data,
    tipo: p.tipo,
    corretora: p.corretora,
    precoMedio: p.precoMedio,
    quantidade: p.quantidade,
    precoLiquidacao: p.precoLiquidacao,
    precoLiquidacaoTextoDeclarado: p.precoLiquidacaoTextoDeclarado,
    totalLiquidacao: p.totalLiquidacao,
    resultado: p.resultado,
    percentualResultado: p.percentualResultado
  }
}

/** `contraparteFp`: HMAC (chave da instalação) do nome da contraparte, derivado na importação; o nome nunca é gravado. */
export function payloadRegistroBtgFluxoConta(r: RegistroExtraidoFluxoContaBtg, contraparteFp?: string) {
  return {
    detalheAtivo: r.detalheAtivo,
    meio: r.meio,
    data: r.data,
    sentido: r.sentido,
    valor: r.valor,
    ...(r.contraparteEhTitular === undefined ? {} : { contraparteEhTitular: r.contraparteEhTitular }),
    ...(contraparteFp === undefined ? {} : { contraparteFp })
  }
}
