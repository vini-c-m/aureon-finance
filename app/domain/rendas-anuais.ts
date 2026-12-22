import { determinarPeriodo, type Periodo } from './periodo.js'
import {
  agregarRendasRecebidas,
  avaliarCoberturaDoPeriodo,
  chaveAtivo,
  GRUPOS_RENDA,
  NATUREZAS_RENDA,
  type CoberturaDaConta,
  type CoberturaDoPeriodo,
  type GrupoRenda,
  type RendaParaAgregacao,
  type TotalPorAtivo,
  type TotalPorNatureza
} from './rendas-recebidas.js'
import {
  agruparResultadoRealizadoPorTipo,
  calcularResultadoRealizadoMensal,
  type DistribuicaoTipoResultadoRealizado,
  type OperacaoResultadoRealizadoParaAgregacao
} from './resultado-realizado.js'

/**
 * Rendimentos por ano. Só COMPÕE leituras que já existem, sem criar fato
 *  - Proventos recebidos (Dividendos incl. JCP, Rendimentos de FIIs): mês a mês pela data do crédito, com a mesma regra de cobertura
 *    da leitura mensal. O total do ano soma os créditos identificados; só é "ano completo" se TODOS os 12 meses têm cobertura completa.
 *  - Resultado Realizado (operações encerradas): leitura SEPARADA, por tipo declarado na fonte (verbatim). Nunca é provento e nunca é
 *    somado a proventos (pendência P4); o mapeamento Tipo → "Renda com Opções/Ações Brasil" segue em aberto, então aqui não há
 *    mapeamento nenhum. Data = a da operação (a fonte não traz data de crédito).
 * Centavos inteiros; módulo puro.
 */

export type EstadoMesProventos = 'com-renda' | 'zero-legitimo' | 'sem-cobertura'

export interface MesProventos {
  mes: number
  estado: EstadoMesProventos
  /** `null` quando não há cobertura que autorize afirmar (ausência ≠ zero). */
  totalCentavos: number | null
  quantidade: number
  porGrupo: Array<{ grupo: GrupoRenda; totalCentavos: number }>
  cobertura: CoberturaDoPeriodo
}

export interface ProventosAnuais {
  ano: number
  meses: MesProventos[]
  totalCentavos: number
  quantidade: number
  porGrupo: Array<{ grupo: GrupoRenda; totalCentavos: number; quantidade: number; porNatureza: TotalPorNatureza[] }>
  porAtivo: TotalPorAtivo[]
  mesesComCoberturaCompleta: number
  /** `true` só quando os 12 meses têm cobertura completa; do contrário o total é "identificado até aqui", nunca "do ano". */
  anoCompleto: boolean
  processamentoDesatualizado: boolean
}

export interface MesResultadoRealizado {
  mes: number
  /** `null` = nenhuma operação no mês (não é "zero declarado"). */
  resultadoLiquidoCentavos: number | null
  quantidade: number
}

export interface ResultadoRealizadoAnual {
  ano: number
  meses: MesResultadoRealizado[]
  resultadoLiquidoCentavos: number
  ganhosRealizadosCentavos: number
  perdasRealizadasCentavos: number
  quantidadeOperacoes: number
  porTipo: DistribuicaoTipoResultadoRealizado[]
}

const MESES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const

