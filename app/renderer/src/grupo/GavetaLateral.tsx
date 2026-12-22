import { useEffect, useRef, type ReactNode } from 'react'

/**
 * Casca da gaveta lateral dos módulos (Despesas, Patrimônio): fundo que fecha ao clicar, painel com foco preso, Esc fecha e o foco volta ao botão que abriu.
 * Só apresentação: o conteúdo é sempre um componente real do módulo, sem alteração. `aoFechar` roda ao fechar (o módulo relê o que a decisão pode ter mudado).
 */
export function GavetaLateral({
  id,
  titulo,
  subtitulo,
  rodape,
  dica,
  onFechar,
  aoFecharEfeito,
  children
}: {
  id: string
  titulo: string
  subtitulo?: string | null
  rodape: ReactNode
  dica: string
  onFechar: () => void
  /** Chamado quando a gaveta deixa de existir (fechou ou trocou de conteúdo). */
  aoFecharEfeito?: () => void
  children: ReactNode
}) {
  const abriu = useRef<Element | null>(null)
  const painel = useRef<HTMLElement>(null)
  const fechar = useRef(onFechar)
  fechar.current = onFechar
  const efeito = useRef(aoFecharEfeito)
  efeito.current = aoFecharEfeito

  useEffect(() => {
    abriu.current = document.activeElement
    painel.current?.focus()
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === 'Escape') fechar.current()
      if (e.key === 'Tab' && painel.current) {
        const itens = [...painel.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary')].filter(
          (el) => !el.closest('[hidden]') && (el.tagName === 'SUMMARY' || !el.closest('details:not([open])'))
        )
        if (itens.length === 0) return
        const primeiro = itens[0]!
        const ultimo = itens[itens.length - 1]!
        if (e.shiftKey && (document.activeElement === primeiro || document.activeElement === painel.current)) {
          e.preventDefault()
          ultimo.focus()
        } else if (!e.shiftKey && document.activeElement === ultimo) {
          e.preventDefault()
          primeiro.focus()
        }
      }
    }
    document.addEventListener('keydown', aoTeclar)
    return () => {
      document.removeEventListener('keydown', aoTeclar)
      const alvo = abriu.current
      if (alvo instanceof HTMLElement && document.contains(alvo)) alvo.focus()
      efeito.current?.()
    }
  }, [id])

  return (
    <>
      <div className="gaveta-fundo" data-testid="gaveta-fundo" onClick={onFechar} />
      <aside ref={painel} tabIndex={-1} className="gaveta" role="dialog" aria-modal="true" aria-label={titulo} data-testid={`gaveta-${id}`}>
        <header className="gaveta__cab">
          <div>
            <h2>{titulo}</h2>
            {subtitulo && <span className="gaveta__sub">{subtitulo}</span>}
          </div>
          <button type="button" className="botao-secundario" onClick={onFechar} aria-label="Fechar" data-testid="gaveta-fechar">×</button>
        </header>
        <div className="gaveta__corpo">{children}</div>
        <footer className="gaveta__rod">
          {rodape}
          <span className="gaveta__dica">{dica}</span>
        </footer>
      </aside>
    </>
  )
}
