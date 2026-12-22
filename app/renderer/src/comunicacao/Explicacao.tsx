import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './comunicacao.css'

/**
 * Explicação secundária a um clique (auditoria de concisão). Botão "i" que abre um balão com o porquê de um número ou
 * selo. Abre por clique, Enter ou Espaço (nunca só por passar o mouse); Esc ou Tab fecham e devolvem o foco ao botão; clicar fora,
 * rolar ou redimensionar também fecham. O balão vai para o `body` (portal) para não ser cortado por cartões com `overflow: hidden`.
 *
 * Regra de uso: aqui só entra o PORQUÊ. O que muda a interpretação de um valor continua visível na tela.
 */
export function Explicacao({ rotulo, children, testId, className }: { rotulo: string; children: ReactNode; testId?: string; className?: string }) {
  const [aberta, setAberta] = useState(false)
  const [posicao, setPosicao] = useState<{ top: number; left: number; acima: boolean } | null>(null)
  const botao = useRef<HTMLButtonElement>(null)
  const balao = useRef<HTMLDivElement>(null)
  const id = useId()

  const fechar = useCallback((devolverFoco: boolean) => {
    setAberta(false)
    setPosicao(null)
    if (devolverFoco) botao.current?.focus()
  }, [])

  // Posição: abaixo do botão, alinhada à esquerda e contida na janela; acima quando não cabe embaixo.
  useLayoutEffect(() => {
    if (!aberta || !botao.current) return
    const r = botao.current.getBoundingClientRect()
    const largura = Math.min(400, window.innerWidth - 24)
    const left = Math.max(12, Math.min(r.left - 10, window.innerWidth - largura - 12))
    const alturaBalao = balao.current?.offsetHeight ?? 0
    const acima = r.bottom + 10 + alturaBalao > window.innerHeight - 12 && r.top - 10 - alturaBalao > 12
    setPosicao({ top: acima ? r.top - 10 - alturaBalao : r.bottom + 10, left, acima })
  }, [aberta])

  // O foco entra no balão só depois de posicionado (antes disso ele está invisível e o navegador recusa o foco).
  useEffect(() => {
    if (aberta && posicao) balao.current?.focus()
  }, [aberta, posicao])

  useEffect(() => {
    if (!aberta) return
    const fora = (e: MouseEvent) => {
      const alvo = e.target as Node
      if (!balao.current?.contains(alvo) && !botao.current?.contains(alvo)) fechar(false)
    }
    const aoRolar = (e: Event) => {
      if (balao.current && e.target instanceof Node && balao.current.contains(e.target)) return
      fechar(false)
    }
    const aoRedimensionar = () => fechar(false)
    document.addEventListener('mousedown', fora)
    window.addEventListener('scroll', aoRolar, true)
    window.addEventListener('resize', aoRedimensionar)
    return () => {
      document.removeEventListener('mousedown', fora)
      window.removeEventListener('scroll', aoRolar, true)
      window.removeEventListener('resize', aoRedimensionar)
    }
  }, [aberta, fechar])

  return (
    <>
      <button
        ref={botao}
        type="button"
        className={`explicacao-ui__botao${className ? ` ${className}` : ''}`}
        aria-label={rotulo}
        aria-expanded={aberta}
        aria-controls={aberta ? id : undefined}
        data-testid={testId ? `${testId}-botao` : undefined}
        onClick={() => (aberta ? fechar(false) : setAberta(true))}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && aberta) {
            e.preventDefault()
            e.stopPropagation()
            fechar(true)
          }
        }}
      >
        <span aria-hidden="true">i</span>
      </button>
      {aberta &&
        createPortal(
          <div
            ref={balao}
            id={id}
            role="dialog"
            aria-modal="false"
            aria-label={rotulo}
            tabIndex={-1}
            className="explicacao-ui__balao"
            data-testid={testId}
            style={posicao ? { top: posicao.top, left: posicao.left } : { visibility: 'hidden', top: 0, left: 0 }}
            onKeyDown={(e) => {
              // Esc também não pode soltar a categoria fixada nem fechar a gaveta por baixo: o evento para aqui.
              if (e.key === 'Escape' || e.key === 'Tab') {
                e.preventDefault()
                e.stopPropagation()
                fechar(true)
              }
            }}
          >
            {children}
          </div>,
          document.body
        )}
    </>
  )
}
