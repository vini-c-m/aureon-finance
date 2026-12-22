/**
 * RegistroExtraido — evidência observada, imutável. A proveniência estrutural (aba + linha)
 * serve só para rastreabilidade dentro do próprio DocumentoFisico — NUNCA
 * como identidade semântica global nem base para deduplicação entre
 * documentos.
 *
 * Este arquivo contém só o contrato do primeiro formato aprovado na F1-A
 * (extrato de conta corrente, Banco A). Não modela Categoria, Tipo
 * Econômico, Titular nem qualquer decisão de domínio — essas informações
 * são ausentes por design nesta fatia, não inferidas.
 */

import type { ConferenciaSaldosSantander, PontoSaldoImpresso } from './conferencia-saldos-santander.js'

export interface ProvenienciaEstrutural {
  aba: string
  linha: number
}

export interface RegistroExtraidoContaCorrenteBancoA {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** ISO yyyy-mm-dd — normalização determinística do dd/mm/aaaa observado. */
  dataLancamento: string
  /** Evidência bruta da coluna "Lançamento". */
  descricaoLancamento: string
  /** Evidência bruta da coluna "Detalhes" — pode conter PII de terceiro; nunca deve sair do processo principal. */
  detalheLancamento: string | null
  /** Evidência bruta da coluna "N° documento". */
  identificadorDocumentoBanco: string | null
  /** Decimal com sinal — normalização determinística da string BR observada. */
  valorNormalizado: number
  /** Evidência bruta da coluna "Tipo Lançamento" — nunca sobrescreve o sinal de valorNormalizado. */
  direcaoDeclarada: 'Entrada' | 'Saida' | null
}

/** Linha estruturalmente presente que não representa movimentação (saldo/rodapé). Preservada como evidência, nunca vira RegistroExtraido transacional. */
export interface LinhaNaoTransacional {
  provenancia: ProvenienciaEstrutural
  motivo: string
}

export interface ResultadoExtracaoContaCorrenteBancoA {
  documentoFisicoId: string
  registros: RegistroExtraidoContaCorrenteBancoA[]
  linhasNaoTransacionais: LinhaNaoTransacional[]
}

/**
 * BTG — capacidade `posicao`, escopo aprovado na F1-C: somente o bloco
 * "Posição > Ações" da aba "Renda Variavel". Os demais blocos de posição do
 * mesmo documento (Ações|Aluguel, Opções, Garantias, BDR, ETF, Fundos
 * Listados) são estruturalmente distintos (colunas diferentes) e NÃO são
 * cobertos por este tipo — não generalizar schema entre eles.
 */
export interface RegistroExtraidoPosicaoBtgAcoes {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Bloco do documento de onde a posição veio: 'Ações' | 'BDR' | 'ETF' | 'Fundos Listados' — evidência estrutural (banner), nunca inferida do código. */
  classeAtivo: string
  /** ISO — último dia do período mensal fechado da Capa do documento; `null` quando a Capa não prova um mês fechado. Nunca da data de importação. */
  dataReferencia: string | null
  /** Identificador do ativo tal como o documento o fornece — nunca resolvido para uma identidade global de ativo. */
  codigoAtivo: string
  nomeAtivo: string
  quantidade: number
  precoFechamento: number
  /** `null` quando o documento traz "-" (ausência declarada) — nunca 0. */
  precoMedio: number | null
  saldoBruto: number
}

/** Linha do Sumário do BTG (aba "Sumario"): mercado e Saldo Bruto na data final do período — o total que o próprio documento declara. */
export interface MercadoSumarioBtg {
  mercado: string
  saldoBruto: number
}

export interface RegistroExtraidoSumarioBtg {
  documentoFisicoId: string
  /** ISO yyyy-mm-dd da coluna "Saldo Bruto R$ dd/mm/aa" mais recente do Sumário. */
  dataFim: string
  mercados: MercadoSumarioBtg[]
  /** Linha "Total" impressa. */
  totalBruto: number
}

export interface ResultadoExtracaoPosicaoBtgAcoes {
  documentoFisicoId: string
  registros: RegistroExtraidoPosicaoBtgAcoes[]
  /** `null` quando o documento não traz a aba Sumário reconhecível — a cobertura então fica "não declarada", nunca inferida. */
  sumario: RegistroExtraidoSumarioBtg | null
}

/**
 * BTG — capacidade `receita`, escopo aprovado na F1-C: somente a aba
 * "Valores em Trânsito > Renda Variavel", restrita às linhas cuja Descrição
 * comprova evidência de provento (prefixo DIVIDENDOS / JUROS S/ CAPITAL).
 * Proventos já liquidados dentro dos blocos "Movimentação" de "Renda
 * Variavel" NÃO são cobertos por este tipo (fonte diferente, para não
 * contar o mesmo provento duas vezes sem investigação de sobreposição).
 */
export type TipoProventoBtg = 'Dividendo' | 'JurosSobreCapital'

export interface RegistroExtraidoReceitaBtgTransito {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Texto completo da coluna "Descrição" — nunca fatiado para extrair ativo (RN aprovada: ativo de receita não é derivado de descrição livre). */
  descricao: string
  tipoProvento: TipoProventoBtg
  /** `null` quando o documento traz "N/D" (ausência declarada) — nunca uma data inventada. */
  dataLiquidacao: string | null
  valor: number
}

export interface ResultadoExtracaoReceitaBtgTransito {
  documentoFisicoId: string
  registros: RegistroExtraidoReceitaBtgTransito[]
}

/**
 * BTG — capacidade `renda-recebida` (de rendas de investimentos): movimentos EFETIVAMENTE CREDITADOS na aba
 * "Conta Corrente > Movimentações". Diferente de `receita` ("Valores em
 * Trânsito" = pendência/a receber), aqui a data é a do crédito e o valor é o
 * creditado. `natureza` é a natureza documental original — `Dividendo` e
 * `JurosSobreCapital` NUNCA são fundidos (o agrupamento "Dividendos" é
 * apresentação futura, derivada). Fora de escopo nesta fatia: Aluguel de
 * Ações (inclusive reembolso de custódia), rendimento de ação, leilão de
 * frações, IR/corretagem/emolumentos — ver `ignorados`.
 */
/** `RendimentoAcao` só ocorre com a decisão D9 ligada. */
export type NaturezaRendaRecebidaBtg = 'Dividendo' | 'JurosSobreCapital' | 'RendimentoFii' | 'RendimentoAcao'

