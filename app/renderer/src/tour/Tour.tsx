import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { ExperienceDefinition } from '../experiences'
import { marcarTourVisto } from './preferencia'
import { PASSOS_TOUR } from './passos'
import './tour.css'

interface Retangulo {
  top: number
  left: number
  width: number
  height: number
}

const FOLGA = 8
const TENTATIVAS_ALVO = 20
const ESPERA_ALVO_MS = 100

function acharAlvo(seletor: string): HTMLElement | null {
  try {
    return document.querySelector<HTMLElement>(seletor)
  } catch {
    return null
  }
}

/**
 * Tour interativo: passeio opcional, dispensável e repetível. SOMENTE LEITURA — este componente não recebe nem chama nada que grave: só navega entre telas
 * (`navegar`) e destaca elementos. Foco controlado (preso no passo; volta a quem abriu ao encerrar), Esc/setas, texto lido por leitor de tela (`role=dialog`), sem animação
 * com movimento reduzido (CSS). O resto do app fica `inert` enquanto o passeio está aberto, então nenhum clique nem Tab alcança uma ação por baixo.
 */
export function Tour({ aberto, aoFechar, navegar }: { aberto: boolean; aoFechar: () => void; navegar: (id: ExperienceDefinition['id']) => void }) {
  const [indice, setIndice] = useState(0)
  const [alvo, setAlvo] = useState<Retangulo | null>(null)
  const [alvoNaoEncontrado, setAlvoNaoEncontrado] = useState(false)
  const [alturaPopover, setAlturaPopover] = useState(0)
  const popover = useRef<HTMLDivElement>(null)
  const botaoProximo = useRef<HTMLButtonElement>(null)
  const quemAbriu = useRef<Element | null>(null)
  const navegarRef = useRef(navegar)
  navegarRef.current = navegar
  const fecharRef = useRef(aoFechar)
  fecharRef.current = aoFechar

  const total = PASSOS_TOUR.length
  const passo = PASSOS_TOUR[Math.min(indice, total - 1)]!

  // Abre sempre no primeiro passo (repetível) e guarda quem abriu, para devolver o foco. Layout effect declarado ANTES do que move o foco para "Próximo": senão o "quem abriu" já seria o próprio passeio.
  useLayoutEffect(() => {
    if (!aberto) return undefined
    quemAbriu.current = document.activeElement
    setIndice(0)
    const casca = document.querySelector('.app-shell')
    casca?.setAttribute('inert', '')
    return () => {
      casca?.removeAttribute('inert')
      const alvoFoco = quemAbriu.current
      if (alvoFoco instanceof HTMLElement && document.contains(alvoFoco)) alvoFoco.focus()
    }
  }, [aberto])

  // Vai para a tela do passo e espera o alvo existir. `cancelado` impede que uma espera velha reabra ou reposicione o passeio depois de encerrado ou trocado de passo.
  useEffect(() => {
    if (!aberto) return undefined
    let cancelado = false
    let timer: ReturnType<typeof setTimeout> | undefined
    setAlvo(null)
    setAlvoNaoEncontrado(false)
    navegarRef.current(passo.tela)
    let tentativas = 0
    const procurar = () => {
      if (cancelado) return
      const el = acharAlvo(passo.alvo)
      if (el) {
        const reduzido = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        el.scrollIntoView?.({ block: 'center', behavior: reduzido ? 'auto' : 'smooth' })
        timer = setTimeout(() => {
          if (cancelado) return
          const r = el.getBoundingClientRect()
          setAlvo({ top: r.top, left: r.left, width: r.width, height: r.height })
        }, reduzido ? 0 : 280)
        return
      }
      tentativas += 1
      if (tentativas >= TENTATIVAS_ALVO) {
        setAlvoNaoEncontrado(true)
        return
      }
      timer = setTimeout(procurar, ESPERA_ALVO_MS)
    }
    timer = setTimeout(procurar, 0)
    return () => {
      cancelado = true
      if (timer) clearTimeout(timer)
    }
  }, [aberto, indice, passo.tela, passo.alvo])

  useLayoutEffect(() => {
    if (aberto) botaoProximo.current?.focus({ preventScroll: true })
  }, [aberto, indice])

  // O alvo pode ainda estar fora da janela durante a rolagem. Usa a altura
  // real do passo (incluindo quebras de texto) para manter suas ações visíveis.
  useLayoutEffect(() => {
    if (aberto && popover.current) setAlturaPopover(popover.current.getBoundingClientRect().height)
  }, [aberto, indice, alvo, alvoNaoEncontrado])

  const encerrar = useCallback(() => {
    marcarTourVisto()
    fecharRef.current()
  }, [])
  const avancar = useCallback(() => {
    if (indice >= total - 1) encerrar()
    else setIndice(indice + 1)
  }, [indice, total, encerrar])
  const voltar = useCallback(() => setIndice((i) => Math.max(0, i - 1)), [])

  useEffect(() => {
    if (!aberto) return undefined
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        encerrar()
      } else if (e.key === 'ArrowRight') avancar()
      else if (e.key === 'ArrowLeft') voltar()
      else if (e.key === 'Tab' && popover.current) {
        const itens = [...popover.current.querySelectorAll<HTMLElement>('button:not([disabled])')]
        if (itens.length === 0) return
        const i = itens.indexOf(document.activeElement as HTMLElement)
        e.preventDefault()
        itens[(i + (e.shiftKey ? -1 : 1) + itens.length) % itens.length]!.focus()
      }
    }
    document.addEventListener('keydown', aoTeclar)
    return () => document.removeEventListener('keydown', aoTeclar)
  }, [aberto, avancar, voltar, encerrar])

  if (!aberto) return null

  // Só a tela inteira (alvo que cobre quase toda a janela) fica sem contorno; um cartão alto é destacado pela parte VISÍVEL, e o passo fica ao lado dele, sem tapá-lo.
  const cobreTela = alvo !== null && alvo.width >= window.innerWidth * 0.8 && alvo.height >= window.innerHeight * 0.6
  const visivel = alvo === null ? null : (() => {
    const topo = Math.max(alvo.top, 8)
    const base = Math.min(alvo.top + alvo.height, window.innerHeight - 8)
    return { top: topo, left: alvo.left, width: alvo.width, height: Math.max(base - topo, 24) }
  })()
  const grande = cobreTela
  const largura = Math.min(380, window.innerWidth - 24)
  let estilo: CSSProperties
  if (visivel && !grande) {
    const aEsquerda = visivel.left - FOLGA - 16 - largura
    const abaixo = visivel.top + visivel.height + FOLGA + 12
    if (aEsquerda >= 12 && visivel.left > window.innerWidth / 2) {
      // Alvo na metade direita (painel lateral): o passo fica ao lado dele, sem tapar o cabeçalho do cartão.
      estilo = { left: aEsquerda, top: Math.min(Math.max(12, visivel.top), Math.max(12, window.innerHeight - 280)), width: largura }
    } else if (abaixo + 240 <= window.innerHeight) {
      estilo = { left: Math.min(Math.max(12, visivel.left), window.innerWidth - largura - 12), top: abaixo, width: largura }
    } else if (visivel.top - FOLGA - 252 >= 12) {
      estilo = { left: Math.min(Math.max(12, visivel.left), window.innerWidth - largura - 12), top: visivel.top - FOLGA - 252, width: largura }
    } else estilo = { right: 24, bottom: 24, width: largura }
  } else if (alvo) estilo = { right: 24, bottom: 24, width: largura }
  else estilo = { left: '50%', top: '50%', transform: 'translate(-50%, -50%)', width: largura }

  if (typeof estilo.top === 'number') {
    estilo.top = Math.max(12, Math.min(estilo.top, window.innerHeight - (alturaPopover || 300) - 12))
  }

  return createPortal(
    <div className="tour" data-testid="tour">
      <div className="tour__fundo" aria-hidden="true" />
      {visivel && !grande && <div className="tour__luz" data-testid="tour-luz" aria-hidden="true" style={{ top: visivel.top - FOLGA, left: visivel.left - FOLGA, width: visivel.width + FOLGA * 2, height: visivel.height + FOLGA * 2 }} />}
      <div ref={popover} className="tour__pop" role="dialog" aria-modal="true" aria-labelledby="tour-titulo" aria-describedby="tour-texto" style={estilo} data-testid="tour-passo">
        <span className="tour__eyebrow" data-testid="tour-progresso">Passo {indice + 1} de {total}</span>
        <h2 id="tour-titulo" className="tour__titulo">{passo.titulo}</h2>
        <p id="tour-texto" className="tour__texto">{passo.texto}</p>
        {alvoNaoEncontrado && <p className="tour__texto tour__texto--nota" data-testid="tour-sem-alvo">Esta parte não aparece agora (por exemplo, por falta de dados no mês). O passeio segue.</p>}
        <div className="tour__rod">
          <span className="tour__pontos" aria-hidden="true">
            {PASSOS_TOUR.map((p, i) => (
              <i key={p.id} className={i === indice ? 'tour__ponto tour__ponto--on' : 'tour__ponto'} />
            ))}
          </span>
          <span className="tour__acoes">
            <button type="button" className="botao-secundario" data-testid="tour-pular" onClick={encerrar}>Pular</button>
            <button type="button" className="botao-secundario" data-testid="tour-anterior" onClick={voltar} disabled={indice === 0}>‹ Anterior</button>
            <button ref={botaoProximo} type="button" className="botao-primario" data-testid="tour-proximo" onClick={avancar}>{indice === total - 1 ? 'Concluir' : 'Próximo ›'}</button>
          </span>
        </div>
        <p className="tour__ro">Passeio somente leitura: não executa ações nem altera dados. Esc fecha · ← → navegam.</p>
      </div>
    </div>,
    document.body
  )
}
