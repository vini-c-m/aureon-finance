import type { ReactNode } from 'react'
import { useRevelacao } from './revelacao'
import './revelar.css'

/**
 * Revela o conteúdo com um esmaecimento ('fade') ou com um esmaecimento que sai de leve desfoque ('focus').
 * Só REVELA: a saída de uma tela é um estado explícito de quem usa o componente. Código original deste projeto.
 */
export interface FadeContentProps {
  children: ReactNode
  /** Único gatilho suportado: ao montar. */
  trigger?: 'mount'
  effect?: 'fade' | 'focus'
  /** Segundos. */
  delay?: number
  /** Segundos. */
  duration?: number
  className?: string
  onStart?: () => void
  onComplete?: () => void
}

export default function FadeContent({ children, effect = 'fade', delay = 0, duration = 0.5, className = '', onStart, onComplete }: FadeContentProps) {
  const fase = useRevelacao({ atraso: delay, duracao: duration, aoIniciar: onStart, aoConcluir: onComplete })
  return (
    <div
      className={`revelar revelar--${effect}${className ? ` ${className}` : ''}`}
      data-fase={fase}
      style={{ ['--revelar-duracao' as string]: `${duration}s` }}
    >
      {children}
    </div>
  )
}