export interface RegistroExtraidoRendaRecebidaBtgContaCorrente {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Texto completo da coluna "Descrição", verbatim — evidência de rastreabilidade. */
  descricaoOriginal: string
  natureza: NaturezaRendaRecebidaBtg
  /** ISO yyyy-mm-dd — coluna "Data" da própria Conta Corrente (data do crédito). */
  dataCredito: string
  /** Coluna "Movimentação R$" como o documento traz (sempre > 0 para estas naturezas). */
  valorCreditado: number
  /** Só quando a própria descrição traz o código ao final (" - TICKER"); `null` caso contrário — nunca derivado do nome. */
  ticker: string | null
  /**
   * Presente SÓ no JCP sem qualificação ("JUROS S/ CAPITAL S/ {ativo}") comprovado pela aba "Renda Variavel > Movimentação > Ações"
   * do mesmo extrato. O documento prova a natureza (JCP), não o mecanismo — o subtipo à vista/aluguel fica `nao-informada`, nunca presumido.
   * Ausente nas formas qualificadas: a própria descrição diz o mecanismo.
   */
  modalidade?: 'nao-informada'
  /** A linha do razão "Movimentação > Ações" que comprova o JCP (mesma data, código e valor líquido; correspondência única). */
  comprovacao?: ProvenienciaEstrutural
}

export type MotivoLinhaRendaIgnorada =
  | 'aluguel-acoes'
  | 'rendimento-acao'
  | 'leilao-fracoes'
  | 'forma-provento-nao-reconhecida'

/** Linha da Conta Corrente com aparência de renda/aluguel que esta capacidade deliberadamente NÃO extrai. Só motivo + proveniência (nunca valor). */
export interface LinhaRendaIgnorada {
  provenancia: ProvenienciaEstrutural
  motivo: MotivoLinhaRendaIgnorada
}

/** Decisão humana que resolve uma linha pendente de qualificação — nunca inferida por nome de ativo ou repetição de valor. */
export type DecisaoQualificacaoRenda = 'a-vista' | 'aluguel'

/**
 * F13 (G1a — decisão do usuário, 2026-10-16): a forma documental SEM
 * qualificação ("JUROS S/ CAPITAL S/ {ativo}") é comprovadamente ambígua
 * entre à vista e aluguel — no corpus real (BTG, fev/2026), os MESMOS
 * valores (BBDC4 12,53 / ITUB4 4,50) reapareceram em março qualificados dos
 * DOIS lados (ALUGUEL e À VISTA respectivamente): defaultar para qualquer
 * lado erraria um caso real já comprovado. Fica fora de `registros` e fora
 * de qualquer total de proventos até decisão humana explícita e rastreável
 * — nunca escolhida automaticamente por nome de ativo nem por repetição de
 * valor. A NATUREZA (Dividendo/JurosSobreCapital) já é comprovada pelo
 * próprio prefixo textual; só a forma À VISTA/ALUGUEL é incerta.
 */
export interface LinhaRendaPendenteQualificacaoBtg {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  descricaoOriginal: string
  naturezaBase: NaturezaRendaRecebidaBtg
  dataCredito: string
  valorCreditado: number
  ticker: string | null
}

/**
 * Aluguel Ações — Pacote 4 ETAPA 3 (D6/D7, decisão do usuário 2026-10-16): a remuneração do
 * empréstimo em si e seus descontos documentados. `componente` é a natureza exata da linha (nunca
 * fundida); `ticker` só para os componentes que a própria descrição traz (TaxaRemuneracao/Ir/
 * Emolumentos) — `null` para Corretagem/ReembolsoCustodia, que nunca trazem ativo (ver
 * `app/domain/aluguel-acoes.ts` para a prova empírica de que corretagem não é atribuível por data).
 */
export type ComponenteAluguelAcoesBtg = 'TaxaRemuneracao' | 'Ir' | 'Emolumentos' | 'Corretagem' | 'ReembolsoCustodia'

export interface RegistroExtraidoAluguelAcoesBtg {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  descricaoOriginal: string
  componente: ComponenteAluguelAcoesBtg
  /** ISO yyyy-mm-dd — coluna "Data" da própria Conta Corrente. */
  dataCredito: string
  /** Coluna "Movimentação R$" como o documento traz, sempre em MÓDULO (positivo) — o sinal no líquido depende só de `componente`, nunca deste valor. */
  valor: number
  /** `null` para Corretagem/ReembolsoCustodia (a descrição nunca traz ativo nesses dois). */
  ticker: string | null
}

export interface ResultadoExtracaoRendaRecebidaBtgContaCorrente {
  documentoFisicoId: string
  registros: RegistroExtraidoRendaRecebidaBtgContaCorrente[]
  ignorados: LinhaRendaIgnorada[]
  pendentesQualificacao: LinhaRendaPendenteQualificacaoBtg[]
  aluguelAcoes: RegistroExtraidoAluguelAcoesBtg[]
}

/**
 * BTG — capacidade `posicao-renda-fixa` (Fase 3), aba "Renda Fixa". A aba
 * agrupa posições em blocos "Posição > {Classe}" (ex.: "Posição > Debênture",
 * "Posição > LCA") — `classeAtivo` vem VERBATIM do texto do banner, nunca
 * inferido do nome/código do ativo. Confirmado nos exemplares reais de
 * Fev/Mar/Abr-2026 (titulares A e B): mesmo cabeçalho de 11 colunas para
 * toda classe observada; só o conjunto de classes presentes varia por
 * titular/mês (titular B nunca teve LCA nos três meses; titular A teve Debênture
 * e LCA em Mar/Abr, só Debênture em Fev). Blocos "Posições Detalhadas"
 * (lotes de aquisição) e "Posição Consolidada Por Emissor" (rollup
 * derivado) do mesmo documento NÃO são cobertos por este tipo — fora do
 * escopo aprovado desta fatia.
 */
export interface RegistroExtraidoPosicaoBtgRendaFixa {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Evidência literal do banner do bloco ("Posição > {classeAtivo}") — nunca inferida do nome/código do ativo. */
  classeAtivo: string
  /** ISO — último dia do período mensal fechado da Capa do documento; `null` quando a Capa não prova um mês fechado. Nunca da data de importação. */
  dataReferencia: string | null
  /** Coluna "Emissor". */
  nomeAtivo: string
  /** Coluna "Ativo" (código). */
  codigoAtivo: string
  /** ISO yyyy-mm-dd — coluna "Emissão". */
  dataEmissao: string
  /** ISO yyyy-mm-dd — coluna "Vencimento". */
  dataVencimento: string
  /** Texto bruto da coluna "Liquidez" (ex.: "Não") — nunca convertido para boolean inferido. */
  liquidez: string
  /** `null` quando o documento traz "-" (ausência declarada) — nunca 0. */
  diasCarenciaLiquidez: number | null
  /** ISO yyyy-mm-dd; `null` quando o documento traz "-". */
  dataInicialLiquidez: string | null
  /** Texto bruto da coluna "Taxa Média Ponderada" (ex.: "IPCA + 8,20%", "90,00% do CDI") — nunca decomposto em índice/spread. */
  taxa: string
  quantidade: number
  /** Coluna "Preço R$". */
  preco: number
  saldoBruto: number
}

