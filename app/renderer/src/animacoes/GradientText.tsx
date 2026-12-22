import type { ReactNode } from 'react'
import './texto-animado.css'

/**
 * Texto preenchido por um gradiente que desliza devagar. O gradiente vem de `colors` (os chamadores passam tokens do tema);
 * `yoyo` faz o deslizamento ir e voltar em vez de recomeçar. Código original deste projeto.
 */
export interface GradientTextProps {
  children: ReactNode
  /** Cores do gradiente, em ordem. */
  colors?: string[]
  /** Segundos de um ciclo completo. */
  animationSpeed?: number
  /** Só 'linear' é suportado. */
  variant?: 'linear'
  /** Vai e volta (padrão: recomeça). */
  yoyo?: boolean
  className?: string
}

export default function GradientText({ children, colors = ['#ffffff', '#4ad496', '#ffffff'], animationSpeed = 12, yoyo = true, className = '' }: GradientTextProps) {
  return (
    <span
      className={`gradient-text${className ? ` ${className}` : ''}`}
      data-yoyo={yoyo ? '' : undefined}
      style={{
        ['--gt-gradiente' as string]: `linear-gradient(90deg, ${colors.join(', ')})`,
        ['--gt-duracao' as string]: `${animationSpeed}s`
      }}
    >
      {children}
    </span>
  )
}
