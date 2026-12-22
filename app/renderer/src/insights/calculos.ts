import type { CategoriaResumoIpc, EvolucaoPatrimonialIpc, FinanceiroMensalIpc, PeriodoIpc, PontoEvolucaoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { paraCentavos } from '../charts/tema'
import type { Mascarar, NumeroInsight } from './tipos'

/**
 * Razões exatas entre números que o backend já entregou, SEMPRE em centavos inteiros — nunca ponto flutuante de dinheiro e nunca
 * uma regra financeira nova. Mesmo princípio do percentual do donut de Despesas (apresentação sobre o total exibido).
 */

/** Rótulo fixo aprovado de posição sem classe (mesmo texto de `CATEGORIA_PATRIMONIAL_NAO_IDENTIFICADA`; duplicado para não importar a tela de Patrimônio). */
export const ROTULO_SEM_CLASSIFICACAO = 'Sem classificação identificada'

export function numeroMoeda(decimal: string, mascarar: Mascarar): NumeroInsight {
  const texto = mascarar(formatarMoedaExibicao(decimal))
  const mascarado = texto !== formatarMoedaExibicao(decimal)
  return { texto, tipo: 'moeda', valor: Number(decimal), mascarado }
}

/** Delta com sinal explícito (nunca "melhorou/piorou"): "+ R$ 1,00", "- R$ 1,00" ou "R$ 0,00". */
export function textoDelta(decimal: string): string {
  const base = formatarMoedaExibicao(decimal)
  return Number(decimal) > 0 ? `+ ${base}` : base
}

export function numeroDelta(decimal: string, mascarar: Mascarar): NumeroInsight {
  const texto = mascarar(textoDelta(decimal))
  return { texto, tipo: 'delta', valor: Number(decimal), mascarado: texto !== textoDelta(decimal) }
}

export function numeroPct(percentual: number, casas = 0): NumeroInsight {
  // Só percentuais inteiros animam: com casas decimais a trajetória arredondaria para outro número que o final.
  return { texto: `${percentual.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`, tipo: 'pct', ...(casas === 0 ? { valor: percentual } : {}) }
}

export function numeroInt(n: number): NumeroInsight {
  return { texto: n.toLocaleString('pt-BR'), tipo: 'int', valor: n }
}

export function formatarPorTipo(valor: number, tipo: NumeroInsight['tipo']): string {
  if (tipo === 'moeda') return formatarMoedaExibicao(valor.toFixed(2))
  if (tipo === 'delta') return textoDelta(valor.toFixed(2))
  if (tipo === 'pct') return `${Math.round(valor).toLocaleString('pt-BR')}%`
  if (tipo === 'pp') return textoPontosPercentuais(valor)
  return Math.round(valor).toLocaleString('pt-BR')
}

export function textoPontosPercentuais(pontos: number): string {
  const s = pontos.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  return `${pontos > 0 ? '+' : ''}${s} p.p.`
}

/** Percentual inteiro `parte/total` em centavos, arredondado como o backend (`Math.round`). `null` sem base positiva (nunca divide por zero). */
export function percentualInteiro(parteCentavos: number, totalCentavos: number): number | null {
  if (!(totalCentavos > 0)) return null
  return Math.round((parteCentavos / totalCentavos) * 100)
}

/** As N maiores categorias de consumo (já em ordem decrescente do backend) como fração do total categorizado. `null` com menos de N categorias ou sem base. */
export function concentracaoTopN(categorias: readonly CategoriaResumoIpc[], n: number): { percentual: number; nomes: string[] } | null {
  if (categorias.length < n) return null
  const total = categorias.reduce((s, c) => s + paraCentavos(c.valor), 0)
  const ordenadas = [...categorias].sort((a, b) => paraCentavos(b.valor) - paraCentavos(a.valor))
  const topo = ordenadas.slice(0, n)
  const p = percentualInteiro(topo.reduce((s, c) => s + paraCentavos(c.valor), 0), total)
  return p === null ? null : { percentual: p, nomes: topo.map((c) => c.categoria) }
}

/** Variação % de uma categoria entre os dois meses do comparativo. `null` quando o mês anterior não é positivo (sem base: nunca "infinito"). */
export function variacaoPercentualCategoria(c: { atual: string; anterior: string }): number | null {
  const anterior = paraCentavos(c.anterior)
  if (!(anterior > 0)) return null
  return Math.round(((paraCentavos(c.atual) - anterior) / anterior) * 100)
}

type Comparativo = Extract<FinanceiroMensalIpc['comparativo'], { disponivel: true }>

/** Categoria de maior diferença absoluta (o backend já ordena) filtrada pelo sentido. */
export function categoriaQueMaisMudou(comp: Comparativo, sentido?: 'mais' | 'menos') {
  return (comp.categorias ?? []).find((c) => sentido === undefined || c.sentido === sentido) ?? null
}

/* ---------- Patrimônio: participação por classe entre dois pontos da MESMA fonte ---------- */

export interface MudancaParticipacao {
  categoria: string
  anterior: number
  atual: number
  /** Pontos percentuais com 1 casa, arredondados de décimos exatos (inteiros em milésimos de ponto sobre centavos). */
  pontos: number
}

function participacoes(ponto: PontoEvolucaoIpc): Map<string, number> | null {
  const porCategoria = new Map<string, number>()
  for (const c of ponto.composicaoPorCategoria) {
    const rotulo = c.categoria ?? ROTULO_SEM_CLASSIFICACAO
    porCategoria.set(rotulo, (porCategoria.get(rotulo) ?? 0) + paraCentavos(c.valor))
  }
  const total = [...porCategoria.values()].reduce((s, v) => s + v, 0)
  if (!(total > 0)) return null
  const r = new Map<string, number>()
  for (const [k, v] of porCategoria) r.set(k, (v * 1000) / total / 10) // % exato, 1 casa só na apresentação
  return r
}

function pontoDoMes(evolucao: EvolucaoPatrimonialIpc, fonte: 'Ativos' | 'BTG' | 'XP', p: PeriodoIpc): PontoEvolucaoIpc | undefined {
  return evolucao.series.find((s) => s.fonte === fonte)?.pontos.find((x) => x.ano === p.ano && x.mes === p.mes)
}

export function pontoEvolucao(evolucao: EvolucaoPatrimonialIpc, fonte: 'Ativos' | 'BTG' | 'XP', p: PeriodoIpc): PontoEvolucaoIpc | undefined {
  return pontoDoMes(evolucao, fonte, p)
}

export function mesAnteriorCalendario(p: PeriodoIpc): PeriodoIpc {
  return p.mes === 1 ? { ano: p.ano - 1, mes: 12 } : { ano: p.ano, mes: p.mes - 1 }
}

/**
 * Mudança de participação por classe entre o mês e o mês anterior da mesma fonte. Só existe quando os dois pontos estão `ok`, o do mês tem
 * `variacao` (o backend já provou mesma cobertura e mês anterior presente) e ambos têm composição com total positivo. Ordenada pela maior mudança.
 */
export function mudancasDeParticipacao(evolucao: EvolucaoPatrimonialIpc, fonte: 'Ativos' | 'BTG' | 'XP', p: PeriodoIpc): MudancaParticipacao[] | null {
  const atual = pontoDoMes(evolucao, fonte, p)
  const anterior = pontoDoMes(evolucao, fonte, mesAnteriorCalendario(p))
  if (!atual || !anterior || atual.estado !== 'ok' || anterior.estado !== 'ok' || atual.variacao === null) return null
  const a = participacoes(atual)
  const b = participacoes(anterior)
  if (!a || !b) return null
  const nomes = new Set([...a.keys(), ...b.keys()])
  const r = [...nomes].map((categoria) => {
    const at = a.get(categoria) ?? 0
    const an = b.get(categoria) ?? 0
    return { categoria, atual: at, anterior: an, pontos: Math.round((at - an) * 10) / 10 }
  })
  return r.filter((m) => m.pontos !== 0).sort((x, y) => Math.abs(y.pontos) - Math.abs(x.pontos) || x.categoria.localeCompare(y.categoria, 'pt-BR'))
}

export function textoPercentualUmaCasa(p: number): string {
  return `${p.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
}
