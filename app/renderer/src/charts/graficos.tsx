import { useLayoutEffect, useRef, useState, useEffect, type ReactNode, type RefObject } from 'react'

/** Largura observada de um contêiner (gráficos em SVG próprio). Sem `ResizeObserver` (jsdom) usa `padrao`. */
export function useLargura(ref: RefObject<HTMLElement | null>, padrao = 560): number {
  const [largura, setLargura] = useState(padrao)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const medir = () => {
      const w = el.clientWidth
      if (w > 0) setLargura(Math.round(w))
    }
    medir()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(medir)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return largura
}

export interface Ponto {
  x: number
  y: number
}

interface Entrada {
  x: number
  y: number
  w: number
  h: number
  largura: number
  altura: number
  /** Pontos que o tooltip não deve cobrir (série, topos de barras). `leve` = rótulos de eixo, aceitos só se nada melhor couber. */
  evitar: Array<Ponto & { leve?: boolean }>
}

/**
 * Posição contextual do tooltip: tenta abaixo, acima, direita e esquerda do ponto observado e escolhe a primeira
 * que não cobre o próprio ponto nem a série. 1º passe evita também os rótulos do eixo; 2º aceita cobri-los.
 */
export function posicionarTooltip({ x, y, w, h, largura, altura, evitar }: Entrada): { left: number; top: number } {
  const g = 14
  const pad = 6
  const candidatos = [
    { left: x - w / 2, top: y + g },
    { left: x - w / 2, top: y - h - g },
    { left: x + g, top: y - h / 2 },
    { left: x - w - g, top: y - h / 2 }
  ]
  const livre = (c: { left: number; top: number }, duro: boolean) =>
    c.left >= 4 &&
    c.left + w <= largura - 4 &&
    c.top >= -2 &&
    c.top + h <= altura + 24 &&
    !evitar.some((p) => (!duro || !p.leve) && p.x > c.left - pad && p.x < c.left + w + pad && p.y > c.top - pad && p.y < c.top + h + pad) &&
    !(x > c.left - pad && x < c.left + w + pad && y > c.top - pad && y < c.top + h + pad)
  const escolhido = candidatos.find((c) => livre(c, false)) ?? candidatos.find((c) => livre(c, true))
  if (escolhido) return escolhido
  const acima = candidatos[1]!
  return { left: Math.min(Math.max(4, acima.left), largura - w - 4), top: Math.max(-2, acima.top) }
}

/** Tooltip flutuante dentro de um contêiner `position: relative`. Mede a si mesmo e se posiciona; nunca recebe valor sem máscara. */
export function TooltipFlutuante({ ancora, evitar, largura, altura, children, className = 'gf-tip' }: { ancora: Ponto; evitar: Entrada['evitar']; largura: number; altura: number; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setPos(posicionarTooltip({ x: ancora.x, y: ancora.y, w: el.offsetWidth, h: el.offsetHeight, largura, altura, evitar }))
    // `evitar` muda de identidade a cada render; a âncora e o tamanho do gráfico são os gatilhos reais.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ancora.x, ancora.y, largura, altura, children])
  return (
    <div ref={ref} className={className} role="presentation" style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}>
      {children}
    </div>
  )
}

/** Teclado para elementos SVG/`div` que agem como botão. */
export function aoTeclar(acao: () => void) {
  return (e: { key: string; preventDefault: () => void }) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      acao()
    }
  }
}

/** Preferência do sistema por movimento reduzido: os gráficos não animam a entrada (nem usam laço de quadros 3D contínuo). */
export function movimentoReduzido(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
}
