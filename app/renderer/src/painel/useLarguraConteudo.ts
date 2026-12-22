import { useLayoutEffect, useState } from 'react'

/**
 * Largura EFETIVA da área de conteúdo (não o estado maximizado da janela): o miolo de `.app-content__corpo`, sem o padding lateral (gutter). Define quando a tela
 * ganha a área complementar à direita (layout largo). Os mínimos vêm da auditoria de impacto: a coluna principal nunca fica abaixo de 1114 px (largura já testada
 * no app, janela de 1440 px) e a complementar nunca abaixo de 380 px.
 */
export const MIN_PRINCIPAL = 1114
export const MIN_LATERAL = 380
export const GAP_LAYOUT = 24
export const BREAKPOINT_LARGO = MIN_PRINCIPAL + GAP_LAYOUT + MIN_LATERAL + 2 // 1520

export const larguraEhLarga = (largura: number | null): boolean => largura !== null && largura >= BREAKPOINT_LARGO

/** Largura que a área complementar recebe no layout largo (a principal fica no teto de 1180 px quando há espaço). */
export const TETO_PRINCIPAL = 1180
export const larguraLateral = (largura: number | null): number | null => (largura === null || !larguraEhLarga(largura) ? null : largura - Math.min(TETO_PRINCIPAL, largura - GAP_LAYOUT - MIN_LATERAL) - GAP_LAYOUT)

function medir(el: Element): number {
  const cs = getComputedStyle(el)
  return el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)
}

/**
 * Mede o corpo do app e acompanha o redimensionamento. Antes da primeira medida (e sempre que não há corpo, como nos testes de componente isolados) o resultado é
 * `largo: false`, ou seja, exatamente o layout de hoje. A medida inicial é síncrona (antes da pintura), então não há piscada de um layout para o outro.
 */
export function useLarguraConteudo(): { largura: number | null; largo: boolean } {
  const [largura, setLargura] = useState<number | null>(null)
  useLayoutEffect(() => {
    const corpo = document.querySelector('.app-content__corpo')
    if (!corpo) return undefined
    const atualizar = () => setLargura(Math.round(medir(corpo)))
    atualizar()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(atualizar)
    ro.observe(corpo)
    return () => ro.disconnect()
  }, [])
  return { largura, largo: larguraEhLarga(largura) }
}
