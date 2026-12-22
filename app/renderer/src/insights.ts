import type { InsightFinanceiroIpc, InsightHomeIpc } from '../../application/ipc-contract'
import { formatarMesAno, formatarMoedaExibicao } from './format'

/**
 * Templates aprovados por `tipo` de insight — só interpola valores já
 * calculados pelo backend (`app/application/home.ts`), nunca decide o que
 * mostrar nem calcula nada financeiro aqui (mesmo princípio de
 * `FORMATO_EXIBICAO`/`DESCRICAO_TIPO_DECISAO`). Compartilhado entre
 * Home (resumo executivo) e Despesas (detalhe).
 */
/** `mascarar` (Ocultar valores) é aplicado a TODO valor monetário interpolado — a frase nunca vaza o número real. */
export function textoInsight(insight: InsightHomeIpc, mascarar: (t: string) => string = (t) => t): string {
  const moeda = (v: string) => mascarar(formatarMoedaExibicao(v))
  switch (insight.tipo) {
    case 'categoriaMaiorValor':
      return `Sua maior categoria identificada é ${insight.categoria}, com ${moeda(insight.valor)}.`
    case 'percentualFinalidade':
      return `${insight.percentual}% das movimentações organizadas já têm finalidade identificada.`
    case 'entradasSaidas':
      return `${insight.entradas} entradas e ${insight.saidas} saídas observadas até agora.`
    case 'concentracaoCategoria':
      return `${insight.categoria} concentra ${insight.percentual}% do valor já categorizado.`
    case 'semFinalidade':
      return `${insight.quantidade} movimentações organizadas ainda sem finalidade específica.`
  }
}

/**
 * Insights do Financeiro mensal (Fase 2) — mesmo princípio: só interpola
 * valores já calculados pelo backend (`app/application/financeiro-mensal.ts`),
 * nunca decide "bom"/"ruim". O delta comparativo é sempre exibido com seu
 * próprio sinal (ex.: "-R$ 50,00"), nunca traduzido para "piorou"/"melhorou".
 */
export function textoInsightFinanceiro(insight: InsightFinanceiroIpc, mascarar: (t: string) => string = (t) => t): string {
  const moeda = (v: string) => mascarar(formatarMoedaExibicao(v))
  switch (insight.tipo) {
    case 'resultadoMes':
      return `Resultado do mês: ${moeda(insight.valor)}.`
    case 'categoriaMaiorValor':
      return `Sua maior categoria de despesa no mês é ${insight.categoria}, com ${moeda(insight.valor)}.`
    case 'concentracaoCategoria':
      return `${insight.categoria} concentra ${insight.percentual}% das despesas categorizadas do mês.`
    case 'ambiguosPresentes':
      return `${insight.quantidade} movimentações (${moeda(insight.valor)}) ainda sem direção financeira confirmada — não entram em Entradas/Saídas.`
    case 'comparativoResultado':
      return `Resultado variou ${moeda(insight.deltaValor)} em relação a ${formatarMesAno(insight.periodoAnterior)}.`
  }
}
