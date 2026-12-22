import { Fragment } from 'react'
import './texto-animado.css'

/**
 * Texto que entra palavra por palavra (ou letra por letra), saindo de um desfoque. O texto inteiro fica no DOM desde o primeiro quadro
 * (leitores de tela e testes enxergam a frase completa); só a aparência é animada, por @keyframes em `texto-animado.css`.
 * Código original deste projeto.
 */
export interface BlurTextProps {
  text: string
  /** `data-testid` do parágrafo. */
  testId?: string
  className?: string
  /** Único gatilho suportado: a animação começa ao montar. */
  trigger?: 'load'
  animateBy?: 'words' | 'letters'
  /** Intervalo entre um item e o seguinte, em milissegundos. */
  delay?: number
  /** Duração da entrada de cada item, em segundos. */
  stepDuration?: number
  /** Desfoque inicial, em pixels. */
  blur?: number
  /** Deslocamento inicial, em pixels. */
  distance?: number
  /** De onde o item vem: 'top' desce, 'bottom' sobe. */
  direction?: 'top' | 'bottom'
}

export default function BlurText({ text, testId, className = '', animateBy = 'words', delay = 90, stepDuration = 0.28, blur = 8, distance = 14, direction = 'top' }: BlurTextProps) {
  const itens = animateBy === 'words' ? text.split(' ') : Array.from(text)
  const sinal = direction === 'top' ? -1 : 1
  return (
    <p
      className={`blur-text${className ? ` ${className}` : ''}`}
      data-por={animateBy === 'words' ? 'palavras' : 'letras'}
      {...(testId ? { 'data-testid': testId } : {})}
      style={{
        ['--bt-desfoque' as string]: `${blur}px`,
        ['--bt-deslocamento' as string]: `${sinal * distance}px`,
        ['--bt-duracao' as string]: `${stepDuration}s`
      }}
    >
      {itens.map((item, i) => (
        <Fragment key={`${i}-${item}`}>
          <span className="blur-text__item" style={{ animationDelay: `${i * delay}ms` }}>
            {item === ' ' ? '\u00A0' : item}
          </span>
          {animateBy === 'words' && i < itens.length - 1 ? ' ' : null}
        </Fragment>
      ))}
    </p>
  )
}
