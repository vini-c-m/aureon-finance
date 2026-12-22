import { useLayoutEffect, useRef, type RefObject } from 'react'
import { GAP } from './faixas'

interface Posicao {
  id: string
  coluna: number
  topo: number
}
interface Deslocamento {
  animacao: Animation
  x: number
  y: number
}

export function useFlip(grade: RefObject<HTMLDivElement | null>, assinatura: string, posicoes: Posicao[], larguraColuna: number) {
  const anterior = useRef<{ assinatura: string; posicoes: Posicao[]; larguraColuna: number }>({ assinatura, posicoes: [], larguraColuna })
  const animacoes = useRef(new Map<HTMLElement, Deslocamento>())

  useLayoutEffect(() => {
    const origem = anterior.current
    anterior.current = { assinatura, posicoes, larguraColuna }
    const raiz = grade.current
    if (!raiz || origem.assinatura === assinatura) return
    const reduzir = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const antes = new Map(origem.posicoes.map((p) => [p.id, p]))
    const depois = new Map(posicoes.map((p) => [p.id, p]))
    for (const no of raiz.children) {
      if (!(no instanceof HTMLElement) || !no.dataset.cartao) continue
      const a = antes.get(no.dataset.cartao)
      const b = depois.get(no.dataset.cartao)
      const emCurso = animacoes.current.get(no)
      const restante = emCurso ? 1 - (emCurso.animacao.effect?.getComputedTiming().progress ?? 0) : 0
      emCurso?.animacao.cancel()
      if (!a || !b || reduzir || !no.animate || no.hidden) continue
      const x = a.coluna * (origem.larguraColuna + GAP) - b.coluna * (larguraColuna + GAP) + (emCurso?.x ?? 0) * restante
      const y = a.topo - b.topo + (emCurso?.y ?? 0) * restante
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue
      const animacao = no.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }],
        { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' })
      animacoes.current.set(no, { animacao, x, y })
      const limpar = () => {
        if (animacoes.current.get(no)?.animacao === animacao) animacoes.current.delete(no)
      }
      animacao.onfinish = limpar
      animacao.oncancel = limpar
    }
  })

  useLayoutEffect(() => {
    const ativas = animacoes.current
    return () => {
      for (const { animacao } of ativas.values()) animacao.cancel()
      ativas.clear()
    }
  }, [])
}
