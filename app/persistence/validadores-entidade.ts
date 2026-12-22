import { NATUREZAS_PROPOSTA_SANTANDER } from '../domain/revisao-fatura-santander.js'
/**
 * Validadores mínimos por discriminador para `entidade_definitiva.payload_json`
 *  — mesmo princípio de `validadores-payload.ts`/`validadores-decisao.ts`
 * `CHECK(json_valid(...))` garante sintaxe, isto garante forma. Chave é o
 * `item_proposto.tipo` de ORIGEM (join necessário — `entidade_definitiva.tipo`
 * só distingue as 3 famílias, não os 4 formatos de Transacao).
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
function ehInteiroOuNull(v: unknown): boolean {
  return v === null || (typeof v === 'number' && Number.isInteger(v))
}
const ehDecimalExato = (x: unknown): boolean => typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x)
/** Preço unitário obrigatório = centavos inteiros OU (centavos nulos E a forma decimal exata observada). Totais nunca usam esta forma. */
function precoObrigatorio(v: Record<string, unknown>, campo: string): boolean {
  const c = v[`${campo}Centavos`]
  return (typeof c === 'number' && Number.isInteger(c)) || (c === null && ehDecimalExato(v[`${campo}Exato`]))
}
/** A forma exata é opcional e só vale quando o centavo é nulo. */
function exatoOpcional(v: Record<string, unknown>, campo: string): boolean {
  const e = v[`${campo}Exato`]
  return e === undefined || (ehDecimalExato(e) && v[`${campo}Centavos`] === null)
}

export class PayloadEntidadeInvalidoError extends Error {}

