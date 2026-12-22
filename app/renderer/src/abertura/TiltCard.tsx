import { useCallback, useEffect, useRef } from 'react'
import type { HTMLAttributes, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import './tilt-card.css'

/**
 * TiltCard — inclinação 3D que acompanha o ponteiro: port do componente "Tilt Card" do 21st.dev (tom_ui, MIT) para React + CSS puro (sem Tailwind/shadcn/imagens),
 * conferido contra o original em execução. Mesma matemática: com `px,py` em [0,1] no card, `rotateX = (py-0.5)·2·tiltLimit·dir` e
 * `rotateY = -(px-0.5)·2·tiltLimit·dir` (`dir` = 1 em gravitate, -1 em evade); perspectiva 1200; escala ao passar o ponteiro; spotlight radial branco
 * (0,15 → transparente em 40% de um círculo de 200% do card, metade disso no tema escuro) que segue o cursor e some em 0,3 s.
 *
 *  - `gravitate` (padrão, como o original): a borda mais próxima do cursor se ERGUE em direção a ele — o card "cai" para o lado do ponteiro. `evade` inverte
 *    (a borda foge: é o efeito de "afundar"). Troca por uma única propriedade.
 *  - A inclinação cresce com a proximidade das bordas (0 no centro, `tiltLimit` graus na borda) e é suavizada por um filtro exponencial em
 *    requestAnimationFrame (≈ a transição de 0,2 s do original, independente da taxa de quadros); o estilo é escrito direto no elemento: nenhum re-render por movimento.
 *    Diferença deliberada: o ponteiro é medido no contêiner SEM transformação (o original mede o card já inclinado, o que faz a borda "tremer").
 *  - `disabled` (ex.: enquanto o PIN é digitado) e `prefers-reduced-motion` desligam inclinação e spotlight; o card volta ao repouso suavemente.
 * O contêiner é só apresentação: foco, teclado e semântica ficam com quem usa (`role`, `tabIndex`, `onClick` passam adiante).
 */
export type EfeitoTilt = 'gravitate' | 'evade'

export interface TiltCardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children: ReactNode
  effect?: EfeitoTilt
  perspective?: number
  /** Inclinação máxima (graus) nas bordas. */
  tiltLimit?: number
  /** Escala aplicada enquanto o ponteiro está sobre o card. */
  scale?: number
  spotlight?: boolean
  disabled?: boolean
  /** Raio do card (px), para o spotlight respeitar o contorno. */
  borderRadius?: number
}

/** Posição do ponteiro normalizada em [-1, 1] a partir do centro do retângulo (esquerda/topo = -1). */
export function normalizarPonteiro(clientX: number, clientY: number, r: { left: number; top: number; width: number; height: number }): { nx: number; ny: number } {
  if (r.width <= 0 || r.height <= 0) return { nx: 0, ny: 0 }
  const limitar = (v: number) => Math.max(-1, Math.min(1, v))
  return { nx: limitar(((clientX - r.left) / r.width) * 2 - 1), ny: limitar(((clientY - r.top) / r.height) * 2 - 1) }
}

/**
 * Ângulos (graus) para o ponteiro em (nx, ny) ∈ [-1,1] (igual ao original com nx = 2·px-1). `gravitate`: ponteiro no topo (ny<0) → rotateX NEGATIVO (o topo vem
 * para a frente, em direção ao cursor); à direita (nx>0) → rotateY NEGATIVO (a direita vem para a frente). `evade` inverte os dois.
 */
export function calcularInclinacao(nx: number, ny: number, effect: EfeitoTilt, tiltLimit: number): { rx: number; ry: number } {
  const dir = effect === 'evade' ? -1 : 1
  return { rx: ny * tiltLimit * dir, ry: -nx * tiltLimit * dir }
}

const reduzido = () => typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
const CONSTANTE_TEMPO_MS = 90 // suavização: ~90 ms para cobrir 63% da distância

