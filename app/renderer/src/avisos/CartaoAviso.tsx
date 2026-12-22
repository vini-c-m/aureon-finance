import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import './avisos.css'

/**
 * Cartão de aviso do Aureon: a MESMA aparência para documentos protegidos, PIN e confirmação de encerramento. Só apresentação.
 * Entrada e saída em CSS (opacidade e transformação, uma vez só): nenhuma animação contínua e nenhum desfoque de fundo — o fundo animado obrigaria a refazê-lo a cada quadro.
 * Não rouba o foco: a pessoa pode estar digitando. Esc fecha quando o foco está no cartão.
 */
export const SAIDA_MS = 200

export interface AcaoAviso {
  id: string
  rotulo: string
  estilo: 'primario' | 'secundario' | 'texto'
  aoEscolher?: () => void
}

const CLASSE: Record<AcaoAviso['estilo'], string> = { primario: 'botao-primario', secundario: 'botao-secundario', texto: 'botao-link' }

export function CartaoAviso({ id, icone, tom = 'ouro', titulo, children, acoes, aoFechar }: {
  id: string
  icone: ReactNode
  tom?: 'ouro' | 'verde'
  titulo: string
  children: ReactNode
  acoes: readonly AcaoAviso[]
  /** Chamado depois da animação de saída, uma vez só, qualquer que tenha sido a ação. */
  aoFechar: () => void
}) {
  const idTitulo = useId()
  const [saindo, setSaindo] = useState(false)
  const decidido = useRef(false)
  const temporizador = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fechar = useRef<(() => void) | null>(null) // o `aoFechar` do momento da decisão: o que a pessoa viu ao clicar
  useEffect(
    () => () => {
      // Desmontar no meio da saída (troca de perfil, bloqueio) não pode deixar o aviso "aberto" nem um temporizador para trás.
      if (temporizador.current === null) return
      clearTimeout(temporizador.current)
      temporizador.current = null
      fechar.current?.()
    },
    []
  )

  const encerrar = (acao?: () => void) => {
    if (decidido.current) return // cliques repetidos durante a saída não repetem a ação
    decidido.current = true
    fechar.current = aoFechar
    setSaindo(true)
    acao?.()
    temporizador.current = setTimeout(() => {
      temporizador.current = null
      aoFechar()
    }, SAIDA_MS)
  }

  return (
    <section
      className={saindo ? 'aviso aviso--saindo' : 'aviso'}
      role="region"
      aria-labelledby={idTitulo}
      data-testid={`aviso-${id}`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        encerrar()
      }}
    >
      <span className={`aviso__icone aviso__icone--${tom}`} aria-hidden="true">{icone}</span>
      <h2 className="aviso__titulo" id={idTitulo}>{titulo}</h2>
      <div className="aviso__texto">{children}</div>
      <div className="aviso__acoes">
        {acoes.map((a) => (
          <button key={a.id} type="button" className={CLASSE[a.estilo]} data-testid={`aviso-${id}-${a.id}`} onClick={() => encerrar(a.aoEscolher)}>
            {a.rotulo}
          </button>
        ))}
      </div>
    </section>
  )
}

const TRACO = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

export const ICONE_CADEADO = (
  <svg {...TRACO}>
    <rect x="5" y="11" width="14" height="9" rx="2.2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3M12 15v2" />
  </svg>
)
export const ICONE_IMAGEM = (
  <svg {...TRACO}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5M8 17l3-3.5 2.2 2.4L14.8 14 16 17z" />
    <circle cx="9.5" cy="11" r="1" />
  </svg>
)
export const ICONE_ESCUDO = (
  <svg {...TRACO}>
    <path d="M12 3 5 6v5.5c0 4.4 3 7.6 7 9.5 4-1.9 7-5.1 7-9.5V6z" />
    <path d="m9 12 2.2 2.2 4-4.2" />
  </svg>
)
export const ICONE_ENCERRAR = (
  <svg {...TRACO}>
    <path d="M12 4v8" />
    <path d="M7.5 7a7 7 0 1 0 9 0" />
  </svg>
)
