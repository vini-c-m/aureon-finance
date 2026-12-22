import { useEffect, useRef, useState } from 'react'

/**
 * Revelação de conteúdo em três fases, sem biblioteca de animação:
 *   'oculto'    → o elemento nasce com `visibility: hidden` (nada de foco nem leitura antes da hora);
 *   'revelando' → depois do atraso, uma animação CSS (@keyframes em `revelar.css`) o traz à vista;
 *   'pronto'    → a animação acabou; o elemento fica sem nenhum resíduo de estilo.
 * Com "reduzir movimento" a revelação é imediata (nenhuma animação roda).
 * Código original deste projeto.
 */
export type FaseRevelacao = 'oculto' | 'revelando' | 'pronto'

const reduzirMovimento = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

export interface OpcoesRevelacao {
  /** Atraso antes de começar, em segundos. */
  atraso: number
  /** Duração da animação, em segundos. */
  duracao: number
  aoIniciar?: (() => void) | undefined
  aoConcluir?: (() => void) | undefined
}

export function useRevelacao({ atraso, duracao, aoIniciar, aoConcluir }: OpcoesRevelacao): FaseRevelacao {
  const sem = useRef(reduzirMovimento()).current
  const [fase, setFase] = useState<FaseRevelacao>(sem ? 'pronto' : 'oculto')
  // os callbacks mudam a cada renderização do pai; o efeito de tempo não deve reiniciar por isso
  const iniciar = useRef(aoIniciar)
  const concluir = useRef(aoConcluir)
  iniciar.current = aoIniciar
  concluir.current = aoConcluir

  useEffect(() => {
    if (sem) {
      iniciar.current?.()
      concluir.current?.()
      return undefined
    }
    const comecar = window.setTimeout(() => {
      setFase('revelando')
      iniciar.current?.()
    }, Math.max(0, atraso) * 1000)
    const terminar = window.setTimeout(() => {
      setFase('pronto')
      concluir.current?.()
    }, (Math.max(0, atraso) + Math.max(0, duracao)) * 1000 + 30)
    return () => {
      window.clearTimeout(comecar)
      window.clearTimeout(terminar)
    }
  }, [sem, atraso, duracao])

  return fase
}
