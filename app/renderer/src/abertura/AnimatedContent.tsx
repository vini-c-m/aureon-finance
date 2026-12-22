import type { ReactNode } from 'react'
import { useRevelacao } from './revelacao'
import './revelar.css'

/**
 * Entrada do conteúdo subindo de uma distância curta, com leve ampliação. Só entra (não há saída). Código original deste projeto.
 */
export interface AnimatedContentProps {
  children: ReactNode
  trigger?: 'mount'
  /** Segundos. */
  delay?: number
  /** Segundos. */
  duration?: number
  /** Pixels percorridos de baixo para cima. */
  distance?: number
  /** Escala inicial (1 = sem ampliação). */
  scale?: number
  className?: string
}

export default function AnimatedContent({ children, delay = 0, duration = 0.7, distance = 22, scale = 0.94, className = '' }: AnimatedContentProps) {
  const fase = useRevelacao({ atraso: delay, duracao: duration })
  return (
    <div
      className={`revelar revelar--sobe${className ? ` ${className}` : ''}`}
      data-fase={fase}
      style={{ ['--revelar-duracao' as string]: `${duration}s`, ['--revelar-distancia' as string]: `${distance}px`, ['--revelar-escala' as string]: String(scale) }}
    >
      {children}
    </div>
  )
}
