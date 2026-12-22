import type { EvolucaoPatrimonialIpc, FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { paraCentavos } from '../charts/tema'
import type { LeituraDoMes } from './cobertura'

/**
 * Tendências COMPROVÁVEIS: pequenas séries sobre meses cujo dado é confiável. Resultado e despesas só entram de meses com cobertura integral (o mesmo portão dos Insights:
 * `insights` não vazio — promoção completa, vigência e Itaú/C6 confirmados); mês parcial NUNCA entra como ponto e é declarado. O saldo vem só de pontos `ok` da fonte
 * Ativos. É variação do SALDO, nunca rentabilidade. Série com menos de 2 pontos não desenha tendência.
 */
export interface PontoSerie {
  periodo: PeriodoIpc
  centavos: number
}

export interface Serie {
  pontos: PontoSerie[]
  /** Meses lidos que não puderam entrar (sem cobertura integral ou sem leitura). */
  fora: number
}

const liberado = (r: FinanceiroMensalIpc | 'erro'): r is FinanceiroMensalIpc => r !== 'erro' && r.temCobertura && (r.insights ?? []).length > 0 && !r.insightsParciais

function serieDoMes(leituras: readonly LeituraDoMes[], valor: (r: FinanceiroMensalIpc) => number): Serie {
  const pontos: PontoSerie[] = []
  let fora = 0
  for (const l of leituras) {
    if (liberado(l.resumo)) pontos.push({ periodo: l.periodo, centavos: valor(l.resumo) })
    else fora += 1
  }
  return { pontos, fora }
}

/** Resultado do mês (Entradas − Saídas, fluxo observado) — o mesmo número de "Resultado do mês". */
export const serieResultado = (leituras: readonly LeituraDoMes[]): Serie => serieDoMes(leituras, (r) => paraCentavos(r.fluxo.resultadoValor))

/** Despesas de consumo categorizadas do mês: a soma de `despesasPorCategoria` (o mesmo total do donut). */
export const serieDespesas = (leituras: readonly LeituraDoMes[]): Serie => serieDoMes(leituras, (r) => r.despesasPorCategoria.reduce((s, c) => s + paraCentavos(c.valor), 0))

/** Saldo da fonte Ativos nos últimos `n` pontos `ok` até o mês escolhido (inclusive). */
export function serieSaldoAtivos(evolucao: EvolucaoPatrimonialIpc, ate: PeriodoIpc, n = 6): Serie {
  const todos = evolucao.series.find((s) => s.fonte === 'Ativos')?.pontos ?? []
  const chave = (p: { ano: number; mes: number }) => p.ano * 12 + p.mes
  const ateChave = chave(ate)
  const doPeriodo = todos.filter((p) => chave(p) <= ateChave).sort((a, b) => chave(a) - chave(b)).slice(-n)
  const pontos = doPeriodo.filter((p) => p.estado === 'ok' && p.total !== null).map((p) => ({ periodo: { ano: p.ano, mes: p.mes }, centavos: paraCentavos(p.total!) }))
  return { pontos, fora: doPeriodo.length - pontos.length }
}

export const decimalDeCentavos = (c: number): string => (c / 100).toFixed(2)
