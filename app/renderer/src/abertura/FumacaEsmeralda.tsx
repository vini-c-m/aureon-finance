import { useEffect, useRef } from 'react'

/**
 * Fundo de fumaça da abertura: manchas de cor macias que derivam em curvas lentas e se somam (mistura aditiva), com uma mancha extra
 * que segue o cursor. Canvas 2D desenhado em baixa resolução e ampliado pelo navegador (a ampliação é o que deixa tudo difuso),
 * então custa pouco: ~30 quadros por segundo, parado quando `paused`, quando a aba some ou com "reduzir movimento".
 * Código original deste projeto; não usa WebGL nem simulação de fluido.
 */
export interface FumacaEsmeraldaProps {
  className?: string
  /** Cores das manchas (hex ou CSS), da mais escura à mais clara. */
  colors?: string[]
  /** Pausa o desenho (o último quadro permanece). */
  paused?: boolean
  /** Avisa quando o primeiro quadro foi desenhado (`true`) ou o desenho foi encerrado (`false`). */
  onReadyChange?: (pronto: boolean) => void
}

const ESCALA = 0.28 // fração do tamanho em pixels CSS (resolução interna do canvas)
const QUADRO_MS = 1000 / 30
const MANCHAS = 8

interface Mancha {
  fx: number
  fy: number
  px: number
  py: number
  ax: number
  ay: number
  raio: number
  cor: number
}

const aleatorio = (() => {
  // semente fixa: a composição é a mesma a cada abertura (sem "sorte" de cada execução)
  let s = 0x2f6e2b1
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
})()

function criarManchas(total: number, cores: number): Mancha[] {
  return Array.from({ length: total }, (_, i) => ({
    fx: 0.05 + aleatorio() * 0.09, // rad/s: um ciclo leva de ~45 s a ~2 min
    fy: 0.04 + aleatorio() * 0.08,
    px: aleatorio() * Math.PI * 2,
    py: aleatorio() * Math.PI * 2,
    ax: 0.18 + aleatorio() * 0.26,
    ay: 0.14 + aleatorio() * 0.24,
    raio: 0.3 + aleatorio() * 0.22,
    cor: i % cores
  }))
}

function comAlfa(cor: string, alfa: number, ctx: CanvasRenderingContext2D): string {
  // converte qualquer cor CSS em rgba usando o próprio canvas como interpretador
  ctx.fillStyle = '#000'
  ctx.fillStyle = cor
  const lido = String(ctx.fillStyle)
  if (lido.startsWith('#') && lido.length === 7) {
    const n = parseInt(lido.slice(1), 16)
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alfa})`
  }
  return lido.replace(/^rgba?\(([^)]*)\)$/, (_m, partes: string) => `rgba(${partes.split(',').slice(0, 3).join(',')}, ${alfa})`)
}

export default function FumacaEsmeralda({ className, colors = ['#064E3B', '#087F5B', '#10B981', '#34D399'], paused = false, onReadyChange }: FumacaEsmeraldaProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const pausado = useRef(paused)
  pausado.current = paused
  const aviso = useRef(onReadyChange)
  aviso.current = onReadyChange
  const chave = colors.join('|')

  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d') ?? null
    if (!el || !ctx) return undefined // sem canvas 2D (ex.: jsdom): o gradiente CSS da tela continua sendo o fundo

    const paleta = chave.split('|')
    const manchas = criarManchas(MANCHAS, paleta.length)
    const reduzido = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    let largura = 0
    let altura = 0
    let alvoX = 0.5
    let alvoY = 0.5
    let cursorX = 0.5
    let cursorY = 0.5
    let atividade = 0 // 0..1: cresce quando o cursor se mexe e decai sozinho
    let inicio = 0
    let ultimo = 0
    let quadro = 0
    let primeiro = true
    let vivo = true

    const medir = () => {
      const r = el.getBoundingClientRect()
      largura = Math.max(2, Math.round(r.width * ESCALA))
      altura = Math.max(2, Math.round(r.height * ESCALA))
      el.width = largura
      el.height = altura
    }

    const desenhar = (agora: number) => {
      const t = (agora - inicio) / 1000
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = '#020a06'
      ctx.fillRect(0, 0, largura, altura)
      ctx.globalCompositeOperation = 'lighter'
      const base = Math.min(largura, altura)
      for (const m of manchas) {
        const x = (0.5 + m.ax * Math.sin(t * m.fx * 2 + m.px)) * largura
        const y = (0.5 + m.ay * Math.sin(t * m.fy * 2 + m.py)) * altura
        const r = m.raio * base * 1.5
        const g = ctx.createRadialGradient(x, y, 0, x, y, r)
        const cor = paleta[m.cor] ?? '#10B981'
        g.addColorStop(0, comAlfa(cor, 0.15, ctx))
        g.addColorStop(0.55, comAlfa(cor, 0.045, ctx))
        g.addColorStop(1, comAlfa(cor, 0, ctx))
        ctx.fillStyle = g
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      }
      // mancha do cursor: a cor mais clara, mais forte quanto mais o ponteiro se mexe
      const cx = cursorX * largura
      const cy = cursorY * altura
      const rc = 0.3 * base * 1.2
      const forte = 0.05 + atividade * 0.12
      const gc = ctx.createRadialGradient(cx, cy, 0, cx, cy, rc)
      const clara = paleta[paleta.length - 1] ?? '#34D399'
      gc.addColorStop(0, comAlfa(clara, forte, ctx))
      gc.addColorStop(1, comAlfa(clara, 0, ctx))
      ctx.fillStyle = gc
      ctx.fillRect(cx - rc, cy - rc, rc * 2, rc * 2)
      if (primeiro) {
        primeiro = false
        aviso.current?.(true)
      }
    }

    const passo = (agora: number) => {
      if (!vivo) return
      quadro = requestAnimationFrame(passo)
      if (pausado.current || document.hidden) return
      if (agora - ultimo < QUADRO_MS) return
      ultimo = agora
      cursorX += (alvoX - cursorX) * 0.06
      cursorY += (alvoY - cursorY) * 0.06
      atividade *= 0.97
      desenhar(agora)
    }

    const mover = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) return
      const nx = (e.clientX - r.left) / r.width
      const ny = (e.clientY - r.top) / r.height
      atividade = Math.min(1, atividade + Math.hypot(nx - alvoX, ny - alvoY) * 6)
      alvoX = nx
      alvoY = ny
    }

    medir()
    inicio = performance.now()
    desenhar(inicio)
    if (!reduzido) {
      quadro = requestAnimationFrame(passo)
      window.addEventListener('pointermove', mover, { passive: true })
    }
    const observador = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { medir(); desenhar(performance.now()) }) : null
    observador?.observe(el)

    return () => {
      vivo = false
      cancelAnimationFrame(quadro)
      window.removeEventListener('pointermove', mover)
      observador?.disconnect()
      aviso.current?.(false)
    }
  }, [chave])

  return <div className={className}><canvas ref={canvas} aria-hidden="true" /></div>
}
