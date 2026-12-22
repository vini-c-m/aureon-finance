import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as TecladoReact, MouseEvent as MouseReact, PointerEvent as PonteiroReact, ReactNode } from 'react'
import { afastamentos, centroNoArco, lugarNaRoleta, type Roleta } from './roleta'
import './Dock.css'

/**
 * Menu em roleta: os módulos ficam sobre um arco no lado esquerdo da janela; o ícone sob o cursor cresce (e empurra os vizinhos),
 * a roda do mouse ou o arraste giram a roleta de módulo em módulo, e o item de fora de cada ponta reaparece na outra (ciclo).
 * Código original deste projeto.
 *
 * Toda a animação roda em UM laço de quadros que escreve direto nos estilos dos itens: nada disso provoca renderização do React,
 * e o laço só fica agendado enquanto algo ainda se move. Com "reduzir movimento" não há laço: a roleta fica no lugar, sem ampliação.
 * Acessibilidade: `toolbar` vertical; cada item é um `<button>` nativo com nome acessível próprio (as legendas visuais são aria-hidden);
 * setas/Home/End percorrem os itens em ciclo; o foco por teclado mostra o rótulo como o mouse.
 */
export interface DockItemData {
  icon: ReactNode
  label: string
  /** Nome acessível, quando diferente do rótulo visual. */
  ariaLabel?: string
  testId?: string
  /** Mostra a barra indicadora ao lado do ícone. */
  active?: boolean
  /** Marca o item como a página atual (`aria-current`). */
  current?: boolean
  className?: string
  /** Selo sobre o canto do ícone (ex.: contagem de pendências). */
  badge?: ReactNode
  onClick: () => void
}

export interface DockProps {
  items: DockItemData[]
  ariaLabel: string
  /** Geometria do arco (ver `roleta.ts`). */
  wheel: Roleta
  /** Lado do ícone em repouso, em pixels. */
  baseItemSize: number
  /** Lado do ícone sob o cursor. */
  magnification: number
  /** Alcance da ampliação a partir do cursor, em pixels. */
  distance: number
  badgeColor?: string
  accentColor?: string
  style?: CSSProperties
}

const LEGENDA_ALTURA = 18 // espaço da legenda sob o ícone, para centralizar o conjunto no passo
const TAU_TAMANHO_MS = 70
const MINIMO_ESCALA_LEGENDAS = 0.6 // abaixo disso a janela é baixa demais: as legendas saem e só a dica (hover/foco) fica
const LIMIAR_ARRASTE = 6

const reduzirMovimentoAgora = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

