import { determinarPeriodo, periodosIguais, type Periodo } from './periodo.js'
import { diasDescobertos, unirIntervalos, type IntervaloDias } from './escopo-extrato-conta.js'

/**
 * Meus Proventos — domínio analítico das rendas EFETIVAMENTE RECEBIDAS
 * . Só agrega, em centavos inteiros, o
 * fato único que a Conta Corrente BTG já extraiu e a vigência já filtrou
 * (`listarRendasRecebidasVigentes`); não cria fato, tabela nem cópia. Data
 * governante exclusiva: data do crédito. Sem titularidade. Sem Valores em
 * Trânsito, sem ledger manual.
 *
 * Natureza documental (`Dividendo` | `JurosSobreCapital` | `RendimentoFii`) e
 * grupo de apresentação (`Dividendos` | `RendimentosFii`) são atributos
 * separados: o agrupamento é uma tabela derivada e nunca substitui a natureza.
 */

export type NaturezaRenda = 'Dividendo' | 'JurosSobreCapital' | 'RendimentoFii' | 'RendimentoAcao'
export type GrupoRenda = 'Dividendos' | 'RendimentosFii' | 'RendimentosAcoes'

export const NATUREZAS_RENDA: readonly NaturezaRenda[] = ['Dividendo', 'JurosSobreCapital', 'RendimentoFii', 'RendimentoAcao']
export const GRUPOS_RENDA: readonly GrupoRenda[] = ['Dividendos', 'RendimentosFii', 'RendimentosAcoes']

const GRUPO_POR_NATUREZA: Readonly<Record<NaturezaRenda, GrupoRenda>> = {
  Dividendo: 'Dividendos',
  JurosSobreCapital: 'Dividendos', // decisão do usuário: JCP se apresenta em Dividendos (natureza preservada)
  RendimentoFii: 'RendimentosFii',
  RendimentoAcao: 'RendimentosAcoes' // D9 (aprovada 25/11/2026): rubrica própria "Rendimentos de ações", separada de Dividendos
}

export class NaturezaRendaDesconhecidaError extends Error {}

export function ehNaturezaRenda(valor: string): valor is NaturezaRenda {
  return (NATUREZAS_RENDA as readonly string[]).includes(valor)
}

/** Natureza fora do contrato nunca é agrupada por adivinhação: erro explícito. */
export function grupoDaNatureza(natureza: string): GrupoRenda {
  if (!ehNaturezaRenda(natureza)) throw new NaturezaRendaDesconhecidaError(`natureza de renda fora do contrato: ${natureza}`)
  return GRUPO_POR_NATUREZA[natureza]
}

export interface RendaParaAgregacao {
  documentoFisicoId: string
  /** Linha do documento (proveniência) — desempata a ordenação de forma determinística. */
  linha: number
  /** ISO yyyy-mm-dd — data do crédito efetivo. */
  dataCredito: string
  natureza: string
  /** Centavos inteiros exatos. */
  valorCentavos: number
  ticker: string | null
  descricaoOriginal: string
  processamentoDesatualizado: boolean
}

/** Ativo: ticker só quando estruturalmente extraído; senão a identificação textual que a fonte traz (sem inferir ticker nem casar com a carteira). */
export type AtivoRenda = { tipo: 'ticker'; ticker: string } | { tipo: 'sem-ticker'; identificacao: string }

function colapsarEspacos(texto: string): string {
  return texto.normalize('NFC').replace(/\s+/g, ' ').trim()
}

export function identificarAtivo(renda: Pick<RendaParaAgregacao, 'ticker' | 'descricaoOriginal'>): AtivoRenda {
  if (renda.ticker !== null) return { tipo: 'ticker', ticker: renda.ticker }
  return { tipo: 'sem-ticker', identificacao: colapsarEspacos(renda.descricaoOriginal) }
}

export function chaveAtivo(ativo: AtivoRenda): string {
  return ativo.tipo === 'ticker' ? `ticker:${ativo.ticker}` : `texto:${ativo.identificacao}`
}