export interface ResultadoExtracaoPosicaoBtgRendaFixa {
  documentoFisicoId: string
  registros: RegistroExtraidoPosicaoBtgRendaFixa[]
}

/**
 * BTG — capacidade `posicao-fundos` (Fase 3), aba "Fundos", bloco
 * "Posição > Portfólio de fundos". Único formato BTG com data-base real
 * POR POSIÇÃO (`dataReferencia`, coluna "Data Referência") — mesmo
 * princípio já estabelecido para XP (`dataPosicao`), nunca aproximado por
 * data de importação. Estrutura em pares de linha (nome do fundo, depois
 * dados) confirmada idêntica nos seis exemplares reais (Fev/Mar/Abr,
 * titulares A e B). Blocos "Detalhamento" (lotes de aquisição)
 * "Rentabilidade" (% vs. benchmark) e "Movimentações" (aplicação/resgate)
 * do mesmo documento NÃO são cobertos por este tipo — pertencem a
 * capacidades futuras explicitamente fora de escopo desta fatia
 * (Resultado Realizado/Rentabilidade, Proventos, Aporte/Resgate).
 */
export interface RegistroExtraidoPosicaoBtgFundos {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Nome do fundo tal como o documento fornece, incluindo o sufixo "Classe CNPJ: ..." quando presente — nunca separado/reinterpretado. */
  nomeAtivo: string
  /** ISO yyyy-mm-dd — coluna "Data Referência", data-base real desta posição. */
  dataReferencia: string
  /** Coluna "Saldo Líquido R$" do MÊS ANTERIOR (rótulo do cabeçalho embute a data, nunca usada como texto — só a coluna de dados é lida). `null` quando o documento traz "-". */
  saldoLiquidoAnterior: number | null
  quantidadeCotas: number
  cotacaoAtual: number
  saldoBruto: number
  /** `null` quando o documento traz "-". */
  provisaoIr: number | null
  /** `null` quando o documento traz "-". */
  provisaoIof: number | null
  saldoLiquido: number
  variacaoNominal: number
}

export interface ResultadoExtracaoPosicaoBtgFundos {
  documentoFisicoId: string
  registros: RegistroExtraidoPosicaoBtgFundos[]
}

/**
 * BTG — capacidade `posicao-previdencia`, abas "Previdência Externa" e "Previdência Individual". Um registro por (plano, fundo): o plano
 * (certificado + produto, ex. PGBL) é a evidência literal do banner "Plano > {cert}/{produto}". Só registro extraído: não é posição do patrimônio
 * informado. `cnpj` existe só na aba Individual (a Externa não o traz → `null`, nunca inventado). `dataReferencia` é a data-base real da cota.
 */
export interface RegistroExtraidoPosicaoBtgPrevidencia {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Aba de origem: 'Previdência Externa' | 'Previdência Individual'. */
  origemAba: string
  /** N° do certificado impresso no banner do plano. */
  certificado: string
  /** Produto impresso no banner do plano (ex.: PGBL). */
  produto: string
  /** Nome do fundo como o documento traz, sem reinterpretar. */
  nomeAtivo: string
  cnpj: string | null
  /** ISO yyyy-mm-dd — coluna "Data Referência". */
  dataReferencia: string
  quantidadeCotas: number
  cotacaoAtual: number
  saldoBruto: number
}

export interface ResultadoExtracaoPosicaoBtgPrevidencia {
  documentoFisicoId: string
  registros: RegistroExtraidoPosicaoBtgPrevidencia[]
}

/**
 * BTG — capacidade `posicao-opcoes`, bloco "Posição > Opções" da aba "Renda Variavel" (o "Derivativos" do Sumário). Um registro por série de opção. `tipo` (Call/Put) e
 * `posicao` (vendida/comprada) são os textos do documento; `valorMercado` carrega o sinal do documento (vendida = negativo) e é o valor que fecha com o Sumário.
 */
export interface RegistroExtraidoPosicaoBtgOpcoes {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  codigo: string
  ativoReferencia: string
  /** Negativa para posição vendida, como o documento traz. */
  quantidade: number
  precoExercicio: number
  /** ISO yyyy-mm-dd — "Data Exercício R$" (célula de data nativa). */
  dataExercicio: string
  tipo: string
  posicao: string
  premioMercado: number
  valorMercado: number
  /** `null` quando o documento traz "-". */
  precoPremio: number | null
}

export interface ResultadoExtracaoPosicaoBtgOpcoes {
  documentoFisicoId: string
  registros: RegistroExtraidoPosicaoBtgOpcoes[]
}

/**
 * BTG — capacidade `conferencia-sumario`. Tudo o que confere o Sumário e NÃO é posição patrimonial, com a natureza de cada coisa separada
 * SUMÁRIO completo (as duas colunas de data, bruto e líquido), FLUXO a liquidar (Valores em Trânsito), SALDO (Conta Corrente) e RESULTADO ACUMULADO (aluguel de ações).
 * Só registros extraídos; nenhum vira posição, soma ou classificação.
 */
export interface RegistroExtraidoBtgSumarioCompleto {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** ISO, em ordem crescente: [coluna anterior, coluna atual] (uma só se o documento trouxer uma). */
  datas: string[]
  mercados: Array<{ mercado: string; porData: Record<string, { saldoBruto: number; saldoLiquido: number }> }>
  totais: Record<string, { bruto: number; liquido: number }>
}

export type NaturezaLinhaTransitoBtg = 'provento-a-receber' | 'rendimento-a-receber' | 'liquidacao-de-negociacao' | 'aluguel-de-acoes' | 'outra'

export interface RegistroExtraidoBtgTransitoLancamento {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** `null` quando o documento traz "N/D". */
  dataLiquidacao: string | null
  descricao: string
  /** Com o sinal do documento (débito de liquidação = negativo). */
  valor: number
  natureza: NaturezaLinhaTransitoBtg
}

export interface RegistroExtraidoBtgTransitoTotal {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  totalImpresso: number
}

export interface RegistroExtraidoBtgSaldoContaCorrente {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Bloco "Posição": data e "Valor financeiro R$" — o saldo da conta no fim do período. */
  dataPosicao: string
  saldoPosicao: number
  /** Linha "Saldo Anterior" do extrato (abre o período). */
  dataSaldoAnterior: string | null
  saldoAnterior: number | null
  totalCreditos: number | null
  totalDebitos: number | null
}

export interface RegistroExtraidoBtgAluguelResultado {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  codigo: string
  quantidade: number
  /** "Doador" | "Tomador", como o documento traz. */
  posicao: string
  /** Valor do contrato (memorando das ações emprestadas — NÃO é saldo do Sumário). */
  valorContratado: number
  /** "Result. Acum. Líq. R$": resultado acumulado do aluguel, a parcela que o Sumário soma a Renda Variável. `null` quando o documento traz "-". */
  resultadoAcumuladoLiquido: number | null
}

