import type { FundoInformadoIpc, GrupoRetornoInformadoIpc, PeriodoIpc } from '../../../application/ipc-contract'

/**
 * Seleção e apresentação da página Performance. Nada aqui calcula retorno,
 * soma valores ou decide regra financeira: só recorta (período, titular) o que
 * o backend já entregou e traduz rótulos. Percentuais e dinheiro chegam
 * prontos; aqui só formatação pt-BR.
 */

export type Janela = 'mes' | 'ano' | 'doze'
export const JANELAS: readonly Janela[] = ['mes', 'ano', 'doze']
export const ROTULO_JANELA: Record<Janela, string> = { mes: 'Mês', ano: 'Ano', doze: '12 meses' }
export const TEXTO_JANELA: Record<Janela, string> = { mes: 'no mês', ano: 'no ano', doze: 'em 12 meses' }

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

export function chaveCompetencia(p: PeriodoIpc): string {
  return `${p.ano}-${String(p.mes).padStart(2, '0')}`
}

export function periodoDe(competencia: string): PeriodoIpc {
  const [ano, mes] = competencia.split('-')
  return { ano: Number(ano), mes: Number(mes) }
}

/** "2026-03" → "mar/2026". */
export function rotuloCompetencia(competencia: string): string {
  const p = periodoDe(competencia)
  return `${MESES[p.mes - 1]}/${p.ano}`
}

/** "2026-04-02 08:30" → "02/04/2026"; "2026-04-02" → "02/04/2026". */
export function dataEmissao(iso: string): string {
  const [d] = iso.split(' ')
  const [a, m, dia] = d!.split('-')
  return `${dia}/${m}/${a}`
}

/** Percentual publicado, já em pontos percentuais: "+1,09%" / "−0,52%". */
export function formatarPercentual(valor: number): string {
  const abs = Math.abs(valor).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (valor > 0) return `+${abs}%`
  if (valor < 0) return `−${abs}%`
  return `${abs}%`
}

export function valorDaJanela(f: FundoInformadoIpc, janela: Janela): { fundo: number | null; benchmark: number | null } | null {
  if (!f.valores) return null
  return janela === 'mes' ? f.valores.mes : janela === 'ano' ? f.valores.ano : f.valores.dozeMeses
}

export type EstadoFundo = { tipo: 'divergente' } | { tipo: 'parcial'; motivo: string } | { tipo: 'ok' }

/** Parcial: o documento não traz benchmark ou não traz 12 meses. Divergente tem prioridade. */
export function estadoDoFundo(f: FundoInformadoIpc): EstadoFundo {
  if (f.divergente || !f.valores) return { tipo: 'divergente' }
  if (f.benchmark === null) return { tipo: 'parcial', motivo: 'sem benchmark' }
  if (f.valores.dozeMeses.fundo === null) return { tipo: 'parcial', motivo: '12 meses não informado' }
  return { tipo: 'ok' }
}

export function chaveFundo(g: GrupoRetornoInformadoIpc, f: FundoInformadoIpc): string {
  return `${g.origemId}|${f.nomeFundo.trim().toLowerCase()}`
}

export interface BlocoOrigem {
  origemId: string
  /** Final da conta já mascarado. */
  contaMascarada: string
  /** Titular do vínculo da conta (identificado pela Capa, S3, ou declarado); `null` = sem titular comprovado. Vale para a conta em qualquer mês. */
  titular: string | null
  titularOrigem: 'identificado-pela-capa' | 'pessoa' | null
  grupos: GrupoRetornoInformadoIpc[]
}

/**
 * Recorta por competência. Cada origem documental (conta) conhecida em QUALQUER competência vira um bloco;
 * sem documento no período, o bloco fica vazio (ausência declarada, nunca zero). Sem vínculo humano
 * conta → pessoa, não há agrupamento nem filtro por titular.
 */
export function recortarInformado(grupos: readonly GrupoRetornoInformadoIpc[], competencia: string | null): BlocoOrigem[] {
  const origens = new Map<string, { contaMascarada: string; titular: string | null; titularOrigem: BlocoOrigem['titularOrigem'] }>()
  for (const g of grupos) {
    const atual = origens.get(g.origemId)
    // o titular é da CONTA (igual em todos os meses); basta algum grupo que o traga
    if (!atual) origens.set(g.origemId, { contaMascarada: g.contaMascarada, titular: g.titular ?? null, titularOrigem: g.titularOrigem ?? null })
    else if (atual.titular === null && g.titular) origens.set(g.origemId, { ...atual, titular: g.titular, titularOrigem: g.titularOrigem ?? null })
  }
  return [...origens.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([origemId, conta]) => ({ origemId, ...conta, grupos: grupos.filter((g) => g.origemId === origemId && g.competencia === competencia) }))
}

export interface PontoSerie {
  competencia: string
  /** `valor`: retorno do mês publicado; `divergente`: emissões em conflito; `sem-documento`: nenhum documento para o fundo naquela competência. */
  estado: 'valor' | 'divergente' | 'sem-documento'
  fundo: number | null
  benchmark: number | null
}

/** Retorno do mês de UM fundo em cada competência com documento — nunca interpola lacuna. */
export function serieDoFundo(grupos: readonly GrupoRetornoInformadoIpc[], origemId: string, nomeFundo: string, competencias: readonly string[]): PontoSerie[] {
  const k = nomeFundo.trim().toLowerCase()
  return competencias.map((competencia) => {
    const f = grupos.find((g) => g.origemId === origemId && g.competencia === competencia)?.fundos.find((x) => x.nomeFundo.trim().toLowerCase() === k)
    if (!f) return { competencia, estado: 'sem-documento', fundo: null, benchmark: null }
    if (f.divergente || !f.valores) return { competencia, estado: 'divergente', fundo: null, benchmark: null }
    return { competencia, estado: 'valor', fundo: f.valores.mes.fundo, benchmark: f.valores.mes.benchmark }
  })
}