export interface TotalPorNatureza {
  natureza: NaturezaRenda
  totalCentavos: number
  quantidade: number
}

export interface TotalPorGrupo {
  grupo: GrupoRenda
  totalCentavos: number
  quantidade: number
  /** Naturezas documentais originais do grupo, preservadas. */
  porNatureza: TotalPorNatureza[]
}

export interface TotalPorAtivo {
  ativo: AtivoRenda
  totalCentavos: number
  quantidade: number
  porNatureza: TotalPorNatureza[]
}

export interface RendaAgregada extends RendaParaAgregacao {
  natureza: NaturezaRenda
  grupo: GrupoRenda
  ativo: AtivoRenda
}

export interface AgregadoRendasRecebidas {
  periodo: Periodo
  totalCentavos: number
  quantidade: number
  porGrupo: TotalPorGrupo[]
  porAtivo: TotalPorAtivo[]
  rendas: RendaAgregada[]
  /** `true` se ALGUMA renda do período vem de extração de versão anterior da capacidade. */
  processamentoDesatualizado: boolean
}

function somarNaturezas(rendas: readonly RendaAgregada[]): TotalPorNatureza[] {
  return NATUREZAS_RENDA.map((natureza) => {
    const doTipo = rendas.filter((r) => r.natureza === natureza)
    return { natureza, totalCentavos: doTipo.reduce((s, r) => s + r.valorCentavos, 0), quantidade: doTipo.length }
  }).filter((n) => n.quantidade > 0)
}

function ordenar(rendas: readonly RendaAgregada[]): RendaAgregada[] {
  return [...rendas].sort(
    (a, b) =>
      a.dataCredito.localeCompare(b.dataCredito) ||
      a.documentoFisicoId.localeCompare(b.documentoFisicoId) ||
      a.linha - b.linha
  )
}

/**
 * Agrega as rendas do MÊS de `periodo`, decidido pela data do crédito. Soma
 * inteira de centavos; nenhum float. Ordenação determinística, independente
 * da ordem de importação/chegada. Não deduplica: cada linha é um fato distinto.
 */
export function agregarRendasRecebidas(rendas: readonly RendaParaAgregacao[], periodo: Periodo): AgregadoRendasRecebidas {
  const doPeriodo: RendaAgregada[] = []
  for (const r of rendas) {
    const p = determinarPeriodo(r.dataCredito)
    if (p === null || !periodosIguais(p, periodo)) continue
    const natureza = r.natureza
    if (!ehNaturezaRenda(natureza)) throw new NaturezaRendaDesconhecidaError(`natureza de renda fora do contrato: ${natureza}`)
    doPeriodo.push({ ...r, natureza, grupo: grupoDaNatureza(natureza), ativo: identificarAtivo(r) })
  }
  const ordenadas = ordenar(doPeriodo)

  const porGrupo: TotalPorGrupo[] = GRUPOS_RENDA.map((grupo) => {
    const doGrupo = ordenadas.filter((r) => r.grupo === grupo)
    return {
      grupo,
      totalCentavos: doGrupo.reduce((s, r) => s + r.valorCentavos, 0),
      quantidade: doGrupo.length,
      porNatureza: somarNaturezas(doGrupo)
    }
  }).filter((g) => g.quantidade > 0)

  const mapaAtivos = new Map<string, RendaAgregada[]>()
  for (const r of ordenadas) {
    const chave = chaveAtivo(r.ativo)
    mapaAtivos.set(chave, [...(mapaAtivos.get(chave) ?? []), r])
  }
  const porAtivo: TotalPorAtivo[] = [...mapaAtivos.entries()]
    .map(([, lista]) => ({
      ativo: lista[0]!.ativo,
      totalCentavos: lista.reduce((s, r) => s + r.valorCentavos, 0),
      quantidade: lista.length,
      porNatureza: somarNaturezas(lista)
    }))
    .sort((a, b) => b.totalCentavos - a.totalCentavos || chaveAtivo(a.ativo).localeCompare(chaveAtivo(b.ativo)))

  return {
    periodo,
    totalCentavos: ordenadas.reduce((s, r) => s + r.valorCentavos, 0),
    quantidade: ordenadas.length,
    porGrupo,
    porAtivo,
    rendas: ordenadas,
    processamentoDesatualizado: ordenadas.some((r) => r.processamentoDesatualizado)
  }
}

