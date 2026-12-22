/**
 * Assinatura estrutural Santander — Extrato Consolidado Inteligente (PDF,
 * não protegido). O gerador deste PDF fragmenta texto em itens
 * sub-palavra (kerning) — a reconstrução de linha (`reconstruir-linhas.ts`)
 * usa o espaçamento real entre itens (gap < 1pt = mesma palavra) para
 * remontar o texto de forma determinística, nunca por contagem de
 * caracteres.
 */

export const BANNER_EXTRATO_SANTANDER = 'EXTRATOCONSOLIDADOINTELIGENTE'

export class FormatoNaoReconhecidoErrorSantander extends Error {}
export class CampoInesperadoErrorSantander extends Error {}

/** Limites de coluna (pt), calibrados contra o exemplar real — data | descrição | referência (ignorada) | valor | saldo (ignorado). */
export const LIMITE_COL_DATA = 55
export const LIMITE_COL_DESCRICAO = 300
export const LIMITE_COL_VALOR = 410
export const LIMITE_COL_SALDO = 490
/** Fim da coluna de saldo (a página tem ~595pt de largura). */
export const LIMITE_FIM_COL_SALDO = 595

/** Regex do valor final reconstruído: "500,00" (crédito) ou "500,00-" (débito, "-" ao final é a evidência de sinal). */
export const PADRAO_VALOR = /^(-?[\d.]+,\d{2})(-?)$/
export const PADRAO_DATA_DDMM = /^\d{2}\/\d{2}$/

/** Uma descrição de transação real sempre tem letra (ex.: "PIX ENVIADO"); tabelas auxiliares (ex.: Saldo Diário) só têm números na mesma faixa de coluna — nunca confundidas com lançamento. */
export const PADRAO_TEM_LETRA = /[A-Za-zÀ-ÿ]/

/**
 * Largura de truncamento da coluna "complemento" (pós-demo, auditoria PIX própria) — comprovada no
 * exemplar real: TODA string observada nessa coluna que excede este tamanho é cortada em
 * EXATAMENTE 25 caracteres, sem exceção — verificado com nomes de pessoa, razão social ("ITAU
 * UNIBANCO HOLDING S.A") e até um rodapé de página ("PERIODO: 01/02 A 28/02/26"), todos cortados
 * no mesmo ponto. É um limite estrutural do próprio documento (largura fixa de coluna do PDF), não
 * um artefato do parser — usado só para comparação de prefixo EXATA e determinística (nunca fuzzy)
 * na prova de transferência própria (`prova-transferencia-propria.ts`).
 */
export const LARGURA_TRUNCAMENTO_COMPLEMENTO = 25