export interface RegistroExtraidoBtgAluguelTotal {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  valorContratadoImpresso: number | null
  resultadoAcumuladoImpresso: number | null
}

export interface ResultadoExtracaoConferenciaSumarioBtg {
  documentoFisicoId: string
  sumario: RegistroExtraidoBtgSumarioCompleto
  transito: { lancamentos: RegistroExtraidoBtgTransitoLancamento[]; total: RegistroExtraidoBtgTransitoTotal | null }
  saldoContaCorrente: RegistroExtraidoBtgSaldoContaCorrente | null
  aluguel: { linhas: RegistroExtraidoBtgAluguelResultado[]; total: RegistroExtraidoBtgAluguelTotal | null }
}

/**
 * BTG — capacidade `retorno-fundos` (página Performance, leitura "Informado"):
 * bloco "Rentabilidade" da aba "Fundos" (retorno PUBLICADO pelo BTG — o Aureon
 * nunca calcula nem recompõe), mais Movimentações e Posição do MESMO documento
 * casadas por nome. Percentuais já em pontos percentuais, como o documento traz;
 * "-" declarado vira `null` (ausência declarada ≠ zero).
 */
export interface RegistroExtraidoFundosDocumentoBtg {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** HMAC opaco da conta (agência + conta controle) — nunca o identificador em claro. */
  contaId: string
  /** Final do número da conta, mascarado para exibição (ex.: "•••123"). Nunca o número completo. */
  contaMascarada: string
  periodoInicio: string
  periodoFim: string
  /** yyyy-mm-dd hh:mm */
  emitidoEm: string
}

export interface RetornoJanelaFundoBtg {
  fundo: number | null
  benchmark: number | null
}

export interface RegistroExtraidoRetornoFundoBtg {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Nome conforme o bloco "Rentabilidade" (pode ser truncado em relação ao da Posição). */
  nomeFundo: string
  /** Nome do benchmark ("CDI"…), `null` quando o documento traz "-". */
  benchmark: string | null
  mes: RetornoJanelaFundoBtg
  ano: RetornoJanelaFundoBtg
  dozeMeses: RetornoJanelaFundoBtg
  /** Posição do mesmo documento casada por prefixo de nome (única); `null` quando não há casamento inequívoco. */
  posicao: {
    saldoAnterior: number | null
    variacaoNominal: number
    saldoLiquido: number
    dataReferencia: string
  } | null
  /** Totais "Valor Líquido" do bloco de Movimentações do fundo; `null` quando ausente/"-" (nunca zero inventado). */
  aplicacoesLiquidas: number | null
  resgatesLiquidos: number | null
}

export interface ResultadoExtracaoRetornoFundosBtg {
  documentoFisicoId: string
  documento: RegistroExtraidoFundosDocumentoBtg
  fundos: RegistroExtraidoRetornoFundoBtg[]
}

/**
 * C6 — extrato de conta corrente. Decisão de produto aprovada
 * `dataLancamento` é a data principal da movimentação; `dataContabil` é
 * evidência bancária preservada, nunca substitui a principal. Divergências
 * reais entre as duas são preservadas exatamente como observadas — nunca
 * corrigidas, reconciliadas ou resolvidas por "maior/menor".
 */
export interface RegistroExtraidoContaCorrenteC6 {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** ISO — data principal ("Data Lançamento"). */
  dataLancamento: string
  /** ISO — evidência bancária preservada ("Data Contábil"), nunca a data principal. */
  dataContabil: string
  /** Evidência bruta da coluna "Título". */
  titulo: string
  /** Evidência bruta da coluna "Descrição" — `null` quando ausente, nunca string vazia. */
  descricao: string | null
  /** Evidência bruta da coluna "Entrada(R$)" — 0 quando a linha é de saída. */
  entrada: number
  /** Evidência bruta da coluna "Saída(R$)" — 0 quando a linha é de entrada. */
  saida: number
  /** Decimal com sinal: entrada positiva, saída negativa. */
  valorNormalizado: number
  /** Derivado deterministicamente de qual das duas colunas (Entrada/Saída) é não-zero. */
  direcao: 'Entrada' | 'Saida'
}

export interface ResultadoExtracaoContaCorrenteC6 {
  documentoFisicoId: string
  registros: RegistroExtraidoContaCorrenteC6[]
  /**
   * AUR-GEN-01: agência/conta impressas no cabeçalho do extrato ("Agência: N / Conta: N"), só em memória — a importação as transforma num identificador
   * opaco (HMAC com a chave da instalação) e nunca as grava em claro. `null` quando o cabeçalho não traz exatamente uma conta legível (nunca inferida).
   * PII financeira: nunca logar nem expor.
   */
  contaCorrente: { agencia: string; numero: string } | null
}

/**
 * C6 — fatura de cartão. Formato/capacidade semanticamente diferente do
 * extrato de conta corrente: sem "Data Contábil", com parcelamento
 * categoria fornecida pelo emissor e operação internacional (US$/cotação)
 * — nenhum desses conceitos existe no extrato. Não compartilha tipo com
 * `RegistroExtraidoContaCorrenteC6`.
 */
export type ParcelaInfoC6 =
  | { tipo: 'unica'; textoOriginal: string }
  | { tipo: 'parcelada'; parcelaAtual: number; totalParcelas: number; textoOriginal: string }

export interface RegistroExtraidoFaturaC6 {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** ISO — data da compra (não há "Data Contábil" neste formato). */
  dataCompra: string
  /** Evidência bruta ("Final do Cartão") — nunca atravessa IPC (RN F1-E §15). */
  finalCartao: string
  /** Evidência do EMISSOR — nunca é/vira Categoria Aureon automaticamente (decisão de produto aprovada F1-E §7). `null` quando o documento traz "-". */
  categoriaEmissor: string | null
  descricao: string
  parcela: ParcelaInfoC6
  /** Evidência bruta da coluna "Valor (em US$)" — 0 quando a compra não é internacional. */
  valorDolares: number
  /** Evidência bruta da coluna "Cotação (em R$)" — 0 quando a compra não é internacional. */
  cotacaoReais: number
  /** Derivado deterministicamente: `valorDolares !== 0`. */
  internacional: boolean
  /** Decimal com sinal, evidência bruta da coluna "Valor (em R$)". */
  valorReais: number
  /**
   * Rótulo neutro derivado só do sinal de `valorReais` — nunca "Compra"/
   * "Crédito"/"Estorno" (isso exigiria ler a Descrição, proibido: RN F1-E
   * §10 "não classifique economicamente por descrição textual").
   */
  sinalValor: 'Positivo' | 'Negativo'
}

