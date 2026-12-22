import { determinarPeriodo, periodosIguais, type Periodo } from './periodo.js'
import { avaliarCoberturaDoPeriodo, type CoberturaDaConta, type CoberturaDoPeriodo } from './rendas-recebidas.js'

/**
 * Aluguel de Ações — líquido do PERÍODO (D6/D7, decisão do usuário 2026-10-16
 * Pacote 4 ETAPA 3). Regra de produto fechada: o valor é o líquido de todos os descontos aplicáveis
 * (IR, corretagem, emolumentos). O método técnico de ATRIBUIÇÃO POR ATIVO continua sem prova
 * prova ESTRUTURAL, não de correlação: a corretagem ("LIQ BOLSA (CORRETAGEM BTC ALUGUEL)") nunca traz
 * ticker na própria descrição (confirmado nos 5 extratos reais auditados), e coincidência de DATA com
 * uma "TAXA REMUNERAÇÃO" do mesmo dia nunca prova de qual ativo a corretagem é — pode haver mais de um
 * aluguel no mesmo dia, e correlação temporal nunca é atribuição documental. Por isso este
 * módulo calcula SÓ o líquido AGREGADO do período (nunca por ativo): a soma de todos os componentes não
 * exige atribuição individual, e por isso É segura e totalmente evidenciada — rateio/aproximação por
 * data, proporção ou qualquer outra heurística continuam vedados e nunca ocorrem aqui.
 *
 * IR e emolumentos TÊM ticker na própria descrição (self-identificados) — preservado por registro para
 * rastreabilidade futura, mas não usado aqui para nenhuma soma por ativo nesta rodada.
 */

export type ComponenteAluguelAcoes = 'TaxaRemuneracao' | 'Ir' | 'Emolumentos' | 'Corretagem' | 'ReembolsoCustodia'

export const COMPONENTES_ALUGUEL: readonly ComponenteAluguelAcoes[] = ['TaxaRemuneracao', 'Ir', 'Emolumentos', 'Corretagem', 'ReembolsoCustodia']

/** `true` para os componentes que SOMAM ao líquido (créditos); `false` para os que SUBTRAEM (descontos). */
const E_CREDITO: Readonly<Record<ComponenteAluguelAcoes, boolean>> = {
  TaxaRemuneracao: true,
  ReembolsoCustodia: true,
  Ir: false,
  Emolumentos: false,
  Corretagem: false
}

export interface LinhaAluguelParaAgregacao {
  documentoFisicoId: string
  linha: number
  /** ISO yyyy-mm-dd — data do lançamento na Conta Corrente. */
  data: string
  componente: ComponenteAluguelAcoes
  /** Centavos inteiros, sempre em MÓDULO (nunca negativo) — o sinal no líquido vem de `componente`, nunca do valor armazenado. */
  valorCentavos: number
  /** Só presente para TaxaRemuneracao/Ir/Emolumentos (a própria descrição traz); `null` para Corretagem/ReembolsoCustodia. */
  ticker: string | null
  descricaoOriginal: string
  processamentoDesatualizado: boolean
}

export interface TotalPorComponenteAluguel {
  componente: ComponenteAluguelAcoes
  totalCentavos: number
  quantidade: number
}

export interface AluguelAcoesAgregado {
  periodo: Periodo
  /** bruto + reembolso − IR − emolumentos − corretagem. Pode ser negativo (descontos do período maiores que os créditos). */
  liquidoCentavos: number
  quantidade: number
  porComponente: TotalPorComponenteAluguel[]
  processamentoDesatualizado: boolean
}

