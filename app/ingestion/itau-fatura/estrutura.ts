/**
 * Assinatura estrutural da fatura Itaú (PDF), caracterizada empiricamente
 * na F1-F contra o exemplar real (após desbloqueio). Cada página tem duas
 * colunas que são DOIS FLUXOS DE LEITURA INDEPENDENTES (não uma tabela
 * alinhada por linha) — cada fluxo tem sua própria sequência de:
 * cabeçalho de portador → cabeçalho de coluna → linhas de lançamento →
 * subtotal → possível novo portador/nova seção. Escopo aprovado nesta
 * fatia: só as seções "Lançamentos: compras e saques" (corrente nacional)
 * e "Compras parceladas — próximas faturas". As seções "Lançamentos
 * internacionais" e "Lançamentos: produtos e serviços" são reconhecidas
 * estruturalmente mas NÃO extraídas — não generalizar schema para elas
 * sem nova análise aprovada.
 */

export type SecaoFatura =
  | 'correnteNacional'
  | 'parcelasFuturas'
  | 'internacional'
  | 'produtosServicos'
  | 'nenhuma'

export function normalizarChave(texto: string): string {
  return texto.replace(/\s+/g, '').toLowerCase()
}

const TITULOS_SECAO: ReadonlyArray<{ chave: string; secao: SecaoFatura }> = [
  { chave: normalizarChave('Lançamentos: compras e saques'), secao: 'correnteNacional' },
  { chave: normalizarChave('Compras parceladas - próximas faturas'), secao: 'parcelasFuturas' },
  { chave: normalizarChave('Lançamentos internacionais'), secao: 'internacional' },
  { chave: normalizarChave('Lançamentos: produtos e serviços'), secao: 'produtosServicos' }
]

export function identificarTituloSecao(textoLinha: string): SecaoFatura | null {
  const chave = normalizarChave(textoLinha)
  const encontrada = TITULOS_SECAO.find((t) => chave === t.chave || chave.startsWith(t.chave))
  return encontrada ? encontrada.secao : null
}

/** Prefixos de subtotal/total conhecidos (normalizados) — nenhum vira lançamento. Conjunto fechado, observado no exemplar real; não é regex genérica de "parece total". */
const PREFIXOS_SUBTOTAL = [
  normalizarChave('Lançamentos no cartão'),
  normalizarChave('Total dos lançamentos atuais'),
  normalizarChave('Total transações inter'),
  normalizarChave('Repasse de IOF'),
  normalizarChave('Total lançamentos inter'),
  normalizarChave('Lançamentos produtos e serviços'),
  normalizarChave('Próxima fatura'),
  normalizarChave('Demais faturas'),
  normalizarChave('Total para próximas faturas')
]

export function ehLinhaSubtotal(textoLinha: string): boolean {
  const chave = normalizarChave(textoLinha)
  return PREFIXOS_SUBTOTAL.some((prefixo) => chave.startsWith(prefixo))
}

/** Cabeçalho de coluna repetido a cada bloco: "DATA ESTABELECIMENTO VALOR EM R$" (ou "PRODUTOS/SERVIÇOS" nas seções de produtos/serviços, ou "US$"/"R$" na internacional). */
export function ehLinhaCabecalhoColuna(textoLinha: string): boolean {
  const chave = normalizarChave(textoLinha)
  if (!chave.startsWith('data')) return false
  return chave.includes('estabelecimento') || chave.includes('produtos') || chave.includes('us$')
}

const RE_PORTADOR = /\(\s*final\s*\d+\s*\)/i

export function ehLinhaPortador(textoLinha: string): boolean {
  return RE_PORTADOR.test(textoLinha)
}

export const RE_DATA_DDMM = /^\d{2}\/\d{2}$/
/** Crédito impresso como "-5,00" ou, na fatura real, "- 0,04" (sinal, espaço, valor num único item). */
export const RE_VALOR_MONETARIO = /^(?:-\s?)?\d{1,3}(?:\.\d{3})*,\d{2}$/

/** "Repasse de IOF em R$ 60,22" — encargo impresso no fim de cada bloco da seção internacional. */
export const RE_REPASSE_IOF = /^Repasse de IOF em R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})$/i

