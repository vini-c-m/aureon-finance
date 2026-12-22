import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Estado da janela principal entre execuções: tamanho, posição e "maximizada". Antes a janela sempre abria em 1200×800 e a pessoa precisava maximizar
 * de novo. É preferência de apresentação, não dado financeiro: um JSON pequeno no diretório do perfil, lido e gravado só pelo processo principal. Qualquer arquivo ausente,
 * ilegível ou fora do esperado vira "sem estado" (abre no padrão). Uma posição que ficou fora de todos os monitores (monitor desconectado) é descartada: a janela abre centralizada.
 */
export interface EstadoJanela {
  width: number
  height: number
  /** Ausentes = deixar o sistema posicionar. */
  x?: number
  y?: number
  maximizada: boolean
}

export interface AreaDoMonitor {
  x: number
  y: number
  width: number
  height: number
}

export const TAMANHO_PADRAO = { width: 1200, height: 800 } as const
export const TAMANHO_MINIMO = { width: 900, height: 600 } as const
const LIMITE = 20_000
const VISIVEL_MINIMO = 120

const numeroValido = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= LIMITE

export function lerEstadoJanela(arquivo: string): EstadoJanela | null {
  try {
    const bruto = JSON.parse(readFileSync(arquivo, 'utf8')) as Record<string, unknown>
    const largura = bruto['width']
    const altura = bruto['height']
    const maximizada = bruto['maximizada']
    if (!numeroValido(largura) || !numeroValido(altura) || typeof maximizada !== 'boolean') return null
    const estado: EstadoJanela = { width: Math.round(largura), height: Math.round(altura), maximizada }
    const x = bruto['x']
    const y = bruto['y']
    if (numeroValido(x) && numeroValido(y)) {
      estado.x = Math.round(x)
      estado.y = Math.round(y)
    }
    return estado
  } catch {
    return null
  }
}

/** Gravação atômica (temporário + renomear); nunca lança: perder a preferência de janela não pode atrapalhar o app. */
export function gravarEstadoJanela(arquivo: string, estado: EstadoJanela): boolean {
  try {
    mkdirSync(path.dirname(arquivo), { recursive: true })
    const temporario = `${arquivo}.tmp`
    writeFileSync(temporario, JSON.stringify(estado), 'utf8')
    renameSync(temporario, arquivo)
    return true
  } catch {
    return false
  }
}

const sobreposicao = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))

/** Garante tamanho mínimo e que ao menos um pedaço útil da janela caiba em algum monitor; senão descarta a posição (o sistema centraliza). */
export function ajustarAosMonitores(estado: EstadoJanela, monitores: readonly AreaDoMonitor[]): EstadoJanela {
  const width = Math.max(TAMANHO_MINIMO.width, estado.width)
  const height = Math.max(TAMANHO_MINIMO.height, estado.height)
  const x = estado.x
  const y = estado.y
  if (x === undefined || y === undefined || monitores.length === 0) return { width, height, maximizada: estado.maximizada }
  const visivel = monitores.some((m) => sobreposicao(x, x + width, m.x, m.x + m.width) >= VISIVEL_MINIMO && sobreposicao(y, y + height, m.y, m.y + m.height) >= VISIVEL_MINIMO)
  return visivel ? { width, height, x, y, maximizada: estado.maximizada } : { width, height, maximizada: estado.maximizada }
}
