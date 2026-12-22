import { useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './aviso-imersivo.css'

/**
 * Aviso imersivo: card central sobre o aplicativo escurecido, para as duas situações que pedem uma decisão antes de seguir (OCR e senha). Só apresentação.
 *  - a interface por baixo fica inerte; foco preso no card e devolvido ao fechar. O foco inicial é o próprio card: um Enter já em andamento não aciona nada;
 *  - clicar fora e arrastar arquivo sobre o fundo não fazem nada; Esc só faz o que o aviso declarar (`aoEsc`), nunca um descarte;
 *  - entrada e saída em CSS, finitas: depois de aparecer o card fica parado. Sem desfoque de fundo (o fundo animado o recalcularia a cada quadro);
 *  - o efeito de uma escolha roda DEPOIS da saída, para o card não se redesenhar enquanto some. A confirmação de encerramento fica acima e continua funcionando.
 */
export const SAIDA_IMERSIVO_MS = 240

export interface AcaoImersiva {
  id: string
  rotulo: string
  estilo: 'primario' | 'contorno'
  /** Roda no clique (ex.: abrir o seletor de arquivos, navegar). */
  aoClicar?: () => void
  /** Presente = o aviso fecha, e isto roda depois da animação de saída. Ausente = o aviso continua aberto. */
  aoFechar?: () => void
}

export interface ControleImersivo {
  /** Fecha com a mesma saída dos botões (ex.: depois de a pessoa escolher outros arquivos). Uma vez só. */
  fechar: (efeito: () => void) => void
}

const SETA = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 12h15M13 6l6 6-6 6" />
  </svg>
)

export function AvisoImersivo({ id, icone, sobretitulo, titulo, destaque, complemento, apoio, children, acoes, aoEsc, aoFecharNoX, controle }: {
  id: string
  icone: ReactNode
  sobretitulo: string
  titulo: string
  destaque: string
  complemento: string
  apoio: string
  children?: ReactNode
  acoes: readonly AcaoImersiva[]
  /** Id da ação que o Esc executa. Ausente = Esc não faz nada. */
  aoEsc?: string
  /** Id da ação que o X executa. Ausente = o aviso não tem X (não há saída neutra, como no de leitura por imagem). */
  aoFecharNoX?: string
  controle?: MutableRefObject<ControleImersivo | null>
}) {
  const idTitulo = useId()
  const idTexto = useId()
  const card = useRef<HTMLElement>(null)
  const [saindo, setSaindo] = useState(false)
  const pendente = useRef<(() => void) | null>(null)
  const decidido = useRef(false)
  const temporizador = useRef<ReturnType<typeof setTimeout> | null>(null)

  const fechar = (efeito: () => void) => {
    if (decidido.current) return // cliques repetidos durante a saída não repetem nada
    decidido.current = true
    pendente.current = efeito
    setSaindo(true)
    temporizador.current = setTimeout(() => {
      temporizador.current = null
      pendente.current = null
      efeito()
    }, SAIDA_IMERSIVO_MS)
  }
  const escolher = (acao: AcaoImersiva) => {
    if (decidido.current) return
    acao.aoClicar?.()
    if (acao.aoFechar) fechar(acao.aoFechar)
  }
  if (controle) controle.current = { fechar }

  // Desmontar no meio da saída (a escolha já foi feita) cumpre a escolha e não deixa temporizador.
  useEffect(
    () => () => {
      if (temporizador.current !== null) clearTimeout(temporizador.current)
      temporizador.current = null
      const efeito = pendente.current
      pendente.current = null
      efeito?.()
    },
    []
  )

  useLayoutEffect(() => {
    const antes = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const shell = document.querySelector<HTMLElement>('.app-shell')
    const inertAnterior = shell?.getAttribute('inert') ?? null
    shell?.setAttribute('inert', '')
    card.current?.focus({ preventScroll: true })
    return () => {
      if (inertAnterior === null) shell?.removeAttribute('inert')
      else shell?.setAttribute('inert', inertAnterior)
      if (antes?.isConnected && antes !== document.body) antes.focus({ preventScroll: true })
    }
  }, [])

  const atual = useRef({ acoes, aoEsc, escolher })
  atual.current = { acoes, aoEsc, escolher }
  useEffect(() => {
    const aoTeclar = (e: KeyboardEvent) => {
      if (document.querySelector('[data-testid="confirmacao-encerramento"]')) return // o diálogo de encerramento está acima e cuida do teclado
      if (e.key === 'F4' && e.altKey) return // fechar o aplicativo continua possível
      e.stopImmediatePropagation() // nada chega aos atalhos do que está por baixo
      const dentro = card.current?.contains(document.activeElement) ?? false
      if (e.key === 'Escape') {
        e.preventDefault()
        const acao = atual.current.acoes.find((a) => a.id === atual.current.aoEsc)
        if (acao && !e.repeat) atual.current.escolher(acao)
      } else if (e.key === 'Tab') {
        e.preventDefault()
        const focaveis = [...(card.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]') ?? [])]
        if (focaveis.length === 0) return
        const i = focaveis.indexOf(document.activeElement as HTMLElement)
        const proximo = i === -1 ? (e.shiftKey ? focaveis.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + focaveis.length) % focaveis.length
        focaveis[proximo]?.focus()
      } else if (!dentro || e.repeat) {
        e.preventDefault()
        if (!dentro) card.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', aoTeclar, true)
    return () => window.removeEventListener('keydown', aoTeclar, true)
  }, [])

  const doX = acoes.find((a) => a.id === aoFecharNoX)
  const ignorar = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
    e.preventDefault()
    e.stopPropagation()
  }
  return createPortal(
    <div className={saindo ? 'imersivo imersivo--saindo' : 'imersivo'} data-testid="aviso-imersivo-fundo" onDragOver={ignorar} onDrop={ignorar}>
      <section ref={card} tabIndex={-1} className="imersivo__card" role="alertdialog" aria-modal="true" aria-labelledby={idTitulo} aria-describedby={idTexto} data-testid={`aviso-${id}`}>
        <div className="imersivo__miolo">
          <span className="imersivo__icone" aria-hidden="true">{icone}<span className="imersivo__icone-ponto" /></span>
          <p className="imersivo__sobretitulo">{sobretitulo}</p>
          <h2 className="imersivo__titulo" id={idTitulo}>{titulo}</h2>
          <div id={idTexto} className="imersivo__texto">
            <p className="imersivo__destaque" data-testid={`aviso-${id}-destaque`}>{destaque}</p>
            <p className="imersivo__complemento">{complemento}</p>
            <p className="imersivo__apoio">{apoio}</p>
          </div>
          {children && <div className="imersivo__extra">{children}</div>}
        </div>
        <div className="imersivo__acoes">
          {acoes.map((a) => (
            <button key={a.id} type="button" className={`imersivo-botao imersivo-botao--${a.estilo}`} data-testid={`aviso-${id}-${a.id}`} onClick={() => escolher(a)}>
              {a.rotulo}
              <span className="imersivo-botao__seta" aria-hidden="true">{SETA}</span>
            </button>
          ))}
        </div>
        {/* depois dos botões na ordem do documento: o Tab chega primeiro às ações */}
        {doX && (
          <button type="button" className="imersivo__fechar" aria-label="Fechar" data-testid={`aviso-${id}-fechar`} onClick={() => escolher(doX)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l14 14M19 5 5 19" />
            </svg>
          </button>
        )}
      </section>
    </div>,
    document.body
  )
}