const RE_DATA_VALIDA = /^(?:0[1-9]|[12]\d|3[01])\/(?:0[1-9]|1[0-2])$/
/** Ícone impresso à esquerda da data: um ou dois caracteres sem dígito, em item próprio. */
const RE_ICONE = /^[^\d\s]{1,2}$/
/** Data fundida ao começo do nome no mesmo item ("12/03 LOJA"), com ou sem símbolo antes; o que sobra começa por letra. */
const RE_DATA_FUNDIDA = /^(?:[^\p{L}\p{N}\s]{1,2}\s*)?(\d{2}\/\d{2})\s*(\p{L}.*)$/u

/**
 * Itens da linha de lançamento ("data … valor"), ou `null` se ela não é uma. Além da forma observada (data em item próprio), lê com segurança a data precedida de um
 * ícone e a data fundida ao nome: só com data de calendário válida e valor monetário no último item. Qualquer outra forma não é adivinhada.
 */
export function itensDeLancamento(itens: readonly string[]): string[] | null {
  const ultimo = itens[itens.length - 1]
  if (itens[0] === undefined || ultimo === undefined || !RE_VALOR_MONETARIO.test(ultimo)) return null
  if (RE_DATA_DDMM.test(itens[0])) return [...itens]
  const semIcone = RE_ICONE.test(itens[0].trim()) ? itens.slice(1) : [...itens]
  const primeiro = semIcone[0]?.trim()
  if (primeiro === undefined || semIcone.length < 2) return null
  if (RE_DATA_VALIDA.test(primeiro)) return [primeiro, ...semIcone.slice(1)]
  const fundida = RE_DATA_FUNDIDA.exec(primeiro)
  return fundida && RE_DATA_VALIDA.test(fundida[1]!) ? [fundida[1]!, fundida[2]!.trim(), ...semIcone.slice(1)] : null
}

const RE_TERMINA_EM_VALOR = /(?:^|\s)(?:r\$\s*)?-?\s?\d{1,3}(?:\.\d{3})*,\d{2}$/i
const RE_PARECE_DATA = /^[^\p{L}\p{N}]{0,3}\d{1,2}\s*[/.-]\s*(?:\d{1,2}|[a-z]{3})(?![\d,])/iu

/**
 * Indício de lançamento que não foi interpretado: linha de uma seção de lançamentos que termina em valor e não é nenhuma das linhas conhecidas. Na seção internacional as linhas
 * de complemento (moeda, conversão) também terminam em valor; ali só conta a que começa por algo com forma de data. Nunca vira lançamento: só impede declarar leitura integral.
 */
export function pareceLancamentoNaoInterpretado(texto: string, secao: SecaoFatura): boolean {
  if (secao === 'nenhuma' || secao === 'parcelasFuturas' || !RE_TERMINA_EM_VALOR.test(texto)) return false
  return secao === 'internacional' ? RE_PARECE_DATA.test(texto) : true
}

const RE_TOTAL_LANCAMENTOS_ATUAIS = /^(?:\S{1,2}\s+)?total dos lan[cç]amentos atuais\b/i
/** A partir daqui não há mais lançamento da fatura atual (só limites, encargos e parcelas futuras). */
export const ehTotalDosLancamentosAtuais = (texto: string) => RE_TOTAL_LANCAMENTOS_ATUAIS.test(texto)

const RE_SUBTOTAL_CARTAO = /^Lan[cç]amentos no cart[aã]o\s*\(\s*final\s*\d+\s*\)\s*((?:-\s?)?\d{1,3}(?:\.\d{3})*,\d{2})$/i
/** Valor do subtotal impresso do cartão ("Lançamentos no cartão (final …) 1.234,56"). */
export const valorDoSubtotalDeCartao = (texto: string) => RE_SUBTOTAL_CARTAO.exec(texto)?.[1] ?? null

/** Lançado quando o conteúdo desbloqueado não corresponde ao formato Itaú Fatura — nunca contém PII/valor. */
export class FormatoNaoReconhecidoErrorItau extends Error {}

/** Lançado quando a estrutura geral confere mas um campo individual diverge do padrão observado — defensivo. */
export class CampoInesperadoErrorItau extends Error {}
