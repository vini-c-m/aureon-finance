import type { CSSProperties, ReactNode } from 'react'
import './vidro-fosco.css'

/**
 * Painel de vidro fosco: desfoca e satura o que está atrás, com uma película translúcida, um brilho diagonal e um aro interno de luz.
 * Só CSS (`backdrop-filter`); sem filtro SVG nem WebGL, então não redesenha a cada quadro do fundo animado. Código original deste projeto.
 */
export interface VidroFoscoProps {
  children: ReactNode
  width?: number | string
  height?: number | string
  borderRadius?: number
  /** Desfoque do fundo, em pixels. */
  blur?: number
  /** Brilho extra do fundo visto através do vidro, de 0 a 100 (0 = nenhum). */
  brightness?: number
  /** Opacidade do painel inteiro, de 0 a 1. */
  opacity?: number
  /** Força da película clara sobre o vidro, de 0 a 1. */
  backgroundOpacity?: number
  saturation?: number
  className?: string
}

export default function VidroFosco({ children, width = 200, height = 80, borderRadius = 20, blur = 14, brightness = 10, opacity = 1, backgroundOpacity = 0.3, saturation = 1.25, className = '' }: VidroFoscoProps) {
  const estilo: CSSProperties = {
    width,
    height,
    borderRadius,
    opacity,
    ['--vf-desfoque' as string]: `${blur}px`,
    ['--vf-saturacao' as string]: String(saturation),
    ['--vf-brilho' as string]: String(1 + brightness / 100),
    ['--vf-pelicula' as string]: String(Math.max(0, Math.min(1, backgroundOpacity)))
  }
  return (
    <div className={`vidro-fosco${className ? ` ${className}` : ''}`} style={estilo}>
      <span className="vidro-fosco__brilho" aria-hidden="true" />
      <span className="vidro-fosco__aro" aria-hidden="true" />
      <div className="vidro-fosco__conteudo">{children}</div>
    </div>
  )
}