export interface ResultadoExtracaoFaturaC6 {
  documentoFisicoId: string
  registros: RegistroExtraidoFaturaC6[]
}

/**
 * Itaú — fatura de cartão em PDF. Documento com estrutura
 * fundamentalmente diferente de qualquer formato XLSX já suportado: sem
 * abas, duas colunas de layout que são dois FLUXOS INDEPENDENTES (não uma
 * tabela alinhada por linha), múltiplos portadores/cartões no mesmo
 * documento, e quatro tipos de seção observados (nacional corrente,
 * internacional, produtos/serviços, parcelas futuras) — escopo aprovado
 * nesta fatia cobre só nacional corrente + parcelas futuras; as outras
 * duas seções são estruturalmente reconhecidas mas não extraídas.
 *
 * Proveniência aqui é `{página, coluna, índice de linha}` — não reutiliza
 * `ProvenienciaEstrutural` (que é vocabulário de planilha, "aba").
 */
export interface ProvenienciaItauFatura {
  pagina: number
  coluna: 'esquerda' | 'direita'
  indiceLinha: number
}

/**
 * Só populada quando o indicador de parcela aparece como token separado
 * no PDF — quando está fundido sem espaço dentro do texto do
 * estabelecimento (observado no exemplar real), fica `null` deliberadamente
 * em vez de fatiar texto livre por regex (decisão aprovada F1-F).
 */
export interface ParcelaInfoItau {
  parcelaAtual: number
  totalParcelas: number
  textoOriginal: string
}

/**
 * Lançamento da seção "Lançamentos: compras e saques" (nacional,
 * corrente) de UM portador/cartão. `portadorObservado` é o texto exato do
 * cabeçalho de portador que precede este lançamento no mesmo fluxo — é
 * evidência documental, nunca titularidade financeira resolvida. A credencial usada para abrir o PDF não prova de quem são os
 * lançamentos. `null` quando o lançamento aparece antes de qualquer
 * cabeçalho de portador ter sido observado nesse fluxo (confirmado no
 * exemplar real: o primeiro bloco de um fluxo nem sempre repete o
 * cabeçalho de portador) — ausência preservada, nunca inferida.
 */
export type SecaoLancamentoFaturaItau = 'compras-saques' | 'internacional' | 'produtos-servicos'

export interface RegistroExtraidoFaturaItau {
  documentoFisicoId: string
  provenancia: ProvenienciaItauFatura
  portadorObservado: string | null
  /** Texto bruto "dd/mm" — o ano não é evidenciado nesta linha da tabela; nunca inventado. */
  dataBruta: string
  /** Primeira linha física do lançamento (nome do estabelecimento). */
  estabelecimento: string
  /** Segunda linha física, quando existir (categoria+cidade concatenados pelo próprio Itaú, sem separador confiável) — `null` quando o lançamento coube numa linha só. */
  linhaComplementar: string | null
  valorReais: number
  parcela: ParcelaInfoItau | null
  /** Seção da fatura de onde o lançamento veio (evidência estrutural do título da seção). */
  secao: SecaoLancamentoFaturaItau
}

/**
 * "Compras parceladas — próximas faturas": parcela futura, NÃO é
 * lançamento corrente — nunca vira LancamentoProposto, nunca é
 * somada aos lançamentos correntes, nunca é tratada como despesa já
 * ocorrida. Tipo deliberadamente separado de `RegistroExtraidoFaturaItau`.
 */
export interface ParcelaFuturaExtraida {
  documentoFisicoId: string
  provenancia: ProvenienciaItauFatura
  portadorObservado: string | null
  dataBruta: string
  estabelecimento: string
  valorReais: number
  parcela: ParcelaInfoItau | null
}

/**
 * Evidência de nível DOCUMENTO da fatura Itaú (auditoria forense Pacote 3, F02): o que o emissor imprime sobre a fatura como um todo — o total, o vencimento e o
 * pagamento da fatura anterior que ele registrou como recebido. Não é lançamento, nunca vira Transacao nem entra em totais; serve para PROVAR, junto com o extrato
 * bancário, que um boleto ao emissor foi o pagamento de uma fatura. Qualquer campo ausente ou ambíguo é `null` (nunca inferido).
 */
export interface EvidenciaDocumentoFaturaItau {
  /** "Total desta fatura" (centavos). */
  totalFaturaCentavos: number | null
  /** Vencimento declarado (ISO). */
  vencimento: string | null
  /** "Pagamento efetuado em dd/mm/aaaa − valor": o pagamento que o Itaú registrou como recebido para a fatura ANTERIOR. */
  pagamentoAnterior: { data: string; valorCentavos: number } | null
  /** "Total da fatura anterior" (centavos). */
  totalFaturaAnteriorCentavos: number | null
  /** Conferência da leitura com o total impresso. Ausente em documento lido antes desta conferência existir. */
  conferencia?: ConferenciaLancamentosItau
}

/** Resultado da conferência da leitura da fatura Itaú com o que o documento imprime. `divergente` e `nao-comprovada` nunca são apresentadas como leitura integral. */
export interface ConferenciaLancamentosItau {
  estado: 'exata' | 'divergente' | 'nao-comprovada' | 'sem-total'
  /** Total impresso dos lançamentos atuais menos a soma lida (centavos); `null` sem total impresso. */
  diferencaCentavos: number | null
  linhasNaoInterpretadas: number
  subtotaisDivergentes: number
}

/** A leitura não pode ser declarada integral: não fecha com o total impresso, ou há indício de lançamento não interpretado sem total para comprovar. */
export function ehLeituraItauNaoConferida(c: ConferenciaLancamentosItau | undefined | null): boolean {
  return c?.estado === 'divergente' || c?.estado === 'nao-comprovada'
}

/** Uma única extração produz os dois conjuntos de uma vez (mesmo PDF, mesmos fluxos) — mas os tipos continuam semanticamente separados; nunca somados. */
export interface ResultadoExtracaoFaturaItau {
  documentoFisicoId: string
  lancamentosCorrentes: RegistroExtraidoFaturaItau[]
  parcelasFuturas: ParcelaFuturaExtraida[]
  /**
   * Evidência ESTRUTURAL (achado de auditori): seções reconhecidas por `identificarTituloSecao` mas
   * fora do escopo extraído desta fatia (`'internacional'`/`'produtosServicos'`) que este documento REALMENTE
   * contém, com ao menos uma linha de lançamento dentro delas. Nunca um valor monetário nem contagem —
   * só QUAIS seções existem, para a UI declarar cobertura sem nunca confundir subtotal extraído com total
   * da fatura. Vazio quando o documento só tem "Lançamentos: compras e saques"/"parcelas futuras".
   */
  secoesNaoExtraidas: ('internacional' | 'produtosServicos')[]
  documento: EvidenciaDocumentoFaturaItau
}

