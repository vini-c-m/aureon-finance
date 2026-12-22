import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import './marquee.css'

/*
 * Marquee — Magic UI (https://magicui.design/docs/components/marquee), registro oficial `https://magicui.design/r/marquee.json` obtido em 2026-11-18.
 * MIT License, Copyright (c) Magic UI.
 *
 * Porte FIEL da API e do mecanismo: as mesmas props (`className`, `reverse`, `pauseOnHover`, `vertical`, `repeat` = 4, `children`), as mesmas variáveis
 * (`--duration` = 40s, `--gap` = 1rem), a mesma estrutura (contêiner flex com `gap`, `repeat` trilhos que não encolhem) e os mesmos keyframes
 * (`marquee`/`marquee-vertical`: de 0 a `calc(-100% - var(--gap))`, linear e infinito). O Aureon não usa Tailwind: as classes utilitárias do original
 * viraram regras equivalentes em `marquee.css` (mesmos valores). Adaptações `Aureon:` (todas aditivas):
 *  1. `children` também pode ser uma função da cópia (0 = original, 1.. = repetições), para a cópia repetida não duplicar identificadores nem ser
 *     alcançável pelo teclado; as repetições recebem `aria-hidden` e `inert` (o leitor de tela e o Tab veem o conteúdo uma vez só);
 *  2. a pausa também vale com o foco dentro (`:focus-within`) e por prop `pausado` (preferência da pessoa, aba escondida);
 *  3. `prefers-reduced-motion`: nada se move (tratado em CSS).
 */
export interface MarqueeProps extends Omit<ComponentPropsWithoutRef<'div'>, 'children'> {
  className?: string
  reverse?: boolean
  pauseOnHover?: boolean
  children: ReactNode | ((copia: number) => ReactNode)
  vertical?: boolean
  repeat?: number
  /** Aureon: pausa explícita (preferência guardada, aba escondida). */
  pausado?: boolean
}

export function Marquee({ className, reverse = false, pauseOnHover = false, children, vertical = false, repeat = 4, pausado = false, ...props }: MarqueeProps) {
  const classes = ['marquee', vertical ? 'marquee--vertical' : 'marquee--horizontal', pauseOnHover ? 'marquee--pausa-hover' : '', reverse ? 'marquee--reverso' : '', pausado ? 'marquee--pausado' : '', className ?? '']
  return (
    <div {...props} className={classes.filter(Boolean).join(' ')}>
      {Array(repeat)
        .fill(0)
        .map((_, i) => (
          <div key={i} className="marquee__trilho" {...(i > 0 ? { 'aria-hidden': true, inert: true } : {})} data-copia={i}>
            {typeof children === 'function' ? children(i) : children}
          </div>
        ))}
    </div>
  )
}
