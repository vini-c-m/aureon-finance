import type { DespesaDoDiaItemIpc, DespesasPorDiaIpc, ForaDoCalendarioItemIpc, ForaDoCalendarioMotivoIpc, MotivoForaDoCalendarioIpc } from '../../../application/ipc-contract'

/**
 * Calendário de gastos: só APRESENTAÇÃO do read-model `despesasPorDia`. Nenhuma regra financeira aqui: o backend decide o que é despesa de consumo e em que dia ela cai.
 * Estados do dia: com lançamento · sem lançamento (a cobertura do dia NÃO é comprovada — nenhuma fonte de Despesas declara período) · sem cobertura (mês sem nenhuma fonte) ·
 * futuro. Não existe "coberto e sem despesa": dia sem lançamento nunca é apresentado como "sem despesa".
 */
export type EstadoDia = 'com-lancamento' | 'sem-lancamento' | 'sem-cobertura' | 'futuro'

export interface CelulaDia {
  dia: number
  /** ISO `AAAA-MM-DD`. */
  data: string
  estado: EstadoDia
  /** 0 = sem lançamento; 1–5 = intensidade relativa ao maior dia do mês exibido (raiz quadrada, para um dia caro não achatar os demais). */
  nivel: 0 | 1 | 2 | 3 | 4 | 5
  centavos: number
  quantidade: number
  itens: DespesaDoDiaItemIpc[]
}

export interface FiltroCalendario {
  categoria: string | null
  fonte: string | null
}

export const SEM_FILTRO: FiltroCalendario = { categoria: null, fonte: null }

export function nivelDeIntensidade(centavos: number, maximo: number): 0 | 1 | 2 | 3 | 4 | 5 {
  if (centavos <= 0 || maximo <= 0) return 0
  const r = Math.sqrt(centavos / maximo)
  return r < 0.22 ? 1 : r < 0.38 ? 2 : r < 0.55 ? 3 : r < 0.78 ? 4 : 5
}

export function diasNoMes(ano: number, mes: number): number {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate()
}

/** Dia da semana (0 = domingo) do dia 1º do mês — o deslocamento da primeira linha da grade. */
export function deslocamentoDaSemana(ano: number, mes: number): number {
  return new Date(Date.UTC(ano, mes - 1, 1)).getUTCDay()
}

const dois = (n: number) => String(n).padStart(2, '0')
export const isoLocal = (d: Date) => `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`

export function itensFiltrados(itens: readonly DespesaDoDiaItemIpc[], f: FiltroCalendario): DespesaDoDiaItemIpc[] {
  return itens.filter((i) => (f.categoria === null || i.categoria === f.categoria) && (f.fonte === null || i.fonte === f.fonte))
}