/** Evidência do documento inteiro; vencimento/cobertura nunca são promovidos automaticamente a competência. */
export interface EvidenciaDocumentoFaturaSantander {
  titularObservado: string | null
  produtoObservado: string | null
  cartaoObservado: string | null
  vencimentoOriginal: string | null
  cobertura: { inicioOriginal: string; fimOriginal: string } | null
  /** O corpus não traz fechamento comprovável como campo inequívoco. */
  fechamentoOriginal: string | null
  resumoDeclarado: {
    despesasBrasil: number
    despesasExterior: number
    pagamentos: number
    creditos: number
  } | null
  reconciliacaoLancamentos: 'exata' | 'divergente' | 'indisponivel'
  /**
   * Presente só quando a leitura da IMAGEM foi acionada (camada de texto não conciliou). Resume o que a imagem confirmou, corrigiu ou deixou
   * incerto; o documento com qualquer linha corrigida/incerta/só-imagem permanece retido para decisão humana.
   */
  leituraImagem?: ResumoLeituraImagemSantander
}

/**
 * Situação de uma linha após conferir a camada de texto contra a imagem (OCR por coluna e por linha, mais verificação geométrica do sinal).
 * `confirmada`: camada e as duas leituras de imagem coincidem. `corrigida`: as duas leituras de imagem coincidem entre si e a camada diverge de
 * forma explicada por PERDA de dígito da camada (nunca por troca de dígito). `incerta`: sem prova suficiente — mantém a leitura da camada e lista os candidatos.
 * `somente-imagem`: linha visível na imagem e ausente da camada de texto — nunca vira proposta.
 */
export type SituacaoLeituraImagemSantander = 'confirmada' | 'corrigida' | 'incerta' | 'somente-imagem'

export interface LeituraImagemSantanderLinha {
  situacao: SituacaoLeituraImagemSantander
  /** Leituras verbatim por fonte (data e valor em módulo, como cada fonte leu). `null` quando a fonte não leu a linha. */
  camada: { data: string | null; valor: string | null } | null
  ocrColuna: { data: string | null; valor: string | null } | null
  ocrLinha: { data: string | null; valor: string | null } | null
  /** `negativo` só quando OCR por coluna, OCR por linha e a verificação geométrica do traço concordam. */
  sinal: 'negativo' | 'positivo' | 'nao-comprovado'
  /** Cada verificação do sinal (OCR por coluna, OCR por linha, traço geométrico): `true` = viu o traço negativo, `null` = não pôde decidir. */
  verificacaoSinal: { ocrColuna: boolean | null; ocrLinha: boolean | null; traco: boolean | null }
  motivo: string
  /** Só em linha NÃO confirmada (corrigida, incerta, só-imagem): recorte PNG (200 dpi, base64) da linha na fatura, para a revisão humana. */
  recortePngBase64?: string
}

export interface ResumoLeituraImagemSantander {
  linhasConfirmadas: number
  linhasCorrigidas: number
  linhasIncertas: number
  linhasSomenteImagem: number
  /** Soma por natureza lida APÓS a leitura por imagem, para o revisor comparar com o resumo impresso (nunca usada para ajustar valores). */
  residualDespesasCentavos: number | null
}

/** Situação do "VALOR TOTAL" impresso do cartão em que a linha foi lida: soma das linhas = subtotal, soma diferente, ou subtotal ilegível/ausente. */
export type SubtotalDoCartaoSantander = 'conferido' | 'divergente' | 'ausente'

export interface ParcelaInfoSantanderFatura {
  parcelaAtual: number
  totalParcelas: number
  textoOriginal: string
}

/**
 * Fatura Santander: cada linha mantém a data curta e a classificação
 * documental observada. Titular/cartão são evidência, nunca identidade
 * canônica. Pagamentos/créditos persistem, mas não viram proposta financeira.
 */
export interface RegistroExtraidoFaturaSantander {
  documentoFisicoId: string
  provenancia: import('../ingestion/santander-fatura/estrutura.js').ProvenienciaSantanderFatura
  natureza: import('../ingestion/santander-fatura/estrutura.js').NaturezaLancamentoSantanderFatura
  secaoOriginal: 'compras' | 'creditos' | 'parcelamentos' | 'despesas'
  titularObservado: string | null
  cartaoObservado: string | null
  /**
   * O cartão pela ORDEM DE LEITURA (cabeçalho vale até o próximo, atravessando coluna e página). Quando o `subtotalDoCartao` da linha é `conferido`, a ordem
   * de leitura É a atribuição (`cartaoObservado` a acompanha). Sem essa prova, e só em documento que NÃO concilia (retido para revisão), é uma sugestão para
   * o revisor: `cartaoObservado` continua sendo o estado por coluna.
   */
  cartaoPorOrdemDeLeitura?: string | null
  /** Titular do cabeçalho do cartão em ordem de leitura (acompanha `cartaoPorOrdemDeLeitura`). */
  titularPorOrdemDeLeitura?: string | null
  produtoObservado: string | null
  /** `dd/mm`, exatamente como a tabela comprova; o ano não é inferido. */
  dataOriginal: string
  descricaoOriginal: string
  parcela: ParcelaInfoSantanderFatura | null
  valorReais: number
  valorDolares: number | null
  internacional: boolean
  /** Células verbatim para auditoria da normalização, inclusive OCR textual degradado. */
  textoValorReaisOriginal: string
  textoValorDolaresOriginal: string | null
  /** Conferência do "VALOR TOTAL" impresso do cartão (parcelamentos + despesas) com a soma das linhas lidas em ordem de leitura; ausente em pagamentos/créditos. */
  subtotalDoCartao?: SubtotalDoCartaoSantander
  /** Só quando o subtotal provou a ordem de leitura e ela difere da coluna: o que a regra por coluna atribuiria (auditoria da correção). */
  cartaoPorColuna?: string | null
  titularPorColuna?: string | null
  /** O cartão por coluna e o por ordem de leitura não têm prova de subtotal, mas AS DUAS regras de cartão dão o mesmo efeito econômico: a dúvida é imaterial e vale a ordem de leitura. */
  cartaoImaterialPorRegra?: true
  /** Sem prova de subtotal e com efeito econômico diferente entre os candidatos: vale a ordem de leitura e a linha leva este AVISO informativo (não bloqueia). */
  cartaoNaoConferido?: true
  /** Só quando a leitura por imagem foi acionada para o documento; ausente em todo o resto (payload idêntico ao anterior). */
  leituraImagem?: LeituraImagemSantanderLinha
}

/** Bloco de um cartão na fatura: as linhas (por proveniência) lidas entre o cabeçalho do cartão e o "VALOR TOTAL" impresso, e esse subtotal em centavos. */
export interface BlocoDeCartaoSantander {
  linhas: string[]
  subtotalCentavos: number | null
}

