import { useCallback, useEffect, useState } from 'react'

/**
 * Movimento dos Insights: a faixa anda por passos, mas só quando a pessoa não pediu menos movimento
 * (`prefers-reduced-motion`) e não pausou. A pausa é preferência de EXIBIÇÃO guardada no aparelho (um booleano; nenhum dado
 * financeiro) — se o armazenamento recusar, vale só na sessão.
 */
const CHAVE_PAUSA = 'aureon:insights:pausa'
const EVENTO_PAUSA = 'aureon:insights:pausa:mudou'
let pausaEmMemoria: boolean | null = null

function lerPausa(): boolean {
  if (pausaEmMemoria !== null) return pausaEmMemoria
  try {
    return localStorage.getItem(CHAVE_PAUSA) === 'true'
  } catch {
    return false
  }
}

function escreverPausa(v: boolean) {
  try {
    localStorage.setItem(CHAVE_PAUSA, v ? 'true' : 'false')
    pausaEmMemoria = null
  } catch {
    pausaEmMemoria = v
  }
}

function consultaReduzido(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
}

export function useMovimento() {
  const [reduzido, setReduzido] = useState(() => consultaReduzido()?.matches ?? false)
  const [pausado, setPausado] = useState(lerPausa)

  useEffect(() => {
    const mq = consultaReduzido()
    if (!mq) return undefined
    const aoMudar = () => setReduzido(mq.matches)
    mq.addEventListener?.('change', aoMudar)
    return () => mq.removeEventListener?.('change', aoMudar)
  }, [])

  // Todas as faixas montadas (Home, Despesas, Patrimônio) compartilham a mesma preferência.
  useEffect(() => {
    const aoMudar = () => setPausado(lerPausa())
    window.addEventListener(EVENTO_PAUSA, aoMudar)
    return () => window.removeEventListener(EVENTO_PAUSA, aoMudar)
  }, [])

  const alternarPausa = useCallback(() => {
    const novo = !lerPausa()
    escreverPausa(novo)
    window.dispatchEvent(new Event(EVENTO_PAUSA))
  }, [])

  return { reduzido, pausado, alternarPausa }
}