export default function Dock({ items, ariaLabel, wheel, baseItemSize, magnification, distance, badgeColor, accentColor, style }: DockProps) {
  const total = items.length
  const raiz = useRef<HTMLDivElement>(null)
  const botoes = useRef<Array<HTMLButtonElement | null>>([])
  const [reduzido, setReduzido] = useState(reduzirMovimentoAgora)
  const [escala, setEscala] = useState(1)

  // estado do laço (fora do React de propósito)
  const estado = useRef({
    ponteiroY: null as number | null, // Y local (na escala 1) do cursor sobre a roleta
    posicao: 0,
    alvo: 0,
    tamanhos: [] as number[],
    quadro: 0,
    ultimo: 0,
    dt: 16,
    girando: false,
    ignorarClique: false,
    ultimaRoda: 0
  })
  const passo = wheel.altura / Math.max(1, total)

  // ---------- acompanha a preferência de movimento em tempo real ----------
  useEffect(() => {
    const midia = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!midia) return undefined
    const aoMudar = (e: MediaQueryListEvent) => setReduzido(e.matches)
    midia.addEventListener('change', aoMudar)
    return () => midia.removeEventListener('change', aoMudar)
  }, [])

  // ---------- a roleta se ajusta (escala) à altura que o trilho oferece ----------
  useEffect(() => {
    const hospedeiro = raiz.current?.parentElement
    if (!hospedeiro || typeof ResizeObserver !== 'function') return undefined
    const medir = () => {
      const h = hospedeiro.clientHeight
      setEscala(h > 0 ? Math.min(1, h / wheel.altura) : 1)
    }
    medir()
    const obs = new ResizeObserver(medir)
    obs.observe(hospedeiro)
    return () => obs.disconnect()
  }, [wheel.altura])

  // ---------- desenho: calcula e escreve a posição/tamanho de cada item ----------
  const aplicar = useCallback((): boolean => {
    const e = estado.current
    const alvosTamanho: number[] = []
    const lugares: number[] = []
    const presencas: number[] = []
    for (let i = 0; i < total; i++) {
      const { lugar, presenca } = lugarNaRoleta(i, e.posicao, total)
      lugares.push(lugar)
      presencas.push(presenca)
    }
    const extraMax = Math.max(0, magnification - baseItemSize)
    const sigma = distance / 2.2
    for (let i = 0; i < total; i++) {
      let extra = 0
      if (!reduzido && e.ponteiroY !== null) {
        const centro = (lugares[i]! + 0.5) * passo
        extra = extraMax * Math.exp(-((e.ponteiroY - centro) ** 2) / (2 * sigma * sigma))
      }
      alvosTamanho.push(baseItemSize + extra)
    }
    let movendo = false
    const tamanhos = e.tamanhos.length === total ? e.tamanhos : alvosTamanho.map(() => baseItemSize)
    for (let i = 0; i < total; i++) {
      const falta = alvosTamanho[i]! - tamanhos[i]!
      tamanhos[i] = reduzido ? alvosTamanho[i]! : tamanhos[i]! + falta * (1 - Math.exp(-e.dt / TAU_TAMANHO_MS))
      if (Math.abs(alvosTamanho[i]! - tamanhos[i]!) < 0.05) tamanhos[i] = alvosTamanho[i]!
      else movendo = true
    }
    e.tamanhos = tamanhos
    const extras = tamanhos.map((t) => t - baseItemSize)
    const empurrao = afastamentos(lugares, extras)
    for (let i = 0; i < total; i++) {
      const el = botoes.current[i]
      if (!el) continue
      const t = tamanhos[i]!
      const cx = centroNoArco(lugares[i]!, total, wheel.recuo, wheel.arco)
      const cy = (lugares[i]! + 0.5) * passo - LEGENDA_ALTURA / 2 + empurrao[i]!
      el.style.width = `${t.toFixed(2)}px`
      el.style.height = `${t.toFixed(2)}px`
      el.style.setProperty('--dock-lado', `${t.toFixed(2)}px`) // o selo cresce junto com o ícone
      el.style.transform = `translate3d(${(cx - t / 2).toFixed(2)}px, ${(cy - t / 2).toFixed(2)}px, 0)`
      el.style.opacity = presencas[i]! < 1 ? presencas[i]!.toFixed(3) : ''
      el.style.pointerEvents = presencas[i]! < 0.5 ? 'none' : ''
      el.style.zIndex = String(Math.round(t))
    }
    return movendo
  }, [total, passo, reduzido, magnification, baseItemSize, distance, wheel.recuo, wheel.arco])

  const agendar = useCallback(() => {
    const e = estado.current
    if (reduzido) {
      e.posicao = e.alvo
      aplicar()
      return
    }
    if (e.quadro !== 0) return
    const passoDoQuadro = (agora: number) => {
      e.dt = e.ultimo === 0 ? 16 : Math.min(64, Math.max(1, agora - e.ultimo))
      e.ultimo = agora
      const k = 1 - Math.exp(-e.dt / Math.max(1, wheel.suavizacao))
      e.posicao += (e.alvo - e.posicao) * k
      const girando = Math.abs(e.alvo - e.posicao) > 0.001
      if (!girando) e.posicao = e.alvo
      const crescendo = aplicar()
      if (girando || crescendo) e.quadro = requestAnimationFrame(passoDoQuadro)
      else { e.quadro = 0; e.ultimo = 0 }
    }
    e.quadro = requestAnimationFrame(passoDoQuadro)
  }, [reduzido, aplicar, wheel.suavizacao])

  // posição inicial e reação a mudanças de configuração
  useLayoutEffect(() => {
    aplicar()
  }, [aplicar, escala])
  useEffect(() => {
    const e = estado.current
    return () => { if (e.quadro !== 0) cancelAnimationFrame(e.quadro); e.quadro = 0 }
  }, [])

  // ---------- roda do mouse: um módulo por vez ----------
  useEffect(() => {
    const el = raiz.current
    if (!el) return undefined
    const aoRodar = (ev: WheelEvent) => {
      if (total < 2) return
      ev.preventDefault()
      const e = estado.current
      const agora = performance.now()
      if (agora - e.ultimaRoda < 90) return // um passo por gesto, não por cada evento da roda
      e.ultimaRoda = agora
      e.alvo += ev.deltaY > 0 ? 1 : -1
      agendar()
    }
    el.addEventListener('wheel', aoRodar, { passive: false })
    return () => el.removeEventListener('wheel', aoRodar)
  }, [total, agendar])

  // ---------- ponteiro: ampliação por proximidade e arraste para girar ----------
  const origemArraste = useRef<{ y: number; posicao: number } | null>(null)
  const yLocal = (ev: { clientY: number }): number => {
    const r = raiz.current!.getBoundingClientRect()
    return (ev.clientY - r.top) / escala
  }
  const aoMoverPonteiro = (ev: PonteiroReact<HTMLDivElement>) => {
    const e = estado.current
    e.ponteiroY = yLocal(ev)
    const origem = origemArraste.current
    if (origem && !reduzido) {
      const dy = ev.clientY - origem.y
      if (!e.girando && Math.abs(dy) > LIMIAR_ARRASTE) {
        e.girando = true
        raiz.current?.setAttribute('data-girando', '')
        raiz.current?.setPointerCapture?.(ev.pointerId)
      }
      if (e.girando) e.alvo = origem.posicao - dy / (passo * escala)
    }
    agendar()
  }
  const aoSairPonteiro = () => {
    estado.current.ponteiroY = null
    agendar()
  }
  const aoPressionar = (ev: PonteiroReact<HTMLDivElement>) => {
    if (ev.button !== 0) return
    origemArraste.current = { y: ev.clientY, posicao: estado.current.alvo }
  }
  const aoSoltar = (ev: PonteiroReact<HTMLDivElement>) => {
    const e = estado.current
    origemArraste.current = null
    if (!e.girando) return
    e.girando = false
    e.ignorarClique = true // o clique que fecha um arraste não aciona o módulo sob o cursor
    window.setTimeout(() => { e.ignorarClique = false }, 0)
    raiz.current?.removeAttribute('data-girando')
    raiz.current?.releasePointerCapture?.(ev.pointerId)
    e.alvo = Math.round(e.alvo)
    agendar()
  }

  // ---------- teclado: setas percorrem os itens em ciclo ----------
  const aoTeclar = (ev: TecladoReact<HTMLDivElement>) => {
    const lista = botoes.current.filter((b): b is HTMLButtonElement => b !== null)
    const atual = lista.indexOf(document.activeElement as HTMLButtonElement)
    if (atual < 0) return
    let destino = -1
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') destino = (atual + 1) % lista.length
    else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') destino = (atual - 1 + lista.length) % lista.length
    else if (ev.key === 'Home') destino = 0
    else if (ev.key === 'End') destino = lista.length - 1
    if (destino < 0) return
    ev.preventDefault()
    lista[destino]!.focus()
  }

  // clique de MOUSE recolhe a dica até o cursor sair do item; por teclado (detail 0) a dica continua visível
  const aoClicar = (item: DockItemData) => (ev: MouseReact<HTMLButtonElement>) => {
    if (estado.current.ignorarClique) { ev.preventDefault(); return }
    if (ev.detail > 0) ev.currentTarget.setAttribute('data-recolhido', '')
    item.onClick()
  }
  const aoSairDoItem = (ev: { currentTarget: HTMLButtonElement }) => ev.currentTarget.removeAttribute('data-recolhido')

  const estiloRaiz = useMemo<CSSProperties>(() => ({
    width: wheel.largura,
    height: wheel.altura,
    transform: `translateY(-50%) scale(${escala})`,
    ['--dock-badge' as string]: badgeColor,
    ['--dock-accent' as string]: accentColor,
    ...style
  }), [wheel.largura, wheel.altura, escala, badgeColor, accentColor, style])

  return (
    <div
      ref={raiz}
      className="dock dock--left"
      role="toolbar"
      aria-label={ariaLabel}
      aria-orientation="vertical"
      {...(reduzido ? { 'data-reduced-motion': '' } : {})}
      {...(escala < MINIMO_ESCALA_LEGENDAS ? { 'data-compacto': '' } : {})}
      style={estiloRaiz}
      onPointerMove={aoMoverPonteiro}
      onPointerLeave={aoSairPonteiro}
      onPointerDown={aoPressionar}
      onPointerUp={aoSoltar}
      onPointerCancel={aoSoltar}
      onKeyDown={aoTeclar}
    >
      {items.map((item, i) => (
        <button
          key={item.testId ?? item.label}
          ref={(el) => { botoes.current[i] = el }}
          type="button"
          className={`dock-item${item.className ? ` ${item.className}` : ''}`}
          aria-label={item.ariaLabel ?? item.label}
          aria-current={item.current ? 'page' : undefined}
          data-testid={item.testId}
          style={{ width: baseItemSize, height: baseItemSize }}
          onClick={aoClicar(item)}
          onPointerLeave={aoSairDoItem}
          onMouseLeave={aoSairDoItem}
        >
          <span className="dock-tile">
            <span className="dock-face">{item.icon}</span>
            {item.badge !== undefined && <span className="dock-badge">{item.badge}</span>}
          </span>
          {item.active && <span className="dock-dot" aria-hidden="true" />}
          <span className="dock-label" aria-hidden="true">{item.label}</span>
          <span className="dock-caption" aria-hidden="true">{item.label}</span>
        </button>
      ))}
    </div>
  )
}
