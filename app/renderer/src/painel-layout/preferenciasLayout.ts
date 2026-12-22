import { CATALOGOS, ordemPadrao, type Catalogo, type TelaLayout } from './catalogo'
import { FAIXAS, type Faixa } from './faixas'

export const CHAVE = 'aureon:layout-cartoes:v1'
export interface LayoutFaixa {
  ordem: string[]
  spans: Record<string, number>
  colunas: Record<string, number>
  salvoEm: string
}
export type Layouts = Partial<Record<TelaLayout, Partial<Record<Faixa, LayoutFaixa>>>>
type Estado = 'padrao' | 'salvo' | 'corrompido' | 'indisponivel' | 'sessao'
interface Preferencias { estado: Estado; layouts: Layouts }
let sessao: Layouts | undefined

function objeto(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === 'object' && !Array.isArray(valor) ? valor as Record<string, unknown> : {}
}

export function ordemCompleta(catalogo: Catalogo, ordem: string[] = []): string[] {
  const padrao = ordemPadrao(catalogo)
  const prioridades = new Map(padrao.map(({ id, prioridade }) => [id, prioridade]))
  const resultado = [...new Set(ordem.filter((id) => prioridades.has(id)))]
  for (const { id, prioridade } of padrao) {
    if (resultado.includes(id)) continue
    const indice = resultado.findIndex((outro) => prioridades.get(outro)! > prioridade)
    resultado.splice(indice < 0 ? resultado.length : indice, 0, id)
  }
  return resultado
}

export function lerPreferencias(): Preferencias {
  if (sessao) return { estado: 'sessao', layouts: sessao }
  let texto: string | null
  try {
    texto = localStorage.getItem(CHAVE)
  } catch {
    return { estado: 'indisponivel', layouts: {} }
  }
  if (texto === null) return { estado: 'padrao', layouts: {} }
  try {
    if (texto.length > 32 * 1024) throw new Error()
    const valor = objeto(JSON.parse(texto))
    if (valor.versao !== 1) throw new Error()
    const layouts: Layouts = {}
    for (const catalogo of CATALOGOS) {
      for (const faixa of FAIXAS) {
        const salvo = objeto(objeto(objeto(valor.layouts)[catalogo.telaId])[faixa])
        if (!Array.isArray(salvo.ordem) || salvo.ordem.length > 64) continue
        const ordem = ordemCompleta(catalogo, salvo.ordem.filter((id): id is string => typeof id === 'string'))
        const spans: Record<string, number> = {}
        const colunas: Record<string, number> = {}
        for (const { id, redimensionavel } of catalogo.cartoes) {
          const span = objeto(salvo.spans)[id]
          const coluna = objeto(salvo.colunas)[id]
          if (redimensionavel && typeof span === 'number' && Number.isInteger(span)) spans[id] = Math.max(1, Math.min(8, span))
          if (typeof coluna === 'number' && Number.isInteger(coluna) && coluna >= 0 && coluna < 8) colunas[id] = coluna
        }
        const salvoEm = typeof salvo.salvoEm === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(salvo.salvoEm) ? salvo.salvoEm : ''
        const tela = layouts[catalogo.telaId] ??= {}
        tela[faixa] = { ordem, spans, colunas, salvoEm }
      }
    }
    return { estado: Object.keys(layouts).length ? 'salvo' : 'padrao', layouts }
  } catch {
    return { estado: 'corrompido', layouts: {} }
  }
}

export function salvarPreferencias(layouts: Layouts): Preferencias {
  try {
    localStorage.setItem(CHAVE, JSON.stringify({ versao: 1, layouts }))
    sessao = undefined
    return { estado: 'salvo', layouts }
  } catch {
    sessao = layouts
    return { estado: 'sessao', layouts }
  }
}
