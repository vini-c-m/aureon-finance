import { NATUREZAS_PROPOSTA_SANTANDER } from '../domain/revisao-fatura-santander.js'
/**
 * Validadores mínimos, específicos por discriminador — nunca um framework
 * de schema genérico (F2-A §7/§ ponto 7 da aprovação). `payload_json` e
 * `provenancia_json` já têm `CHECK(json_valid(...))` no banco (sintaxe
 * JSON válida), mas isso não garante a FORMA esperada — corrupção,
 * migração futura mal feita ou escrita fora da aplicação poderiam gravar
 * um JSON sintaticamente válido e semanticamente errado. Por isso nenhuma
 * leitura converte `JSON.parse(...)` direto num tipo de domínio sem passar
 * por um destes validadores primeiro.
 */

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function ehStringOuNull(v: unknown): boolean {
  return v === null || typeof v === 'string'
}

function ehNumeroOuNull(v: unknown): boolean {
  return v === null || typeof v === 'number'
}

function ehJanelaRetorno(v: unknown): boolean {
  return ehObjeto(v) && ehNumeroOuNull(v['fundo']) && ehNumeroOuNull(v['benchmark'])
}

export class PayloadPersistidoInvalidoError extends Error {}

// ---------------------------------------------------------------------------
// Proveniência
// ---------------------------------------------------------------------------

export function validarProvenanciaEstrutural(v: unknown): boolean {
  return ehObjeto(v) && typeof v['aba'] === 'string' && typeof v['linha'] === 'number'
}

export function validarProvenanciaItau(v: unknown): boolean {
  return (
    ehObjeto(v) &&
    typeof v['pagina'] === 'number' &&
    (v['coluna'] === 'esquerda' || v['coluna'] === 'direita') &&
    typeof v['indiceLinha'] === 'number'
  )
}

// ---------------------------------------------------------------------------
// Parcela (valor aninhado usado por c6-fatura e itau-fatura)
// ---------------------------------------------------------------------------

function validarParcelaC6(v: unknown): boolean {
  if (!ehObjeto(v)) return false
  if (v['tipo'] === 'unica') return typeof v['textoOriginal'] === 'string'
  if (v['tipo'] === 'parcelada') {
    return (
      typeof v['parcelaAtual'] === 'number' &&
      typeof v['totalParcelas'] === 'number' &&
      typeof v['textoOriginal'] === 'string'
    )
  }
  return false
}

function validarParcelaItauOuNull(v: unknown): boolean {
  if (v === null) return true
  return (
    ehObjeto(v) &&
    typeof v['parcelaAtual'] === 'number' &&
    typeof v['totalParcelas'] === 'number' &&
    typeof v['textoOriginal'] === 'string'
  )
}

const NATUREZAS_SANTANDER_FATURA = ['compra', 'saque', 'pagamento', 'credito-nao-classificado', 'encargo', 'tarifa']

function validarParcelaSantanderOuNull(v: unknown): boolean {
  return validarParcelaItauOuNull(v)
}

// ---------------------------------------------------------------------------
// registro_extraido.payload_json, por tipo
// ---------------------------------------------------------------------------