export function calcularProventosAnuais(
  ano: number,
  rendas: readonly RendaParaAgregacao[],
  coberturas: readonly CoberturaDaConta[],
  conflitos: readonly CoberturaDaConta[] = []
): ProventosAnuais {
  const meses: MesProventos[] = []
  const porAtivo = new Map<string, TotalPorAtivo>()
  const porGrupo = new Map<GrupoRenda, { totalCentavos: number; quantidade: number; naturezas: Map<string, TotalPorNatureza> }>()
  let totalCentavos = 0
  let quantidade = 0
  let desatualizado = false

  for (const mes of MESES) {
    const periodo: Periodo = { ano, mes }
    const agregado = agregarRendasRecebidas(rendas, periodo)
    const cobertura = avaliarCoberturaDoPeriodo(periodo, coberturas, conflitos)
    const estado: EstadoMesProventos = agregado.quantidade > 0 ? 'com-renda' : cobertura.estado === 'completa' ? 'zero-legitimo' : 'sem-cobertura'
    meses.push({
      mes,
      estado,
      totalCentavos: estado === 'sem-cobertura' ? null : agregado.totalCentavos,
      quantidade: agregado.quantidade,
      porGrupo: agregado.porGrupo.map((g) => ({ grupo: g.grupo, totalCentavos: g.totalCentavos })),
      cobertura
    })
    totalCentavos += agregado.totalCentavos
    quantidade += agregado.quantidade
    desatualizado ||= agregado.processamentoDesatualizado

    for (const g of agregado.porGrupo) {
      const acc = porGrupo.get(g.grupo) ?? { totalCentavos: 0, quantidade: 0, naturezas: new Map<string, TotalPorNatureza>() }
      acc.totalCentavos += g.totalCentavos
      acc.quantidade += g.quantidade
      for (const n of g.porNatureza) {
        const a = acc.naturezas.get(n.natureza) ?? { natureza: n.natureza, totalCentavos: 0, quantidade: 0 }
        a.totalCentavos += n.totalCentavos
        a.quantidade += n.quantidade
        acc.naturezas.set(n.natureza, a)
      }
      porGrupo.set(g.grupo, acc)
    }
    for (const a of agregado.porAtivo) {
      const k = chaveAtivo(a.ativo)
      const acc = porAtivo.get(k) ?? { ativo: a.ativo, totalCentavos: 0, quantidade: 0, porNatureza: [] }
      const naturezas = new Map(acc.porNatureza.map((n) => [n.natureza, { ...n }]))
      for (const n of a.porNatureza) {
        const x = naturezas.get(n.natureza) ?? { natureza: n.natureza, totalCentavos: 0, quantidade: 0 }
        x.totalCentavos += n.totalCentavos
        x.quantidade += n.quantidade
        naturezas.set(n.natureza, x)
      }
      porAtivo.set(k, {
        ativo: a.ativo,
        totalCentavos: acc.totalCentavos + a.totalCentavos,
        quantidade: acc.quantidade + a.quantidade,
        porNatureza: NATUREZAS_RENDA.flatMap((nat) => (naturezas.has(nat) ? [naturezas.get(nat)!] : []))
      })
    }
  }

  const mesesComCoberturaCompleta = meses.filter((m) => m.cobertura.estado === 'completa').length
  return {
    ano,
    meses,
    totalCentavos,
    quantidade,
    porGrupo: GRUPOS_RENDA.flatMap((grupo) => {
      const g = porGrupo.get(grupo)
      return g ? [{ grupo, totalCentavos: g.totalCentavos, quantidade: g.quantidade, porNatureza: NATUREZAS_RENDA.flatMap((n) => (g.naturezas.has(n) ? [g.naturezas.get(n)!] : [])) }] : []
    }),
    porAtivo: [...porAtivo.values()].sort((a, b) => b.totalCentavos - a.totalCentavos || chaveAtivo(a.ativo).localeCompare(chaveAtivo(b.ativo))),
    mesesComCoberturaCompleta,
    anoCompleto: mesesComCoberturaCompleta === 12,
    processamentoDesatualizado: desatualizado
  }
}

export function calcularResultadoRealizadoAnual(ano: number, operacoes: readonly OperacaoResultadoRealizadoParaAgregacao[]): ResultadoRealizadoAnual {
  const meses: MesResultadoRealizado[] = []
  const doAno: OperacaoResultadoRealizadoParaAgregacao[] = []
  let liquido = 0
  let ganhos = 0
  let perdas = 0
  for (const mes of MESES) {
    const m = calcularResultadoRealizadoMensal(operacoes, { ano, mes })
    meses.push({ mes, resultadoLiquidoCentavos: m.quantidadeTotalOperacoes === 0 ? null : m.resultadoLiquidoCentavos, quantidade: m.quantidadeTotalOperacoes })
    liquido += m.resultadoLiquidoCentavos
    ganhos += m.ganhosRealizadosCentavos
    perdas += m.perdasRealizadasCentavos
    doAno.push(...m.operacoes)
  }
  return {
    ano,
    meses,
    resultadoLiquidoCentavos: liquido,
    ganhosRealizadosCentavos: ganhos,
    perdasRealizadasCentavos: perdas,
    quantidadeOperacoes: doAno.length,
    porTipo: agruparResultadoRealizadoPorTipo(doAno).sort((a, b) => a.tipo.localeCompare(b.tipo))
  }
}

/**
 * Anos tocados por algum extrato VIGENTE (de `inicio` a `fim`, inclusive): um ano coberto pelo extrato existe como ano analisável mesmo
 * sem nenhum crédito — aí o zero é legítimo onde a cobertura do mês é completa, e "sem cobertura" onde não é. Só anos com evidência
 * (período real do documento); nunca fabrica ano fora de qualquer intervalo.
 */
export function derivarAnosCobertos(coberturas: readonly Pick<CoberturaDaConta, 'inicio' | 'fim'>[]): number[] {
  const anos = new Set<number>()
  for (const c of coberturas) {
    const ini = determinarPeriodo(c.inicio)
    const fim = determinarPeriodo(c.fim)
    if (!ini || !fim || ini.ano > fim.ano) continue
    for (let a = ini.ano; a <= fim.ano; a++) anos.add(a)
  }
  return [...anos].sort((a, b) => a - b)
}

/** Anos com evidência real (créditos ou operações) — nunca fabrica ano intermediário. */
export function derivarAnosDisponiveis(datas: readonly string[]): number[] {
  const anos = new Set<number>()
  for (const d of datas) {
    const p = determinarPeriodo(d)
    if (p) anos.add(p.ano)
  }
  return [...anos].sort((a, b) => a - b)
}
