import type { FluxoDoDinheiroIpc } from '../../../application/ipc-contract'

/**
 * Fluxo do dinheiro: layout do diagrama a partir do read-model `fluxoDoDinheiro`. Nenhuma regra financeira: só geometria. Três colunas — origens, o mês (um único nó central) e
 * destinos. TODA faixa liga uma ponta ao nó central: o diagrama nunca liga uma entrada a uma despesa (o dinheiro é fungível e o Aureon não rastreia isso).
 * Saídas acima das entradas: aparece "Diferença do mês" do lado das origens — é a conta aritmética, NÃO uma origem comprovada.
 */
export type TipoNo = 'origem' | 'diferenca' | 'destino' | 'resultado'

export interface NoSankey {
  id: string
  tipo: TipoNo
  rotulo: string
  centavos: number
  quantidade: number | null
  cor: string
  x: number
  y: number
  h: number
}

export interface FaixaSankey {
  noId: string
  d: string
  largura: number
  cor: string
  tracejada: boolean
}

export interface Geometria {
  W: number
  H: number
  xe: number
  xc: number
  xd: number
  largNo: number
  folga: number
  topo: number
}

export const GEOMETRIA_PADRAO: Geometria = { W: 600, H: 300, xe: 168, xc: 292, xd: 416, largNo: 12, folga: 8, topo: 26 }

export interface Sankey {
  nos: NoSankey[]
  faixas: FaixaSankey[]
  centro: { x: number; y: number; h: number; w: number }
  totalCentavos: number
  geometria: Geometria
}

const ROTULO_ORIGEM: Record<string, string> = { salario: 'Salário identificado', estornos: 'Estornos e devoluções', 'demais-entradas': 'Demais entradas identificadas', 'entradas-sem-finalidade': 'Entradas sem finalidade' }
const COR_ORIGEM: Record<string, string> = { salario: 'var(--cor-marca-forte)', estornos: 'var(--cor-grafico-5)', 'demais-entradas': 'var(--cor-grafico-3)', 'entradas-sem-finalidade': 'var(--cor-nao-identificado)' }
const CORES_CATEGORIA = ['var(--cor-grafico-1)', 'var(--cor-grafico-2)', 'var(--cor-grafico-3)', 'var(--cor-grafico-4)', 'var(--cor-grafico-5)', 'var(--cor-grafico-6)', 'var(--cor-grafico-7)', 'var(--cor-grafico-8)']

export const ROTULO_EXCLUSAO: Record<string, string> = {
  PagamentoFatura: 'Pagamento de fatura',
  TransferenciaInterna: 'Transferências entre contas',
  AporteInvestimento: 'Aportes em investimento',
  ResgateInvestimento: 'Resgates de investimento',
  CompraTerceiros: 'Compras de terceiros',
  RepasseTerceiro: 'Repasses de terceiros'
}

export function nosDoFluxo(f: FluxoDoDinheiroIpc): { origens: Omit<NoSankey, 'x' | 'y' | 'h'>[]; destinos: Omit<NoSankey, 'x' | 'y' | 'h'>[] } {
  const origens: Omit<NoSankey, 'x' | 'y' | 'h'>[] = f.origens.map((o) => ({ id: `o:${o.id}`, tipo: 'origem', rotulo: ROTULO_ORIGEM[o.id] ?? o.id, centavos: o.centavos, quantidade: o.quantidade, cor: COR_ORIGEM[o.id] ?? 'var(--cor-grafico-3)' }))
  if (f.resultadoCentavos < 0) origens.push({ id: 'diferenca', tipo: 'diferenca', rotulo: 'Diferença do mês', centavos: -f.resultadoCentavos, quantidade: null, cor: 'var(--cor-atencao-texto)' })
  let k = 0
  const destinos: Omit<NoSankey, 'x' | 'y' | 'h'>[] = f.destinos.map((d) => {
    if (d.id === 'categoria') return { id: `d:cat:${d.categoria}`, tipo: 'destino' as const, rotulo: d.categoria ?? 'Categoria', centavos: d.centavos, quantidade: d.quantidade, cor: CORES_CATEGORIA[k++ % CORES_CATEGORIA.length]! }
    if (d.id === 'saidas-sem-finalidade') return { id: 'd:saidas-sem-finalidade', tipo: 'destino' as const, rotulo: 'Saídas sem finalidade', centavos: d.centavos, quantidade: d.quantidade, cor: 'var(--cor-nao-identificado)' }
    return { id: 'd:saidas-sem-categoria', tipo: 'destino' as const, rotulo: 'Saídas sem categoria', centavos: d.centavos, quantidade: d.quantidade, cor: 'var(--cor-texto-fraco)' }
  })
  if (f.resultadoCentavos > 0) destinos.push({ id: 'resultado', tipo: 'resultado', rotulo: 'Resultado do mês', centavos: f.resultadoCentavos, quantidade: null, cor: 'var(--cor-grafico-4)' })
  return { origens, destinos }
}

/** `null` quando não há o que desenhar ou os valores não fecham em centavos (nunca desenha um diagrama que não fecha). */
export function montarSankey(f: FluxoDoDinheiroIpc, g: Geometria = GEOMETRIA_PADRAO): Sankey | null {
  if (!f.temCobertura || !f.fechaEmCentavos) return null
  const { origens, destinos } = nosDoFluxo(f)
  const somaL = origens.reduce((s, n) => s + n.centavos, 0)
  const somaR = destinos.reduce((s, n) => s + n.centavos, 0)
  const total = Math.max(somaL, somaR)
  if (total <= 0 || somaL !== somaR) return null
  const area = g.H - g.topo
  const k = Math.min((area - g.folga * (origens.length - 1)) / somaL, (area - g.folga * (destinos.length - 1)) / somaR, area / total)
  if (!(k > 0)) return null
  const empilhar = (lista: Omit<NoSankey, 'x' | 'y' | 'h'>[], x: number): NoSankey[] => {
    const altura = lista.reduce((s, n) => s + n.centavos * k, 0) + g.folga * (lista.length - 1)
    let y = g.topo + (area - altura) / 2
    return lista.map((n) => {
      const h = n.centavos * k
      const no = { ...n, x, y, h }
      y += h + g.folga
      return no
    })
  }
  const esq = empilhar(origens, g.xe)
  const dir = empilhar(destinos, g.xd)
  const yc = g.topo + (area - total * k) / 2
  let ce = yc
  let cd = yc
  const faixas: FaixaSankey[] = []
  const curva = (x1: number, y1: number, x2: number, y2: number) => {
    const m = (x1 + x2) / 2
    return `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}`
  }
  for (const n of esq) {
    faixas.push({ noId: n.id, d: curva(n.x + g.largNo, n.y + n.h / 2, g.xc, ce + n.h / 2), largura: Math.max(n.h, 1), cor: n.cor, tracejada: n.tipo === 'diferenca' })
    ce += n.h
  }
  for (const n of dir) {
    faixas.push({ noId: n.id, d: curva(g.xc + g.largNo, cd + n.h / 2, n.x, n.y + n.h / 2), largura: Math.max(n.h, 1), cor: n.cor, tracejada: false })
    cd += n.h
  }
  return { nos: [...esq, ...dir], faixas, centro: { x: g.xc, y: yc, h: total * k, w: g.largNo }, totalCentavos: total, geometria: g }
}