export function categoriasDoCalendario(dados: DespesasPorDiaIpc): string[] {
  return [...new Set(dados.dias.flatMap((d) => d.itens.map((i) => i.categoria)))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
}

export function fontesDoCalendario(dados: DespesasPorDiaIpc): string[] {
  return [...new Set(dados.dias.flatMap((d) => d.itens.map((i) => i.fonte).filter((f): f is string => f !== null)))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
}

export interface GradeCalendario {
  celulas: CelulaDia[]
  deslocamento: number
  /** Σ dos dias exibidos (com o filtro). Sem filtro: + `foraDoCalendario` = Σ despesas por categoria (invariante do backend). */
  totalCentavos: number
  maximoCentavos: number
}

export function montarGrade(dados: DespesasPorDiaIpc, filtro: FiltroCalendario, hoje: Date): GradeCalendario {
  const { ano, mes } = dados.periodo
  const n = diasNoMes(ano, mes)
  const hojeIso = isoLocal(hoje)
  const porData = new Map(dados.dias.map((d) => [d.data, d]))
  const base = Array.from({ length: n }, (_, i) => {
    const dia = i + 1
    const data = `${ano}-${dois(mes)}-${dois(dia)}`
    const registro = porData.get(data)
    const itens = registro ? itensFiltrados(registro.itens, filtro) : []
    const centavos = itens.reduce((s, x) => s + x.centavos, 0)
    return { dia, data, itens, centavos, quantidade: itens.length }
  })
  const maximoCentavos = Math.max(0, ...base.map((c) => c.centavos))
  const celulas: CelulaDia[] = base.map((c) => {
    const estado: EstadoDia = c.data > hojeIso ? 'futuro' : !dados.temCobertura ? 'sem-cobertura' : c.centavos > 0 ? 'com-lancamento' : 'sem-lancamento'
    return { ...c, estado, nivel: estado === 'com-lancamento' ? nivelDeIntensidade(c.centavos, maximoCentavos) : 0 }
  })
  return { celulas, deslocamento: deslocamentoDaSemana(ano, mes), totalCentavos: celulas.reduce((s, c) => s + c.centavos, 0), maximoCentavos }
}

export const ROTULO_ESTADO: Record<EstadoDia, string> = {
  'com-lancamento': 'Com lançamento',
  'sem-lancamento': 'Sem lançamento — cobertura do dia não comprovada',
  'sem-cobertura': 'Sem cobertura — nenhum documento neste mês',
  futuro: 'Dia futuro'
}

/**
 * Faixa "Fora do calendário": consumo do mês que NÃO tem dia no calendário. Só apresentação do que o backend separou por motivo; nada é inferido nem redistribuído. O filtro de categoria/fonte
 * recorta os itens como na grade, para as duas partes continuarem comparáveis.
 */
export const ROTULO_MOTIVO_FORA: Record<MotivoForaDoCalendarioIpc, { titulo: string; explicacao: string }> = {
  'documento-sem-ano': { titulo: 'Documento sem ano', explicacao: 'O documento imprime só o dia e o mês (por exemplo, 15/03). O Aureon não inventa o ano, então não coloca a compra num dia do calendário. Ela continua nas despesas do mês, conforme o mês da fatura.' },
  'compra-de-mes-anterior': { titulo: 'Compra de mês anterior', explicacao: 'A data da compra é de um mês anterior. Ela entra neste mês pelo mês da fatura (vencimento ou decisão sua), não por um dia daqui.' },
  'outra-data': { titulo: 'Outra data', explicacao: 'Data posterior ao mês ou que o documento não permite ler com segurança. Continua nas despesas do mês; não é posta em nenhum dia.' }
}

export interface GrupoForaPorFonte {
  fonte: string
  quantidade: number
  centavos: number
  categorias: Array<{ categoria: string; quantidade: number; centavos: number; itens: ForaDoCalendarioItemIpc[] }>
}

export function agruparForaPorFonteCategoria(itens: readonly ForaDoCalendarioItemIpc[]): GrupoForaPorFonte[] {
  const porFonte = new Map<string, Map<string, ForaDoCalendarioItemIpc[]>>()
  for (const i of itens) {
    const fonte = i.fonte ?? 'Fonte não identificada'
    const cats = porFonte.get(fonte) ?? new Map<string, ForaDoCalendarioItemIpc[]>()
    cats.set(i.categoria, [...(cats.get(i.categoria) ?? []), i])
    porFonte.set(fonte, cats)
  }
  const soma = (xs: readonly { centavos: number }[]) => xs.reduce((s, x) => s + x.centavos, 0)
  return [...porFonte.entries()]
    .map(([fonte, cats]) => {
      const categorias = [...cats.entries()].map(([categoria, its]) => ({ categoria, quantidade: its.length, centavos: soma(its), itens: [...its].sort((a, b) => b.centavos - a.centavos || a.descricao.localeCompare(b.descricao, 'pt-BR')) })).sort((a, b) => b.centavos - a.centavos || a.categoria.localeCompare(b.categoria, 'pt-BR'))
      return { fonte, quantidade: categorias.reduce((s, c) => s + c.quantidade, 0), centavos: soma(categorias), categorias }
    })
    .sort((a, b) => b.centavos - a.centavos || a.fonte.localeCompare(b.fonte, 'pt-BR'))
}

export interface MotivoForaFiltrado {
  motivo: MotivoForaDoCalendarioIpc
  quantidade: number
  centavos: number
  itens: ForaDoCalendarioItemIpc[]
}

export function foraFiltrado(motivos: readonly ForaDoCalendarioMotivoIpc[], f: FiltroCalendario): { motivos: MotivoForaFiltrado[]; quantidade: number; centavos: number } {
  const lista = motivos
    .map((m) => {
      const itens = m.itens.filter((i) => (f.categoria === null || i.categoria === f.categoria) && (f.fonte === null || i.fonte === f.fonte))
      return { motivo: m.motivo, quantidade: itens.length, centavos: itens.reduce((s, i) => s + i.centavos, 0), itens }
    })
    .filter((m) => m.quantidade > 0)
  return { motivos: lista, quantidade: lista.reduce((s, m) => s + m.quantidade, 0), centavos: lista.reduce((s, m) => s + m.centavos, 0) }
}
