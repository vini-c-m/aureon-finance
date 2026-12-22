import type { GrupoRenda } from './rendas-recebidas.js'

/**
 * Fluxo de Renda — derivações PURAS sobre séries mensais que já existem (proventos recebidos e Aluguel Ações). Não cria fato, não persiste e não toca o motor financeiro: só combina, por mês, os tipos escolhidos para o gráfico.
 *
 * Regras:
 *  - Mês `sem-documentacao` NUNCA é zero: todos os valores são `null` e ele fica fora de soma, acumulado e variação.
 *  - Mês `parcial` entra como "renda identificada" (soma só do documentado); `completo` exige cobertura completa de todas as contas.
 *  - Acumulado = soma dos meses COM dado até o mês; só é "total do ano" com 12/12 meses completos.
 *  - Variação só entre meses consecutivos que têm dado; percentual só com mês anterior > 0.
 *  - Resultado Realizado, valores a receber e D3/D4 não entram aqui (leituras separadas).
 * Centavos inteiros.
 */

export type TipoFluxo = 'Dividendos' | 'RendimentosFii' | 'RendimentosAcoes' | 'AluguelAcoes'
export const TIPOS_FLUXO: readonly TipoFluxo[] = ['Dividendos', 'RendimentosFii', 'RendimentosAcoes', 'AluguelAcoes']

export type EstadoMesFluxo = 'completo' | 'parcial' | 'sem-documentacao'

export interface MesFluxoBase {
  mes: number
  estado: EstadoMesFluxo
  /** `null` em todos os tipos quando `sem-documentacao`; do contrário a soma documentada do tipo (pode ser 0 ou negativa, no aluguel). */
  valores: Record<TipoFluxo, number | null>
}

export interface AcumuladoFluxo {
  totalCentavos: number
  mesesComDado: number
  mesesParciais: number
  mesesSemDocumentacao: number
  /** `true` só com os 12 meses completos: aí é o total do ano; do contrário é "acumulado documentado". */
  totalDoAno: boolean
}

export interface VariacaoFluxo {
  deltaCentavos: number
  /** Percentual com 1 casa; `null` quando o mês anterior é ≤ 0 (percentual sem sentido). */
  percentual: number | null
  envolveMesParcial: boolean
}

export interface MesFluxoDerivado extends MesFluxoBase {
  /** Soma dos tipos selecionados; `null` quando `sem-documentacao`. */
  totalCentavos: number | null
  /** Acumulado documentado até este mês (inclusive); `null` quando o próprio mês não tem documento. */
  acumuladoCentavos: number | null
  acumuladoMeses: number
  acumuladoIncluiParcial: boolean
  variacao: VariacaoFluxo | null
}

export interface ComposicaoFluxo {
  tipo: TipoFluxo
  totalCentavos: number
  /** Participação inteira (0–100) sobre a soma dos tipos POSITIVOS; `null` quando negativo ou sem base. */
  participacao: number | null
}

export interface SerieFluxo {
  meses: MesFluxoDerivado[]
  acumulado: AcumuladoFluxo
  composicao: ComposicaoFluxo[]
}

export function grupoParaTipoFluxo(grupo: GrupoRenda): TipoFluxo {
  return grupo
}

function somaSelecionados(m: MesFluxoBase, tipos: ReadonlySet<TipoFluxo>): number | null {
  if (m.estado === 'sem-documentacao') return null
  let s = 0
  for (const t of TIPOS_FLUXO) if (tipos.has(t)) s += m.valores[t] ?? 0
  return s
}

export function derivarSerieFluxo(base: readonly MesFluxoBase[], selecionados: readonly TipoFluxo[]): SerieFluxo {
  const tipos = new Set(selecionados)
  const totais = base.map((m) => somaSelecionados(m, tipos))
  let acumulado = 0
  let contados = 0
  let incluiParcial = false
  const meses: MesFluxoDerivado[] = base.map((m, i) => {
    const total = totais[i] ?? null
    if (total !== null) {
      acumulado += total
      contados += 1
      if (m.estado === 'parcial') incluiParcial = true
    }
    const anterior = i > 0 ? (totais[i - 1] ?? null) : null
    let variacao: VariacaoFluxo | null = null
    if (total !== null && anterior !== null) {
      const delta = total - anterior
      variacao = {
        deltaCentavos: delta,
        percentual: anterior > 0 ? Math.round((delta / anterior) * 1000) / 10 : null,
        envolveMesParcial: m.estado === 'parcial' || base[i - 1]!.estado === 'parcial'
      }
    }
    return { ...m, totalCentavos: total, acumuladoCentavos: total === null ? null : acumulado, acumuladoMeses: contados, acumuladoIncluiParcial: incluiParcial, variacao }
  })
  const parciais = base.filter((m) => m.estado === 'parcial').length
  const completos = base.filter((m) => m.estado === 'completo').length
  const semDoc = base.filter((m) => m.estado === 'sem-documentacao').length

  const comDado = base.filter((m) => m.estado !== 'sem-documentacao')
  const porTipo = selecionados.map((tipo) => ({ tipo, totalCentavos: comDado.reduce((s, m) => s + (m.valores[tipo] ?? 0), 0) }))
  const baseParticipacao = porTipo.reduce((s, p) => s + Math.max(p.totalCentavos, 0), 0)
  return {
    meses,
    acumulado: { totalCentavos: acumulado, mesesComDado: contados, mesesParciais: parciais, mesesSemDocumentacao: semDoc, totalDoAno: completos === 12 },
    composicao: porTipo.map((p) => ({ ...p, participacao: baseParticipacao > 0 && p.totalCentavos > 0 ? Math.round((p.totalCentavos / baseParticipacao) * 100) : null }))
  }
}