export function TiltCard({
  children, effect = 'gravitate', perspective = 1200, tiltLimit = 8, scale = 1.015, spotlight = true, disabled = false, borderRadius = 0, className, style, onPointerMove, onPointerLeave, onPointerCancel, ...resto
}: TiltCardProps) {
  const contenedor = useRef<HTMLDivElement>(null)
  const corpo = useRef<HTMLDivElement>(null)
  const alvo = useRef({ rx: 0, ry: 0, s: 1, luz: 0, sx: 50, sy: 50, raio: 250 })
  const atual = useRef({ rx: 0, ry: 0, s: 1, luz: 0 })
  const quadro = useRef<number | null>(null)
  const ultimo = useRef(0)
  const desligado = disabled || reduzido()
  const desligadoRef = useRef(desligado)
  desligadoRef.current = desligado

  const pintar = useCallback(() => {
    const el = corpo.current
    if (!el) return
    const a = atual.current
    const repouso = Math.abs(a.rx) < 0.005 && Math.abs(a.ry) < 0.005 && Math.abs(a.s - 1) < 0.0005 && a.luz < 0.005
    if (repouso) {
      el.style.transform = ''
      el.style.willChange = ''
      el.style.setProperty('--tilt-luz', '0')
      return
    }
    el.style.willChange = 'transform'
    el.style.transform = `rotateX(${a.rx.toFixed(3)}deg) rotateY(${a.ry.toFixed(3)}deg) scale(${a.s.toFixed(4)})`
    el.style.setProperty('--tilt-luz', a.luz.toFixed(3))
    el.style.setProperty('--tilt-x', `${alvo.current.sx.toFixed(1)}%`)
    el.style.setProperty('--tilt-y', `${alvo.current.sy.toFixed(1)}%`)
    el.style.setProperty('--tilt-raio', `${alvo.current.raio.toFixed(0)}px`)
  }, [])

  const passo = useCallback((agora: number) => {
    const dt = Math.min(64, ultimo.current === 0 ? 16 : agora - ultimo.current)
    ultimo.current = agora
    const k = 1 - Math.exp(-dt / CONSTANTE_TEMPO_MS)
    const a = atual.current
    const t = alvo.current
    a.rx += (t.rx - a.rx) * k
    a.ry += (t.ry - a.ry) * k
    a.s += (t.s - a.s) * k
    a.luz += (t.luz - a.luz) * k
    pintar()
    const assentado = Math.abs(t.rx - a.rx) < 0.005 && Math.abs(t.ry - a.ry) < 0.005 && Math.abs(t.s - a.s) < 0.0005 && Math.abs(t.luz - a.luz) < 0.005
    if (assentado) {
      a.rx = t.rx; a.ry = t.ry; a.s = t.s; a.luz = t.luz
      pintar()
      quadro.current = null
      ultimo.current = 0
      return
    }
    quadro.current = requestAnimationFrame(passo)
  }, [pintar])

  const acordar = useCallback(() => {
    if (quadro.current === null) quadro.current = requestAnimationFrame(passo)
  }, [passo])

  const repousar = useCallback(() => {
    alvo.current = { ...alvo.current, rx: 0, ry: 0, s: 1, luz: 0 }
    acordar()
  }, [acordar])

  // desligado (digitando o PIN, movimento reduzido): volta suavemente ao repouso
  useEffect(() => { if (desligado) repousar() }, [desligado, repousar])
  useEffect(() => () => { if (quadro.current !== null) cancelAnimationFrame(quadro.current) }, [])

  const mover = (e: ReactPointerEvent<HTMLDivElement>) => {
    onPointerMove?.(e)
    if (desligadoRef.current || e.pointerType === 'touch') return
    const el = contenedor.current
    if (!el) return
    const retangulo = el.getBoundingClientRect()
    const { nx, ny } = normalizarPonteiro(e.clientX, e.clientY, retangulo)
    const { rx, ry } = calcularInclinacao(nx, ny, effect, tiltLimit)
    // raio do spotlight = 40% do canto mais distante de um círculo de 200% do card (o do original)
    alvo.current = { rx, ry, s: scale, luz: spotlight ? 1 : 0, sx: (nx + 1) * 50, sy: (ny + 1) * 50, raio: 0.4 * Math.hypot(retangulo.width, retangulo.height) }
    acordar()
  }
  const sair = (e: ReactPointerEvent<HTMLDivElement>) => {
    onPointerLeave?.(e)
    repousar()
  }
  const cancelar = (e: ReactPointerEvent<HTMLDivElement>) => {
    onPointerCancel?.(e)
    repousar()
  }

  return (
    <div
      ref={contenedor}
      className={`tilt-card${className ? ` ${className}` : ''}`}
      style={{ perspective: `${perspective}px`, ...style }}
      data-efeito={effect}
      data-ativo={desligado ? 'nao' : 'sim'}
      onPointerMove={mover}
      onPointerLeave={sair}
      onPointerCancel={cancelar}
      {...resto}
    >
      <div ref={corpo} className="tilt-card__corpo" style={{ borderRadius }}>
        {children}
        {spotlight && <span className="tilt-card__luz" aria-hidden="true" style={{ borderRadius }} />}
      </div>
    </div>
  )
}
