/**
 * Acabamento luminoso dos cards: um holofote que acompanha o cursor dentro do card, uma borda que acende conforme o cursor se aproxima
 * e uma onda que sai do ponto do clique. Código original deste projeto.
 *
 * Como funciona: UM motor para a página inteira. Ele só ESCREVE variáveis CSS (`--bc-*`) nos cards (a pintura está em `brilho-cards.css`);
 * nunca move, redimensiona nem intercepta nada. Os ouvintes são passivos e o laço de quadros só roda enquanto algo ainda está mudando:
 * em repouso nenhum quadro fica agendado, e cards longe do cursor não recebem escrita nenhuma.
 */
export interface OpcoesBrilhoCards {
  /** Seletor CSS dos cards que recebem o efeito. */
  seletor: string
  /** Cor da luz como "r, g, b". */
  glowRgb: string
  enableBorderGlow: boolean
  enableSpotlight: boolean
  /** Raio do holofote, em pixels. */
  spotlightRadius: number
  /** Onda decorativa no clique (desligada com "reduzir movimento"). */
  clickEffect: boolean
}

interface EstadoCard {
  hot: number
  near: number
  onda: { x: number; y: number; inicio: number | null } | null
}

const TAU_MS = 90 // constante de tempo do acender/apagar
const ONDA_MS = 650
const PROPRIEDADES = ['--bc-x', '--bc-y', '--bc-hot', '--bc-near', '--bc-wx', '--bc-wy', '--bc-wr', '--bc-wa'] as const

export function instalarBrilhoCards(op: OpcoesBrilhoCards): () => void {
  const raiz = document.documentElement
  raiz.setAttribute('data-brilho-cards', '')
  raiz.style.setProperty('--bc-glow-rgb', op.glowRgb)
  raiz.style.setProperty('--bc-spot-size', `${op.spotlightRadius}px`)

  const estados = new Map<HTMLElement, EstadoCard>()
  let ponteiro: { x: number; y: number } | null = null
  let quadro = 0
  let ultimo = 0
  const reduzido = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

  const agendar = () => {
    if (quadro === 0) quadro = requestAnimationFrame(passo)
  }

  const limpar = (el: HTMLElement) => {
    for (const p of PROPRIEDADES) el.style.removeProperty(p)
  }

  function passo(agora: number) {
    quadro = 0
    const dt = ultimo === 0 ? 16 : Math.min(64, Math.max(1, agora - ultimo))
    ultimo = agora
    const k = 1 - Math.exp(-dt / TAU_MS)
    let ativo = false

    for (const el of document.querySelectorAll<HTMLElement>(op.seletor)) {
      const r = el.getBoundingClientRect()
      let estado = estados.get(el)
      let alvoHot = 0
      let alvoNear = 0
      if (ponteiro) {
        const dx = Math.max(r.left - ponteiro.x, 0, ponteiro.x - r.right)
        const dy = Math.max(r.top - ponteiro.y, 0, ponteiro.y - r.bottom)
        const dentro = dx === 0 && dy === 0
        if (op.enableSpotlight && dentro) alvoHot = 1
        if (op.enableBorderGlow) alvoNear = Math.max(0, 1 - Math.hypot(dx, dy) / (op.spotlightRadius * 0.75))
      }
      if (!estado && alvoHot === 0 && alvoNear === 0) continue // longe do cursor e sem nada aceso: nenhuma escrita
      if (!estado) {
        estado = { hot: 0, near: 0, onda: null }
        estados.set(el, estado)
      }
      estado.hot += (alvoHot - estado.hot) * k
      estado.near += (alvoNear - estado.near) * k
      if (Math.abs(alvoHot - estado.hot) < 0.002) estado.hot = alvoHot
      if (Math.abs(alvoNear - estado.near) < 0.002) estado.near = alvoNear

      if (ponteiro) {
        el.style.setProperty('--bc-x', `${(ponteiro.x - r.left).toFixed(1)}px`)
        el.style.setProperty('--bc-y', `${(ponteiro.y - r.top).toFixed(1)}px`)
      }
      el.style.setProperty('--bc-hot', estado.hot.toFixed(3))
      el.style.setProperty('--bc-near', estado.near.toFixed(3))

      let ondaViva = false
      if (estado.onda) {
        estado.onda.inicio ??= agora
        const p = (agora - estado.onda.inicio) / ONDA_MS
        if (p >= 1) {
          estado.onda = null
          el.style.setProperty('--bc-wa', '0')
        } else {
          const alcance = Math.hypot(r.width, r.height)
          el.style.setProperty('--bc-wx', `${estado.onda.x.toFixed(1)}px`)
          el.style.setProperty('--bc-wy', `${estado.onda.y.toFixed(1)}px`)
          el.style.setProperty('--bc-wr', `${(alcance * (1 - (1 - p) ** 3)).toFixed(1)}px`)
          el.style.setProperty('--bc-wa', (1 - p).toFixed(3))
          ondaViva = true
        }
      }

      const assentado = estado.hot === alvoHot && estado.near === alvoNear && !ondaViva
      if (assentado && alvoHot === 0 && alvoNear === 0) {
        limpar(el)
        estados.delete(el)
      } else if (!assentado) {
        ativo = true
      }
    }
    if (ativo) agendar()
  }

  const aoMover = (e: PointerEvent) => {
    ponteiro = { x: e.clientX, y: e.clientY }
    agendar()
  }
  const aoSair = () => {
    ponteiro = null
    agendar()
  }
  // o ponteiro deixou a janela: `pointerout` sem elemento de destino (o `pointerleave` do <html> nem sempre dispara no Electron)
  const aoSairDoElemento = (e: PointerEvent) => {
    if (e.relatedTarget === null) aoSair()
  }
  const aoPressionar = (e: PointerEvent) => {
    if (!op.clickEffect || reduzido()) return
    const alvo = e.target instanceof Element ? e.target.closest<HTMLElement>(op.seletor) : null
    if (!alvo) return
    const r = alvo.getBoundingClientRect()
    let estado = estados.get(alvo)
    if (!estado) {
      estado = { hot: 0, near: 0, onda: null }
      estados.set(alvo, estado)
    }
    estado.onda = { x: e.clientX - r.left, y: e.clientY - r.top, inicio: null }
    agendar()
  }

  document.addEventListener('pointermove', aoMover, { passive: true })
  document.addEventListener('pointerdown', aoPressionar, { passive: true })
  document.addEventListener('pointerout', aoSairDoElemento, { passive: true })
  document.documentElement.addEventListener('pointerleave', aoSair, { passive: true })
  window.addEventListener('blur', aoSair)

  return () => {
    document.removeEventListener('pointermove', aoMover)
    document.removeEventListener('pointerdown', aoPressionar)
    document.removeEventListener('pointerout', aoSairDoElemento)
    document.documentElement.removeEventListener('pointerleave', aoSair)
    window.removeEventListener('blur', aoSair)
    if (quadro !== 0) cancelAnimationFrame(quadro)
    quadro = 0
    for (const el of estados.keys()) limpar(el)
    estados.clear()
    raiz.removeAttribute('data-brilho-cards')
    raiz.style.removeProperty('--bc-glow-rgb')
    raiz.style.removeProperty('--bc-spot-size')
  }
}