/** Períodos com pelo menos um crédito real — nunca fabrica mês intermediário. Ordem cronológica. */
export function derivarPeriodosDisponiveis(rendas: readonly Pick<RendaParaAgregacao, 'dataCredito'>[]): Periodo[] {
  const vistos = new Set<string>()
  const periodos: Periodo[] = []
  for (const r of rendas) {
    const p = determinarPeriodo(r.dataCredito)
    if (p === null) continue
    const chave = `${p.ano}-${p.mes}`
    if (vistos.has(chave)) continue
    vistos.add(chave)
    periodos.push(p)
  }
  return periodos.sort((a, b) => a.ano - b.ano || a.mes - b.mes)
}

export interface CoberturaDaConta {
  contaId: string
  inicio: string
  fim: string
}

export interface CoberturaDoPeriodo {
  /** `completa`: TODA conta conhecida tem extrato vigente cobrindo o mês inteiro. `nenhuma`: nenhum dia do mês coberto. */
  estado: 'completa' | 'parcial' | 'nenhuma'
  contasConhecidas: number
  contasComCoberturaCompleta: number
  /** Presente (`true`) quando um extrato em CONFLITO de vigência toca o período: nunca soma, mas impede `completa`. */
  conflitoVigencia?: true
}

function limitesDoMes(periodo: Periodo): IntervaloDias {
  const mm = String(periodo.mes).padStart(2, '0')
  const ultimo = new Date(Date.UTC(periodo.ano, periodo.mes, 0)).getUTCDate()
  return { inicio: `${periodo.ano}-${mm}-01`, fim: `${periodo.ano}-${mm}-${String(ultimo).padStart(2, '0')}` }
}

/**
 * Cobertura do mês pelos extratos VIGENTES, por conta. Só ela autoriza um zero
 * legítimo: sem cobertura completa, ausência de crédito não é "R$ 0,00".
 */
export function avaliarCoberturaDoPeriodo(
  periodo: Periodo,
  coberturas: readonly CoberturaDaConta[],
  conflitos: readonly CoberturaDaConta[] = []
): CoberturaDoPeriodo {
  const mes = limitesDoMes(periodo)
  const porConta = new Map<string, IntervaloDias[]>()
  for (const c of coberturas) porConta.set(c.contaId, [...(porConta.get(c.contaId) ?? []), { inicio: c.inicio, fim: c.fim }])
  // Conta que só tem extrato em conflito continua CONHECIDA (sem cobertura vigente): nunca some do universo.
  for (const c of conflitos) if (!porConta.has(c.contaId)) porConta.set(c.contaId, [])

  let completas = 0
  let algumDiaCoberto = false
  for (const intervalos of porConta.values()) {
    const uniao = unirIntervalos(intervalos)
    const descobertos = diasDescobertos(mes, uniao)
    if (descobertos.length === 0) completas++
    if (uniao.some((i) => i.inicio <= mes.fim && mes.inicio <= i.fim)) algumDiaCoberto = true
  }
  const conhecidas = porConta.size
  const conflitoNoPeriodo = conflitos.some((c) => c.inicio <= mes.fim && mes.inicio <= c.fim)
  // Um extrato em conflito que toca o mês pode conter créditos que não foram lidos: o mês nunca é "completo".
  const completa = conhecidas > 0 && completas === conhecidas && !conflitoNoPeriodo
  const estado = completa ? 'completa' : algumDiaCoberto ? 'parcial' : 'nenhuma'
  return { estado, contasConhecidas: conhecidas, contasComCoberturaCompleta: completas, ...(conflitoNoPeriodo ? { conflitoVigencia: true as const } : {}) }
}
