import { useEffect, useRef } from 'react'

/**
 * Fundo de "ripas": uma grade de colunas finas, cada uma partida em células, cujo brilho sobe e desce em ondas lentas (a "maré"),
 * com um reflexo que atravessa a tela na diagonal de tempos em tempos e uma luz que acompanha o cursor. Canvas 2D; as células são
 * agrupadas por nível de brilho, então cada quadro custa uma dúzia de preenchimentos. Roda a ~20 quadros por segundo e para com a aba
 * oculta, fora de uso ou com "reduzir movimento" (nesse caso desenha um único quadro). Código original deste projeto.
 */
export interface RipasAnimadasProps {
  /** Cor das células acesas. */
  color: string
  /** Cor do reflexo diagonal e do realce do cursor. */
  glintColor: string
  /** Cor de fundo da camada (as células apagadas se misturam a ela). */
  backgroundColor: string
  /** Velocidade das ondas (1 = rápido; os chamadores usam ~0,2). */
  speed?: number
  /** Intensidade do reflexo diagonal, de 0 a 1. */
  glint?: number
  /** Intensidade da luz do cursor, de 0 a 1. */
  cursorStrength?: number
  /** Entra com um esmaecimento de ~1,2 s. */
  intro?: boolean
}

const COLUNA = 8 // largura de uma coluna + espaço, em pixels CSS
const CELULA = 9 // altura de uma célula + espaço
const NIVEIS = 14
const QUADRO_MS = 1000 / 20

function rgb(cor: string, ctx: CanvasRenderingContext2D): [number, number, number] {
  ctx.fillStyle = '#000'
  ctx.fillStyle = cor
  const v = String(ctx.fillStyle)
  if (v.startsWith('#') && v.length === 7) {
    const n = parseInt(v.slice(1), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 153, 102]
}

export default function RipasAnimadas({ color, glintColor, backgroundColor, speed = 0.2, glint = 0.2, cursorStrength = 0.6, intro = true }: RipasAnimadasProps) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d') ?? null
    if (!el || !ctx) return undefined // sem canvas 2D (ex.: jsdom): a camada fica vazia e o fundo original permanece

    const base = rgb(backgroundColor, ctx)
    const acesa = rgb(color, ctx)
    const brilho = rgb(glintColor, ctx)
    // paleta: do fundo (nível 0) à cor acesa (meio) e ao reflexo (topo)
    const mistura = (a: number[], b: number[], t: number) => a.map((v, i) => Math.round(v + (b[i]! - v) * t)) as [number, number, number]
    const estilos = Array.from({ length: NIVEIS }, (_, n) => {
      const t = n / (NIVEIS - 1)
      const [r, g, b] = t < 0.6 ? mistura(base, acesa, t / 0.6) : mistura(acesa, brilho, (t - 0.6) / 0.4)
      return `rgb(${r}, ${g}, ${b})`
    })

    const reduzido = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    let largura = 0
    let altura = 0
    let colunas = 0
    let linhas = 0
    let cx = -9999
    let cy = -9999
    let inicio = performance.now()
    let ultimo = 0
    let quadro = 0
    let vivo = true

    const medir = () => {
      const r = el.getBoundingClientRect()
      largura = Math.max(1, Math.round(r.width))
      altura = Math.max(1, Math.round(r.height))
      el.width = largura
      el.height = altura
      colunas = Math.ceil(largura / COLUNA)
      linhas = Math.ceil(altura / CELULA)
    }

    const desenhar = (agora: number, parado: boolean) => {
      const t = parado ? 0 : ((agora - inicio) / 1000) * speed
      const entrada = intro && !parado ? Math.min(1, (agora - inicio) / 1200) : 1
      ctx.clearRect(0, 0, largura, altura)
      const grupos: Path2D[] = estilos.map(() => new Path2D())
      const varredura = ((t * 140) % (largura + altura + 500)) - 250
      for (let c = 0; c < colunas; c++) {
        const x = c * COLUNA
        for (let l = 0; l < linhas; l++) {
          const y = l * CELULA
          const onda = 0.5 + 0.5 * Math.sin(x * 0.011 + y * 0.004 - t * 1.2)
          const modulo = 0.6 + 0.4 * Math.sin(y * 0.009 + t * 0.7 + c * 0.05)
          let v = 0.1 + 0.5 * onda * modulo
          if (glint > 0) {
            const d = x * 0.7 + y * 0.3 - varredura
            v += glint * Math.exp(-(d * d) / (2 * 60 * 60))
          }
          if (cursorStrength > 0) {
            const dx = x - cx
            const dy = y - cy
            v += cursorStrength * 0.5 * Math.exp(-(dx * dx + dy * dy) / (2 * 140 * 140))
          }
          const n = Math.max(0, Math.min(NIVEIS - 1, Math.floor(v * entrada * (NIVEIS - 1))))
          if (n > 0) grupos[n]!.rect(x, y, COLUNA - 3, CELULA - 3)
        }
      }
      for (let n = 1; n < NIVEIS; n++) {
        ctx.fillStyle = estilos[n]!
        ctx.fill(grupos[n]!)
      }
    }

    const passo = (agora: number) => {
      if (!vivo) return
      quadro = requestAnimationFrame(passo)
      if (document.hidden || agora - ultimo < QUADRO_MS) return
      ultimo = agora
      desenhar(agora, false)
    }

    const mover = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      cx = e.clientX - r.left
      cy = e.clientY - r.top
    }

    medir()
    inicio = performance.now()
    if (reduzido) {
      desenhar(inicio, true)
    } else {
      quadro = requestAnimationFrame(passo)
      window.addEventListener('pointermove', mover, { passive: true })
    }
    const observador = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { medir(); desenhar(performance.now(), reduzido) }) : null
    observador?.observe(el)

    return () => {
      vivo = false
      cancelAnimationFrame(quadro)
      window.removeEventListener('pointermove', mover)
      observador?.disconnect()
    }
  }, [color, glintColor, backgroundColor, speed, glint, cursorStrength, intro])

  return <canvas ref={canvas} className="fundo-ripas__canvas" aria-hidden="true" />
}