/** Agrega as linhas do MÊS de `periodo`. Não deduplica: cada linha é um fato distinto (mesmo princípio de rendas-recebidas). */
export function agregarAluguelAcoesMensal(linhas: readonly LinhaAluguelParaAgregacao[], periodo: Periodo): AluguelAcoesAgregado {
  const doPeriodo = linhas.filter((l) => {
    const p = determinarPeriodo(l.data)
    return p !== null && periodosIguais(p, periodo)
  })

  let liquidoCentavos = 0
  let processamentoDesatualizado = false
  const porComponente = COMPONENTES_ALUGUEL.map((componente) => {
    const doComponente = doPeriodo.filter((l) => l.componente === componente)
    const totalCentavos = doComponente.reduce((s, l) => s + l.valorCentavos, 0)
    liquidoCentavos += E_CREDITO[componente] ? totalCentavos : -totalCentavos
    return { componente, totalCentavos, quantidade: doComponente.length }
  }).filter((c) => c.quantidade > 0)

  for (const l of doPeriodo) processamentoDesatualizado ||= l.processamentoDesatualizado

  return { periodo, liquidoCentavos, quantidade: doPeriodo.length, porComponente, processamentoDesatualizado }
}

export interface MesAluguelAcoes {
  mes: number
  estado: 'com-movimento' | 'zero-legitimo' | 'sem-cobertura'
  liquidoCentavos: number | null
  quantidade: number
  cobertura: CoberturaDoPeriodo
}

export interface AluguelAcoesAnual {
  ano: number
  meses: MesAluguelAcoes[]
  liquidoCentavos: number
  quantidade: number
  porComponente: TotalPorComponenteAluguel[]
  mesesComCoberturaCompleta: number
  anoCompleto: boolean
  processamentoDesatualizado: boolean
}

const MESES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const

export function calcularAluguelAcoesAnual(
  ano: number,
  linhas: readonly LinhaAluguelParaAgregacao[],
  coberturas: readonly CoberturaDaConta[],
  conflitos: readonly CoberturaDaConta[] = []
): AluguelAcoesAnual {
  const meses: MesAluguelAcoes[] = []
  const porComponente = new Map<ComponenteAluguelAcoes, TotalPorComponenteAluguel>()
  let liquidoCentavos = 0
  let quantidade = 0
  let desatualizado = false

  for (const mes of MESES) {
    const periodo: Periodo = { ano, mes }
    const agregado = agregarAluguelAcoesMensal(linhas, periodo)
    const cobertura = avaliarCoberturaDoPeriodo(periodo, coberturas, conflitos)
    const estado: MesAluguelAcoes['estado'] = agregado.quantidade > 0 ? 'com-movimento' : cobertura.estado === 'completa' ? 'zero-legitimo' : 'sem-cobertura'
    meses.push({ mes, estado, liquidoCentavos: estado === 'sem-cobertura' ? null : agregado.liquidoCentavos, quantidade: agregado.quantidade, cobertura })
    liquidoCentavos += agregado.liquidoCentavos
    quantidade += agregado.quantidade
    desatualizado ||= agregado.processamentoDesatualizado
    for (const c of agregado.porComponente) {
      const acc = porComponente.get(c.componente) ?? { componente: c.componente, totalCentavos: 0, quantidade: 0 }
      acc.totalCentavos += c.totalCentavos
      acc.quantidade += c.quantidade
      porComponente.set(c.componente, acc)
    }
  }

  const mesesComCoberturaCompleta = meses.filter((m) => m.cobertura.estado === 'completa').length
  return {
    ano,
    meses,
    liquidoCentavos,
    quantidade,
    porComponente: COMPONENTES_ALUGUEL.flatMap((c) => (porComponente.has(c) ? [porComponente.get(c)!] : [])),
    mesesComCoberturaCompleta,
    anoCompleto: mesesComCoberturaCompleta === 12,
    processamentoDesatualizado: desatualizado
  }
}

/** Anos com evidência real (algum lançamento) — nunca fabrica ano intermediário. */
export function derivarAnosDisponiveisAluguel(linhas: readonly Pick<LinhaAluguelParaAgregacao, 'data'>[]): number[] {
  const anos = new Set<number>()
  for (const l of linhas) {
    const p = determinarPeriodo(l.data)
    if (p) anos.add(p.ano)
  }
  return [...anos].sort((a, b) => a - b)
}