export const VALIDADORES_REGISTRO: Readonly<Record<string, (v: unknown) => boolean>> = {
  'banco-a-conta-corrente': (v) =>
    ehObjeto(v) &&
    typeof v['dataLancamento'] === 'string' &&
    typeof v['descricaoLancamento'] === 'string' &&
    ehStringOuNull(v['detalheLancamento']) &&
    ehStringOuNull(v['identificadorDocumentoBanco']) &&
    typeof v['valorNormalizado'] === 'number' &&
    (v['direcaoDeclarada'] === null || v['direcaoDeclarada'] === 'Entrada' || v['direcaoDeclarada'] === 'Saida'),

  'movimentacao-manual': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricao'] === 'string' &&
    typeof v['valorNormalizado'] === 'number' &&
    ehStringOuNull(v['instituicao']),

  'btg-posicao-acoes': (v) =>
    ehObjeto(v) &&
    typeof v['codigoAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['quantidade'] === 'number' &&
    typeof v['precoFechamento'] === 'number' &&
    ehNumeroOuNull(v['precoMedio']) &&
    typeof v['saldoBruto'] === 'number',

  'btg-receita-transito': (v) =>
    ehObjeto(v) &&
    typeof v['descricao'] === 'string' &&
    (v['tipoProvento'] === 'Dividendo' || v['tipoProvento'] === 'JurosSobreCapital') &&
    ehStringOuNull(v['dataLiquidacao']) &&
    typeof v['valor'] === 'number',

  'btg-sumario': (v) =>
    ehObjeto(v) &&
    typeof v['dataFim'] === 'string' &&
    Array.isArray(v['mercados']) &&
    typeof v['totalBruto'] === 'number',

  'btg-fundos-documento': (v) =>
    ehObjeto(v) &&
    typeof v['contaId'] === 'string' &&
    typeof v['contaMascarada'] === 'string' &&
    typeof v['periodoInicio'] === 'string' &&
    typeof v['periodoFim'] === 'string' &&
    typeof v['emitidoEm'] === 'string',

  'btg-retorno-fundo': (v) =>
    ehObjeto(v) &&
    typeof v['nomeFundo'] === 'string' &&
    ehStringOuNull(v['benchmark']) &&
    ehJanelaRetorno(v['mes']) &&
    ehJanelaRetorno(v['ano']) &&
    ehJanelaRetorno(v['dozeMeses']) &&
    (v['posicao'] === null ||
      (ehObjeto(v['posicao']) &&
        ehNumeroOuNull(v['posicao']['saldoAnterior']) &&
        typeof v['posicao']['variacaoNominal'] === 'number' &&
        typeof v['posicao']['saldoLiquido'] === 'number' &&
        typeof v['posicao']['dataReferencia'] === 'string')) &&
    ehNumeroOuNull(v['aplicacoesLiquidas']) &&
    ehNumeroOuNull(v['resgatesLiquidos']),

  'btg-renda-recebida-conta-corrente': (v) =>
    ehObjeto(v) &&
    typeof v['descricaoOriginal'] === 'string' &&
    (v['natureza'] === 'Dividendo' || v['natureza'] === 'JurosSobreCapital' || v['natureza'] === 'RendimentoFii' || v['natureza'] === 'RendimentoAcao') &&
    typeof v['dataCredito'] === 'string' &&
    typeof v['valorCreditado'] === 'number' &&
    ehStringOuNull(v['ticker']) &&
    // Subtipo e prova só existem juntos, só em JCP com ticker (JCP sem qualificação comprovado pelo razão "Movimentação > Ações").
    (v['modalidade'] === undefined && v['comprovacao'] === undefined ||
      v['modalidade'] === 'nao-informada' &&
        v['natureza'] === 'JurosSobreCapital' &&
        typeof v['ticker'] === 'string' &&
        ehObjeto(v['comprovacao']) &&
        typeof v['comprovacao']['aba'] === 'string' &&
        typeof v['comprovacao']['linha'] === 'number'),

  /** Mesmo formato, mas `naturezaBase` — a qualificação À Vista/Aluguel só existe após decisão humana registrada em `renda_pendente_qualificacao_decisao`. */
  'btg-renda-pendente-qualificacao': (v) =>
    ehObjeto(v) &&
    typeof v['descricaoOriginal'] === 'string' &&
    (v['naturezaBase'] === 'Dividendo' || v['naturezaBase'] === 'JurosSobreCapital' || v['naturezaBase'] === 'RendimentoFii') &&
    typeof v['dataCredito'] === 'string' &&
    typeof v['valorCreditado'] === 'number' &&
    ehStringOuNull(v['ticker']),

  /** Pacote 4 ETAPA 3: remuneração do empréstimo e seus descontos — `valor` sempre em módulo. */
  'btg-aluguel-acoes-conta-corrente': (v) =>
    ehObjeto(v) &&
    typeof v['descricaoOriginal'] === 'string' &&
    (v['componente'] === 'TaxaRemuneracao' || v['componente'] === 'Ir' || v['componente'] === 'Emolumentos' || v['componente'] === 'Corretagem' || v['componente'] === 'ReembolsoCustodia') &&
    typeof v['dataCredito'] === 'string' &&
    typeof v['valor'] === 'number' &&
    v['valor'] > 0 &&
    ehStringOuNull(v['ticker']),

  'btg-fluxo-conta-corrente': (v) =>
    ehObjeto(v) &&
    ehStringOuNull(v['detalheAtivo']) &&
    (v['meio'] === 'pix' ||
      v['meio'] === 'cip' ||
      v['meio'] === 'transferencia-btg-envio' ||
      v['meio'] === 'transferencia-btg-recebimento' ||
      v['meio'] === 'fundo-aplicacao' ||
      v['meio'] === 'fundo-resgate' ||
      v['meio'] === 'renda-fixa-emissao') &&
    typeof v['data'] === 'string' &&
    (v['sentido'] === 'entrada' || v['sentido'] === 'saida') &&
    typeof v['valor'] === 'number' &&
    v['valor'] > 0,

  'btg-posicao-renda-fixa': (v) =>
    ehObjeto(v) &&
    typeof v['classeAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['codigoAtivo'] === 'string' &&
    typeof v['dataEmissao'] === 'string' &&
    typeof v['dataVencimento'] === 'string' &&
    typeof v['liquidez'] === 'string' &&
    ehNumeroOuNull(v['diasCarenciaLiquidez']) &&
    ehStringOuNull(v['dataInicialLiquidez']) &&
    typeof v['taxa'] === 'string' &&
    typeof v['quantidade'] === 'number' &&
    typeof v['preco'] === 'number' &&
    typeof v['saldoBruto'] === 'number',

  'btg-sumario-completo': (v) =>
    ehObjeto(v) && Array.isArray(v['datas']) && Array.isArray(v['mercados']) && ehObjeto(v['totais']),

  'btg-transito-lancamento': (v) =>
    ehObjeto(v) && ehStringOuNull(v['dataLiquidacao']) && typeof v['descricao'] === 'string' && typeof v['valor'] === 'number' && typeof v['natureza'] === 'string',

  'btg-transito-total': (v) => ehObjeto(v) && typeof v['totalImpresso'] === 'number',

  'btg-saldo-conta-corrente': (v) =>
    ehObjeto(v) &&
    typeof v['dataPosicao'] === 'string' &&
    typeof v['saldoPosicao'] === 'number' &&
    ehStringOuNull(v['dataSaldoAnterior']) &&
    ehNumeroOuNull(v['saldoAnterior']) &&
    ehNumeroOuNull(v['totalCreditos']) &&
    ehNumeroOuNull(v['totalDebitos']),

  'btg-aluguel-resultado': (v) =>
    ehObjeto(v) && typeof v['codigo'] === 'string' && typeof v['quantidade'] === 'number' && typeof v['posicao'] === 'string' && typeof v['valorContratado'] === 'number' && ehNumeroOuNull(v['resultadoAcumuladoLiquido']),

  'btg-aluguel-total': (v) => ehObjeto(v) && ehNumeroOuNull(v['valorContratadoImpresso']) && ehNumeroOuNull(v['resultadoAcumuladoImpresso']),

  'btg-posicao-opcoes': (v) =>
    ehObjeto(v) &&
    typeof v['codigo'] === 'string' &&
    typeof v['ativoReferencia'] === 'string' &&
    typeof v['quantidade'] === 'number' &&
    typeof v['precoExercicio'] === 'number' &&
    typeof v['dataExercicio'] === 'string' &&
    typeof v['tipo'] === 'string' &&
    typeof v['posicao'] === 'string' &&
    typeof v['premioMercado'] === 'number' &&
    typeof v['valorMercado'] === 'number' &&
    ehNumeroOuNull(v['precoPremio']),

  'btg-posicao-previdencia': (v) =>
    ehObjeto(v) &&
    typeof v['origemAba'] === 'string' &&
    typeof v['certificado'] === 'string' &&
    typeof v['produto'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    ehStringOuNull(v['cnpj']) &&
    typeof v['dataReferencia'] === 'string' &&
    typeof v['quantidadeCotas'] === 'number' &&
    typeof v['cotacaoAtual'] === 'number' &&
    typeof v['saldoBruto'] === 'number',

  'btg-posicao-fundos': (v) =>
    ehObjeto(v) &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['dataReferencia'] === 'string' &&
    ehNumeroOuNull(v['saldoLiquidoAnterior']) &&
    typeof v['quantidadeCotas'] === 'number' &&
    typeof v['cotacaoAtual'] === 'number' &&
    typeof v['saldoBruto'] === 'number' &&
    ehNumeroOuNull(v['provisaoIr']) &&
    ehNumeroOuNull(v['provisaoIof']) &&
    typeof v['saldoLiquido'] === 'number' &&
    typeof v['variacaoNominal'] === 'number',

  'c6-conta-corrente': (v) =>
    ehObjeto(v) &&
    typeof v['dataLancamento'] === 'string' &&
    typeof v['dataContabil'] === 'string' &&
    typeof v['titulo'] === 'string' &&
    ehStringOuNull(v['descricao']) &&
    typeof v['entrada'] === 'number' &&
    typeof v['saida'] === 'number' &&
    typeof v['valorNormalizado'] === 'number' &&
    (v['direcao'] === 'Entrada' || v['direcao'] === 'Saida'),

  'c6-fatura': (v) =>
    ehObjeto(v) &&
    typeof v['dataCompra'] === 'string' &&
    typeof v['finalCartao'] === 'string' &&
    ehStringOuNull(v['categoriaEmissor']) &&
    typeof v['descricao'] === 'string' &&
    validarParcelaC6(v['parcela']) &&
    typeof v['valorDolares'] === 'number' &&
    typeof v['cotacaoReais'] === 'number' &&
    typeof v['internacional'] === 'boolean' &&
    typeof v['valorReais'] === 'number' &&
    (v['sinalValor'] === 'Positivo' || v['sinalValor'] === 'Negativo'),

  'itau-fatura-corrente': (v) =>
    ehObjeto(v) &&
    ehStringOuNull(v['portadorObservado']) &&
    typeof v['dataBruta'] === 'string' &&
    typeof v['estabelecimento'] === 'string' &&
    ehStringOuNull(v['linhaComplementar']) &&
    typeof v['valorReais'] === 'number' &&
    validarParcelaItauOuNull(v['parcela']),

  'itau-fatura-parcela-futura': (v) =>
    ehObjeto(v) &&
    ehStringOuNull(v['portadorObservado']) &&
    typeof v['dataBruta'] === 'string' &&
    typeof v['estabelecimento'] === 'string' &&
    typeof v['valorReais'] === 'number' &&
    validarParcelaItauOuNull(v['parcela']),

  'santander-fatura-documento': (v) =>
    ehObjeto(v) &&
    ehStringOuNull(v['titularObservado']) &&
    ehStringOuNull(v['produtoObservado']) &&
    ehStringOuNull(v['cartaoObservado']) &&
    ehStringOuNull(v['vencimentoOriginal']) &&
    (v['cobertura'] === null ||
      (ehObjeto(v['cobertura']) && typeof v['cobertura']['inicioOriginal'] === 'string' && typeof v['cobertura']['fimOriginal'] === 'string')) &&
    ehStringOuNull(v['fechamentoOriginal']) &&
    (v['resumoDeclarado'] === null ||
      (ehObjeto(v['resumoDeclarado']) && typeof v['resumoDeclarado']['despesasBrasil'] === 'number' &&
        typeof v['resumoDeclarado']['despesasExterior'] === 'number' && typeof v['resumoDeclarado']['pagamentos'] === 'number' &&
        typeof v['resumoDeclarado']['creditos'] === 'number')) &&
    ['exata', 'divergente', 'indisponivel'].includes(String(v['reconciliacaoLancamentos'])),

  'santander-fatura-lancamento': (v) =>
    ehObjeto(v) &&
    NATUREZAS_SANTANDER_FATURA.includes(String(v['natureza'])) &&
    ['compras', 'creditos', 'parcelamentos', 'despesas'].includes(String(v['secaoOriginal'])) &&
    ehStringOuNull(v['titularObservado']) &&
    ehStringOuNull(v['cartaoObservado']) &&
    ehStringOuNull(v['produtoObservado']) &&
    typeof v['dataOriginal'] === 'string' &&
    typeof v['descricaoOriginal'] === 'string' &&
    validarParcelaSantanderOuNull(v['parcela']) &&
    typeof v['valorReais'] === 'number' &&
    ehNumeroOuNull(v['valorDolares']) &&
    typeof v['internacional'] === 'boolean' &&
    typeof v['textoValorReaisOriginal'] === 'string' &&
    ehStringOuNull(v['textoValorDolaresOriginal']),

  'santander-conta-corrente': (v) =>
    ehObjeto(v) &&
    typeof v['dataLancamento'] === 'string' &&
    typeof v['descricaoLancamento'] === 'string' &&
    ehStringOuNull(v['complemento']) &&
    typeof v['valorNormalizado'] === 'number',

  'xp-posicao-fundo': (v) =>
    ehObjeto(v) &&
    typeof v['dataPosicao'] === 'string' &&
    typeof v['numeroConta'] === 'string' &&
    typeof v['titularObservado'] === 'string' &&
    typeof v['classeAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['valorPosicao'] === 'number' &&
    typeof v['percentualAlocacao'] === 'number' &&
    ehNumeroOuNull(v['rentabilidadeLiquida']) &&
    ehNumeroOuNull(v['rentabilidadeBruta']) &&
    ehNumeroOuNull(v['valorAplicado']) &&
    ehNumeroOuNull(v['valorLiquido']),

  'ativos-posicao': (v) =>
    ehObjeto(v) &&
    typeof v['ativo'] === 'string' &&
    ehNumeroOuNull(v['quantidade']) &&
    ehNumeroOuNull(v['precoMedio']) &&
    ehNumeroOuNull(v['precoAquisicao']) &&
    ehStringOuNull(v['operacao']) &&
    ehStringOuNull(v['corretora']) &&
    ehStringOuNull(v['opcao']) &&
    typeof v['valorInvestido'] === 'number' &&
    ehNumeroOuNull(v['precoAtual']) &&
    typeof v['valorAtual'] === 'number' &&
    typeof v['ganho'] === 'number' &&
    typeof v['percentualGanho'] === 'number' &&
    typeof v['setor'] === 'string',

  'operacao-finalizada': (v) =>
    ehObjeto(v) &&
    typeof v['ativo'] === 'string' &&
    typeof v['operacao'] === 'string' &&
    typeof v['data'] === 'string' &&
    typeof v['tipo'] === 'string' &&
    typeof v['corretora'] === 'string' &&
    ehNumeroOuNull(v['precoMedio']) &&
    ehNumeroOuNull(v['quantidade']) &&
    ehNumeroOuNull(v['precoLiquidacao']) &&
    ehStringOuNull(v['precoLiquidacaoTextoDeclarado']) &&
    typeof v['totalLiquidacao'] === 'number' &&
    typeof v['resultado'] === 'number' &&
    typeof v['percentualResultado'] === 'number'
}

// ---------------------------------------------------------------------------
// item_proposto.payload_json, por tipo
// ---------------------------------------------------------------------------

export const VALIDADORES_PROPOSTA: Readonly<Record<string, (v: unknown) => boolean>> = {
  'lancamento-banco-a': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricaoLancamento'] === 'string' &&
    ehStringOuNull(v['detalheLancamento']) &&
    ehStringOuNull(v['identificadorDocumentoBanco']) &&
    typeof v['valor'] === 'number' &&
    (v['direcaoDeclarada'] === null || v['direcaoDeclarada'] === 'Entrada' || v['direcaoDeclarada'] === 'Saida'),

  'posicao-btg': (v) =>
    ehObjeto(v) &&
    typeof v['codigoAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['quantidade'] === 'number' &&
    typeof v['precoFechamento'] === 'number' &&
    ehNumeroOuNull(v['precoMedio']) &&
    typeof v['saldoBruto'] === 'number',

  'receita-btg': (v) =>
    ehObjeto(v) &&
    typeof v['descricao'] === 'string' &&
    (v['tipoProvento'] === 'Dividendo' || v['tipoProvento'] === 'JurosSobreCapital') &&
    ehStringOuNull(v['dataLiquidacao']) &&
    typeof v['valor'] === 'number',

  'posicao-btg-renda-fixa': (v) =>
    ehObjeto(v) &&
    typeof v['classeAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['codigoAtivo'] === 'string' &&
    typeof v['dataEmissao'] === 'string' &&
    typeof v['dataVencimento'] === 'string' &&
    typeof v['liquidez'] === 'string' &&
    ehNumeroOuNull(v['diasCarenciaLiquidez']) &&
    ehStringOuNull(v['dataInicialLiquidez']) &&
    typeof v['taxa'] === 'string' &&
    typeof v['quantidade'] === 'number' &&
    typeof v['preco'] === 'number' &&
    typeof v['saldoBruto'] === 'number',

  'posicao-btg-fundos': (v) =>
    ehObjeto(v) &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['dataReferencia'] === 'string' &&
    ehNumeroOuNull(v['saldoLiquidoAnterior']) &&
    typeof v['quantidadeCotas'] === 'number' &&
    typeof v['cotacaoAtual'] === 'number' &&
    typeof v['saldoBruto'] === 'number' &&
    ehNumeroOuNull(v['provisaoIr']) &&
    ehNumeroOuNull(v['provisaoIof']) &&
    typeof v['saldoLiquido'] === 'number' &&
    typeof v['variacaoNominal'] === 'number',

  'lancamento-c6': (v) =>
    ehObjeto(v) &&
    typeof v['dataPrincipal'] === 'string' &&
    typeof v['dataContabil'] === 'string' &&
    typeof v['titulo'] === 'string' &&
    ehStringOuNull(v['descricao']) &&
    typeof v['valor'] === 'number' &&
    (v['direcao'] === 'Entrada' || v['direcao'] === 'Saida'),

  'lancamento-fatura-c6': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricao'] === 'string' &&
    ehStringOuNull(v['categoriaEmissor']) &&
    validarParcelaC6(v['parcela']) &&
    typeof v['valorReais'] === 'number' &&
    (v['sinalValor'] === 'Positivo' || v['sinalValor'] === 'Negativo') &&
    typeof v['internacional'] === 'boolean' &&
    typeof v['valorDolares'] === 'number',

  'lancamento-fatura-itau': (v) =>
    ehObjeto(v) &&
    ehStringOuNull(v['portadorObservado']) &&
    typeof v['data'] === 'string' &&
    typeof v['descricao'] === 'string' &&
    typeof v['valorReais'] === 'number' &&
    validarParcelaItauOuNull(v['parcela']),

  'lancamento-fatura-santander': (v) =>
    ehObjeto(v) &&
    (NATUREZAS_PROPOSTA_SANTANDER as readonly string[]).includes(String(v['natureza'])) &&
    ehStringOuNull(v['titularObservado']) &&
    ehStringOuNull(v['cartaoObservado']) &&
    ehStringOuNull(v['produtoObservado']) &&
    typeof v['dataOriginal'] === 'string' &&
    typeof v['descricao'] === 'string' &&
    validarParcelaSantanderOuNull(v['parcela']) &&
    typeof v['valorReais'] === 'number' &&
    ehNumeroOuNull(v['valorDolares']) &&
    typeof v['internacional'] === 'boolean',

  'lancamento-santander': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricaoLancamento'] === 'string' &&
    ehStringOuNull(v['complemento']) &&
    typeof v['valor'] === 'number',

  'lancamento-manual': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricaoLancamento'] === 'string' &&
    ehStringOuNull(v['complemento']) &&
    ehStringOuNull(v['instituicao']) &&
    typeof v['valor'] === 'number',

  'posicao-xp': (v) =>
    ehObjeto(v) &&
    typeof v['dataPosicao'] === 'string' &&
    typeof v['numeroConta'] === 'string' &&
    typeof v['titularObservado'] === 'string' &&
    typeof v['classeAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['valorPosicao'] === 'number' &&
    typeof v['percentualAlocacao'] === 'number' &&
    ehNumeroOuNull(v['rentabilidadeLiquida']) &&
    ehNumeroOuNull(v['rentabilidadeBruta']) &&
    ehNumeroOuNull(v['valorAplicado']) &&
    ehNumeroOuNull(v['valorLiquido']),

  'posicao-ativos': (v) =>
    ehObjeto(v) &&
    typeof v['ativo'] === 'string' &&
    ehNumeroOuNull(v['quantidade']) &&
    ehNumeroOuNull(v['precoMedio']) &&
    ehNumeroOuNull(v['precoAquisicao']) &&
    ehStringOuNull(v['operacao']) &&
    ehStringOuNull(v['corretora']) &&
    ehStringOuNull(v['opcao']) &&
    typeof v['valorInvestido'] === 'number' &&
    ehNumeroOuNull(v['precoAtual']) &&
    typeof v['valorAtual'] === 'number' &&
    typeof v['ganho'] === 'number' &&
    typeof v['percentualGanho'] === 'number' &&
    typeof v['setor'] === 'string',

  'operacao-finalizada': (v) =>
    ehObjeto(v) &&
    typeof v['ativo'] === 'string' &&
    typeof v['operacao'] === 'string' &&
    typeof v['data'] === 'string' &&
    typeof v['tipo'] === 'string' &&
    typeof v['corretora'] === 'string' &&
    ehNumeroOuNull(v['precoMedio']) &&
    ehNumeroOuNull(v['quantidade']) &&
    ehNumeroOuNull(v['precoLiquidacao']) &&
    ehStringOuNull(v['precoLiquidacaoTextoDeclarado']) &&
    typeof v['totalLiquidacao'] === 'number' &&
    typeof v['resultado'] === 'number' &&
    typeof v['percentualResultado'] === 'number'
}

/** Faz `JSON.parse` e valida a forma pelo discriminador antes de confiar no resultado como objeto de domínio. */
export function lerPayloadValidado<T>(
  json: string,
  tipo: string,
  validadores: Readonly<Record<string, (v: unknown) => boolean>>
): T {
  let bruto: unknown
  try {
    bruto = JSON.parse(json)
  } catch {
    throw new PayloadPersistidoInvalidoError(`payload_json não é JSON válido para tipo "${tipo}"`)
  }
  const validador = validadores[tipo]
  if (!validador) {
    throw new PayloadPersistidoInvalidoError(`nenhum validador registrado para tipo "${tipo}"`)
  }
  if (!validador(bruto)) {
    throw new PayloadPersistidoInvalidoError(`payload persistido não corresponde à forma esperada do tipo "${tipo}"`)
  }
  return bruto as T
}