export interface ResultadoExtracaoFaturaSantander {
  documentoFisicoId: string
  documento: EvidenciaDocumentoFaturaSantander
  registros: RegistroExtraidoFaturaSantander[]
  /** Só em memória (não persistido): permite provar o cartão de novo depois da leitura por imagem. */
  blocosDeCartao?: BlocoDeCartaoSantander[]
}

/**
 * Santander — extrato de conta corrente (PDF "Extrato Consolidado
 * Inteligente"). Mesma família conceitual de Banco A/C6: uma Transacao por
 * linha, sinal vem do "-" final observado após o valor (nunca de
 * heurística de descrição). Data é reconstruída por documento (só a
 * primeira transação do dia mostra a data; as seguintes herdam a última
 * data observada) — evidência estrutural do próprio layout, não inferência.
 */
export interface RegistroExtraidoContaCorrenteSantander {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** ISO yyyy-mm-dd. */
  dataLancamento: string
  /** Evidência bruta da linha de tipo/descrição (ex.: "PIX ENVIADO", "PAGAMENTO CARTAO CREDITO"). */
  descricaoLancamento: string
  /** Linha de complemento imediatamente abaixo (contraparte/detalhe) — `null` quando ausente. */
  complemento: string | null
  /** Decimal com sinal já resolvido pelo "-" final observado. */
  valorNormalizado: number
}

export interface ResultadoExtracaoContaCorrenteSantander {
  documentoFisicoId: string
  registros: RegistroExtraidoContaCorrenteSantander[]
  /** Conferência contra os saldos diários impressos no extrato. Só `conferida` autoriza declarar o documento organizado. */
  conferenciaSaldos: ConferenciaSaldosSantander
  /** Saldos diários impressos e lidos (evidência da conferência). */
  saldosImpressos: PontoSaldoImpresso[]
}

/**
 * XP — Posição Detalhada Histórica (xlsx). Diferente do BTG atual: o
 * próprio documento comprova `dataPosicao` (nunca do nome do arquivo) e o
 * titular (evidência real de conteúdo, não de nome de arquivo — situação
 * distinta de BTG, cujo titular só existe fora do documento). Escopo desta
 * fatia: só o bloco de fundos de investimento efetivamente presente nos
 * exemplares reais — outras classes de ativo, se surgirem em documentos
 * futuros, exigem nova análise antes de generalizar o schema.
 */
export interface RegistroExtraidoPosicaoXp {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** ISO yyyy-mm-dd — "Data da Posição Histórica" do cabeçalho do documento. */
  dataPosicao: string
  /** Número da conta como o documento declara. */
  numeroConta: string
  /** Nome do titular como o próprio documento declara (nunca do nome do arquivo). */
  titularObservado: string
  /** Classe do ativo (ex.: "Alternativos"), do cabeçalho do bloco — nunca inventada quando ausente. */
  classeAtivo: string
  nomeAtivo: string
  valorPosicao: number
  percentualAlocacao: number
  /** `null` no bloco Tesouro Direto: o layout (Total aplicado/Qtd./Disponível/Vencimento) não traz rentabilidade — ausência ≠ zero. */
  rentabilidadeLiquida: number | null
  rentabilidadeBruta: number | null
  /** `null` no Tesouro Direto: a coluna "Total aplicado" do documento não é custo confiável (vem R$ 0,00 para posição de R$ 14.400,42). */
  valorAplicado: number | null
  valorLiquido: number | null
}

/**
 * Bloco de classe cujo cabeçalho de colunas (mesma linha do banner
 * "{percentual}% | {Classe}", colunas B-G) não bate com o layout conhecido
 * de Fundos de Investimentos (Posição/% Alocação/Rentabilidade Líquida/
 * Rentabilidade Bruta/Valor aplicado/Valor líquido) — evidência real
 * (titular B Fev-2026): bloco "Tesouro Direto" usa Posição/% Alocação/Total
 * aplicado/Qtd./Disponível/Vencimento, um schema genuinamente diferente
 * (sem rentabilidade líquida/bruta). Preservado explicitamente como
 * evidência (nunca descartado silenciosamente, nunca forçado no schema de
 * Fundos com um percentual inventado) — capacidade de extração para esse
 * layout ainda não existe; as linhas desse bloco nunca viram
 * RegistroExtraidoPosicaoXp.
 */
export interface BlocoPosicaoXpIgnorado {
  provenancia: ProvenienciaEstrutural
  classeAtivo: string
  motivo: string
}

export interface ResultadoExtracaoPosicaoXp {
  documentoFisicoId: string
  registros: RegistroExtraidoPosicaoXp[]
  blocosIgnorados: BlocoPosicaoXpIgnorado[]
}

/**
 * Ativos (carteira consolidada de investimentos) — arquivo `.xls` que na
 * verdade é HTML exportado do Excel (auditoria pós-demo, corpus real
 * titulares A e B). Nenhuma marca/instituição comprovada no conteúdo. Os dois
 * exemplares reais têm colunas DIFERENTES (titular B tem "Operação"/"Corretora"
 * a mais) — por isso os campos exclusivos de um exemplar são sempre
 * `null` no outro, nunca aproximados. Sem `dataPosicao` (nenhuma evidência
 * de data no documento — nunca inferida do nome do arquivo/momento de
 * upload) e sem titular provado (mesma situação do BTG).
 */
export interface RegistroExtraidoAtivo {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Nome do ativo como o documento declara — inclui sufixos reais como "(vendido)", nunca removidos. */
  ativo: string
  /**
   * Precisão arbitrária (cotas de fundo) — nunca arredondada, não é valor
   * monetário. `null` quando o documento declara "-" (renda fixa real —
   * CRA/CRI/Debênture/LCA — onde "quantidade de cotas" não se aplica ou
   * não foi informada; comprovado no exemplar real, nunca aproximado).
   */
  quantidade: number | null
  precoMedio: number | null
  precoAquisicao: number | null
  /** Só no exemplar da titular B — "Comprado"/"Vendido". `null` quando a coluna não existe no documento. */
  operacao: string | null
  /** Só no exemplar da titular B. `null` quando a coluna não existe no documento. */
  corretora: string | null
  /** "CALL"/"PUT" para opções — `null` para ativo comum. */
  opcao: string | null
  valorInvestido: number
  precoAtual: number | null
  valorAtual: number
  /** Ganho/perda como o PRÓPRIO documento declara — nunca calculado pelo Aureon. */
  ganho: number
  percentualGanho: number
  setor: string
}

export interface ResultadoExtracaoAtivos {
  documentoFisicoId: string
  registros: RegistroExtraidoAtivo[]
}

