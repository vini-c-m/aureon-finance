import { useEffect } from 'react'
import { instalarBrilhoCards } from './motorBrilho'

/**
 * Brilho nos cards do Aureon (holofote, borda que acende e onda de clique): UM motor, montado uma vez no layout compartilhado (App.tsx).
 * Nada se move: o efeito só pinta (variáveis CSS escritas por `motorBrilho.ts`, pintura em `brilho-cards.css`). Código original deste projeto.
 * A cor da luz vem do token --cor-marca (nunca uma cor fixa); as dimensões e a grade dos cards do Aureon não são tocadas.
 */
export const SELETOR_CARDS = '.card, .modulo, .home3__bl, .estado-vazio, .ocr-linha, .documento-organizado-card'

function rgbDoToken(nome: string): string | null {
  const v = getComputedStyle(document.documentElement).getPropertyValue(nome).trim()
  const m = /^#([0-9a-f]{6})$/i.exec(v)
  if (!m) return null
  const n = parseInt(m[1]!, 16)
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`
}

export function BrilhoCards() {
  useEffect(() => {
    const glowRgb = rgbDoToken('--cor-marca')
    if (!glowRgb) return undefined // sem token legível: não aplica nada (cards seguem como estão)
    return instalarBrilhoCards({ seletor: SELETOR_CARDS, glowRgb, enableBorderGlow: true, enableSpotlight: true, spotlightRadius: 300, clickEffect: true })
  }, [])
  return null
}