export const VALIDADORES_ENTIDADE: Readonly<Record<string, (v: unknown) => boolean>> = {
  'lancamento-banco-a': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricaoLancamento'] === 'string' &&
    ehStringOuNull(v['detalheLancamento']) &&
    ehStringOuNull(v['identificadorDocumentoBanco']) &&
    (v['direcaoDeclarada'] === null || v['direcaoDeclarada'] === 'Entrada' || v['direcaoDeclarada'] === 'Saida'),

  'lancamento-c6': (v) =>
    ehObjeto(v) &&
    typeof v['dataPrincipal'] === 'string' &&
    typeof v['dataContabil'] === 'string' &&
    typeof v['titulo'] === 'string' &&
    ehStringOuNull(v['descricao']) &&
    (v['direcao'] === 'Entrada' || v['direcao'] === 'Saida'),

  'lancamento-fatura-c6': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricao'] === 'string' &&
    ehStringOuNull(v['categoriaEmissor']) &&
    ehObjeto(v['parcela']) &&
    (v['sinalValor'] === 'Positivo' || v['sinalValor'] === 'Negativo') &&
    typeof v['internacional'] === 'boolean' &&
    typeof v['valorDolares'] === 'number',

  'lancamento-fatura-itau': (v) =>
    ehObjeto(v) &&
    ehStringOuNull(v['portadorObservado']) &&
    typeof v['data'] === 'string' &&
    typeof v['descricao'] === 'string',

  'lancamento-fatura-santander': (v) =>
    ehObjeto(v) &&
    (NATUREZAS_PROPOSTA_SANTANDER as readonly string[]).includes(String(v['natureza'])) && // Inclui o crédito da fatura
    ehStringOuNull(v['titularObservado']) &&
    ehStringOuNull(v['cartaoObservado']) &&
    ehStringOuNull(v['produtoObservado']) &&
    typeof v['dataOriginal'] === 'string' &&
    typeof v['descricao'] === 'string' &&
    (v['parcela'] === null || ehObjeto(v['parcela'])) &&
    (v['valorDolares'] === null || typeof v['valorDolares'] === 'number') &&
    typeof v['internacional'] === 'boolean',

  'lancamento-santander': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricaoLancamento'] === 'string' &&
    ehStringOuNull(v['complemento']),

  'lancamento-manual': (v) =>
    ehObjeto(v) &&
    typeof v['data'] === 'string' &&
    typeof v['descricaoLancamento'] === 'string' &&
    ehStringOuNull(v['complemento']) &&
    ehStringOuNull(v['instituicao']) &&
    v['origem'] === 'manual',

  'posicao-xp': (v) =>
    ehObjeto(v) &&
    typeof v['dataPosicao'] === 'string' &&
    typeof v['numeroConta'] === 'string' &&
    typeof v['titularObservado'] === 'string' &&
    typeof v['classeAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['percentualAlocacao'] === 'number' &&
    ehNumeroOuNull(v['rentabilidadeLiquida']) &&
    ehNumeroOuNull(v['rentabilidadeBruta']) &&
    ehInteiroOuNull(v['valorAplicadoCentavos']) &&
    ehInteiroOuNull(v['valorLiquidoCentavos']),

  'posicao-btg': (v) =>
    ehObjeto(v) &&
    typeof v['codigoAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['quantidade'] === 'number' &&
    precoObrigatorio(v, 'precoFechamento') &&
    exatoOpcional(v, 'precoFechamento') &&
    ehInteiroOuNull(v['precoMedioCentavos']) &&
    exatoOpcional(v, 'precoMedio'),

  'receita-btg': (v) =>
    ehObjeto(v) &&
    typeof v['descricao'] === 'string' &&
    (v['tipoProvento'] === 'Dividendo' || v['tipoProvento'] === 'JurosSobreCapital') &&
    ehStringOuNull(v['dataLiquidacao']),

  'posicao-btg-renda-fixa': (v) =>
    ehObjeto(v) &&
    typeof v['classeAtivo'] === 'string' &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['codigoAtivo'] === 'string' &&
    typeof v['dataEmissao'] === 'string' &&
    typeof v['dataVencimento'] === 'string' &&
    typeof v['liquidez'] === 'string' &&
    ehInteiroOuNull(v['diasCarenciaLiquidez']) &&
    ehStringOuNull(v['dataInicialLiquidez']) &&
    typeof v['taxa'] === 'string' &&
    typeof v['quantidade'] === 'number' &&
    precoObrigatorio(v, 'preco') &&
    exatoOpcional(v, 'preco'),

  'posicao-btg-fundos': (v) =>
    ehObjeto(v) &&
    typeof v['nomeAtivo'] === 'string' &&
    typeof v['dataReferencia'] === 'string' &&
    ehInteiroOuNull(v['saldoLiquidoAnteriorCentavos']) &&
    typeof v['quantidadeCotas'] === 'number' &&
    typeof v['cotacaoAtual'] === 'number' &&
    ehInteiroOuNull(v['provisaoIrCentavos']) &&
    ehInteiroOuNull(v['provisaoIofCentavos']) &&
    typeof v['saldoLiquidoCentavos'] === 'number' &&
    Number.isInteger(v['saldoLiquidoCentavos']) &&
    typeof v['variacaoNominalCentavos'] === 'number' &&
    Number.isInteger(v['variacaoNominalCentavos']),

  'posicao-ativos': (v) =>
    ehObjeto(v) &&
    typeof v['ativo'] === 'string' &&
    (v['quantidade'] === null || typeof v['quantidade'] === 'number') &&
    ehInteiroOuNull(v['precoMedioCentavos']) &&
    exatoOpcional(v, 'precoMedio') &&
    ehInteiroOuNull(v['precoAquisicaoCentavos']) &&
    exatoOpcional(v, 'precoAquisicao') &&
    ehStringOuNull(v['operacao']) &&
    ehStringOuNull(v['corretora']) &&
    ehStringOuNull(v['opcao']) &&
    typeof v['valorInvestidoCentavos'] === 'number' &&
    Number.isInteger(v['valorInvestidoCentavos']) &&
    ehInteiroOuNull(v['precoAtualCentavos']) &&
    exatoOpcional(v, 'precoAtual') &&
    typeof v['ganhoCentavos'] === 'number' &&
    Number.isInteger(v['ganhoCentavos']) &&
    typeof v['percentualGanho'] === 'number' &&
    typeof v['setor'] === 'string',

  'operacao-finalizada': (v) =>
    ehObjeto(v) &&
    typeof v['ativo'] === 'string' &&
    typeof v['operacao'] === 'string' &&
    typeof v['data'] === 'string' &&
    typeof v['tipo'] === 'string' &&
    typeof v['corretora'] === 'string' &&
    ehInteiroOuNull(v['precoMedioCentavos']) &&
    exatoOpcional(v, 'precoMedio') &&
    (v['quantidade'] === null || typeof v['quantidade'] === 'number') &&
    (v['precoLiquidacao'] === null || typeof v['precoLiquidacao'] === 'number') &&
    ehStringOuNull(v['precoLiquidacaoTextoDeclarado']) &&
    typeof v['totalLiquidacaoCentavos'] === 'number' &&
    Number.isInteger(v['totalLiquidacaoCentavos']) &&
    typeof v['percentualResultado'] === 'number'
}

export function lerPayloadEntidadeValidado<T>(json: string, origemTipo: string): T {
  let bruto: unknown
  try {
    bruto = JSON.parse(json)
  } catch {
    throw new PayloadEntidadeInvalidoError(`payload_json não é JSON válido para origem "${origemTipo}"`)
  }
  const validador = VALIDADORES_ENTIDADE[origemTipo]
  if (!validador) {
    throw new PayloadEntidadeInvalidoError(`nenhum validador registrado para origem "${origemTipo}"`)
  }
  if (!validador(bruto)) {
    throw new PayloadEntidadeInvalidoError(`payload de entidade definitiva não corresponde à forma esperada de "${origemTipo}"`)
  }
  return bruto as T
}