/**
 * Operações Finalizadas (Resultado Realizado) — arquivo `.xls` que na
 * verdade é HTML exportado do Excel, mesmo truque físico de Ativos.
 * Auditoria read-only do único exemplar real ("Operações Finalizadas
 * titular A até 24-08.xls") confirmou: `Data` é evidência temporal real POR
 * OPERAÇÃO (diferente de BTG/Ativos, que não têm essa evidência); `Corretora`
 * é só o rótulo de conta/canal declarado pela fonte — NUNCA Titular nem
 * instituição normalizada (o exemplar real tem valores como "(Pending)"/
 * "(Automático)"/"NectonOldOld", confirmando que não é um nome de
 * instituição limpo); `Resultado`/`% Resultado` são valores DECLARADOS pela
 * fonte (dependem de um motor de custo médio fora do alcance desta
 * extração) — nunca recalculados aqui. `tipo`/`operacao` são vocabulário
 * ABERTO, preservados verbatim — nunca validados contra uma lista fechada
 * nem convertidos para uma categoria inventada (um valor novo e legítimo
 * observado num export futuro nunca deve derrubar a extração).
 *
 * Duas linhas 100% idênticas no documento (confirmado existirem no
 * exemplar real) permanecem dois RegistroExtraido distintos — identidade é
 * posicional (`provenancia`/`ordem` na extração), nunca por conteúdo.
 */
export interface RegistroExtraidoOperacaoFinalizada {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /** Coluna "Ativo" — identificador do instrumento tal como o documento fornece. */
  ativo: string
  /** Coluna "Operação" — vocabulário aberto ("Comprado"/"Vendido" no exemplar real), preservado verbatim. */
  operacao: string
  /** ISO yyyy-mm-dd — coluna "Data", evidência temporal real da própria operação. */
  data: string
  /** Coluna "Tipo" — vocabulário aberto (classe do ativo/operação), preservado verbatim, nunca validado contra enum fechado. */
  tipo: string
  /** Coluna "Corretora" — rótulo de conta/canal declarado pela fonte. Nunca Titular, nunca instituição normalizada. */
  corretora: string
  /** `null` quando o documento declara "-" (Renda Fixa/Fundos reais, onde "preço unitário" não se aplica). */
  precoMedio: number | null
  /** `null` quando o documento declara "-" (mesmos casos de Renda Fixa/Fundos). */
  quantidade: number | null
  /**
   * `null` quando o documento declara "-" (mesmos casos de Renda Fixa/
   * Fundos). Precisão decimal VARIÁVEL nesta coluna (achado real: 2 das
   * 1950 linhas têm 6 casas — ver a validação contra documentos reais, fora do repositório) —
   * este `number` é uma
   * conveniência de leitura; cálculo sensível à precisão deve usar
   * `precoLiquidacaoTextoDeclarado`, nunca este float.
   */
  precoLiquidacao: number | null
  /**
   * Texto decimal EXATO declarado pela fonte para "Preço Liquidação", sem
   * nenhuma conversão/arredondamento — preserva a precisão real (inclusive
   * casos com mais de 2 casas) para uso futuro em cálculo sensível à
   * precisão, nunca `number`/float nesse caso. `null` quando o documento
   * declara "-".
   */
  precoLiquidacaoTextoDeclarado: string | null
  /** Coluna "Total Liquidação" — já líquido de custos não visíveis em nenhuma outra coluna; sempre presente no exemplar real. */
  totalLiquidacao: number
  /** Coluna "Resultado" — ganho/perda DECLARADO pela fonte; nunca recalculado. Sempre presente no exemplar real. */
  resultado: number
  /** Coluna "% Resultado" — percentual DECLARADO pela fonte; nunca recalculado. Sempre presente no exemplar real. */
  percentualResultado: number
}

export interface ResultadoExtracaoOperacoesFinalizadas {
  documentoFisicoId: string
  registros: RegistroExtraidoOperacaoFinalizada[]
}

/**
 * BTG — capacidade `fluxos-conta`: movimentos da aba "Conta Corrente > Movimentações" que
 * cruzam a fronteira da conta (PIX, CIP/TED, transferência entre contas BTG, aplicação/resgate de
 * fundo, emissão de renda fixa). EVIDÊNCIA DOCUMENTAL pura: `meio` é só a forma documental da
 * descrição e `sentido` só o sinal de "Movimentação R$". Nenhuma semântica financeira (aporte,
 * retirada, transferência interna, receita, despesa) é atribuída aqui — isso é decisão humana
 * posterior, registrada à parte e nunca sobre esta evidência.
 */
export type MeioFluxoContaBtg =
  | 'pix'
  | 'cip'
  | 'transferencia-btg-envio'
  | 'transferencia-btg-recebimento'
  | 'fundo-aplicacao'
  | 'fundo-resgate'
  | 'renda-fixa-emissao'

export type SentidoFluxoContaBtg = 'entrada' | 'saida'

export interface RegistroExtraidoFluxoContaBtg {
  documentoFisicoId: string
  provenancia: ProvenienciaEstrutural
  /**
   * Só o ativo movimentado (nome do fundo ou emissão de renda fixa), quando a descrição traz — `null` para PIX, CIP e
   * transferência entre contas. A descrição verbatim NÃO é persistida: nesses meios ela traz o nome da contraparte
   * (dado pessoal, que pode ser o próprio titular). A origem fica rastreável por documento + linha; o texto original
   * continua na cópia retida e cifrada do documento.
   */
  detalheAtivo: string | null
  meio: MeioFluxoContaBtg
  /** ISO yyyy-mm-dd — coluna "Data" da própria Conta Corrente. */
  data: string
  /** Sinal de "Movimentação R$": positivo = entrada na conta, negativo = saída. Nunca interpretado como aporte/retirada. */
  sentido: SentidoFluxoContaBtg
  /** Valor ABSOLUTO em reais, como o documento traz (o sentido está em `sentido`). */
  valor: number
  /**
   * PIX/CIP: a contraparte da descrição é, por igualdade de nome normalizado, o PRÓPRIO titular da Capa deste extrato (movimento entre contas do mesmo
   * titular). É só um indicador: o nome da contraparte nunca é persistido. Ausente quando não se aplica ou a Capa não traz um nome inequívoco.
   */
  contraparteEhTitular?: boolean
}

export type MotivoLinhaFluxoIgnorada = 'forma-fluxo-nao-reconhecida' | 'forma-renda-fixa-nao-observada'

/** Linha com aparência de fluxo de fronteira que esta capacidade deliberadamente NÃO extrai. Só motivo + proveniência (nunca valor). */
export interface LinhaFluxoIgnorada {
  provenancia: ProvenienciaEstrutural
  motivo: MotivoLinhaFluxoIgnorada
}

export interface ResultadoExtracaoFluxosContaBtg {
  documentoFisicoId: string
  registros: RegistroExtraidoFluxoContaBtg[]
  ignorados: LinhaFluxoIgnorada[]
}
