import type { PointerEvent, ReactNode } from 'react'
import './painel.css'

/*
 * Bento Grid — padrão do BentoGrid/BentoCard da Magic UI (https://magicui.design/docs/components/bento-grid, MIT, Copyright (c) Magic UI), reescrito em CSS próprio
 * (o original depende de Tailwind, Radix e shadcn, que o Aureon não usa). Mantido do original: cartões de tamanhos diferentes numa grade, conteúdo animado, ícone que
 * encolhe, CTA que desliza ao passar o mouse e véu de destaque. Adaptações: a quantidade de colunas segue a largura do PRÓPRIO contêiner (container query), a luz
 * é o spotlight da marca (o mesmo dos cartões de Insights) e o CTA é um botão real (alcançável por teclado; aparece também com foco).
 */
export function BentoGrid({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="bento" data-testid={testId}>
      {children}
    </div>
  )
}

export function BentoCard({
  icone,
  nome,
  descricao,
  larg,
  alt,
  acao,
  fundo,
  children,
  testId
}: {
  icone: ReactNode
  nome: string
  descricao?: string
  /** Colunas ocupadas quando há espaço (2 ou 3). */
  larg?: 2 | 3
  /** Linhas ocupadas quando há espaço (2). */
  alt?: 2
  acao?: { rotulo: string; aoClicar: () => void }
  /** Conteúdo decorativo animado ao fundo (nunca dado). */
  fundo?: ReactNode
  children: ReactNode
  testId: string
}) {
  const aoMover = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`)
    e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`)
  }
  return (
    <section className={`bc${larg ? ` bc--w${larg}` : ''}${alt ? ` bc--h${alt}` : ''}`} data-testid={testId} aria-label={nome} onPointerMove={aoMover}>
      {fundo && (
        <div className="bc__fundo" aria-hidden="true">
          {fundo}
        </div>
      )}
      <header className="bc__cab">
        <span className="bc__ico" aria-hidden="true">
          {icone}
        </span>
        <div>
          <h3 className="bc__nome">{nome}</h3>
          {descricao && <p className="bc__desc">{descricao}</p>}
        </div>
      </header>
      <div className="bc__corpo">{children}</div>
      {acao && (
        <button type="button" className="bc__cta" data-testid={`${testId}-acao`} onClick={acao.aoClicar}>
          {acao.rotulo} →
        </button>
      )}
    </section>
  )
}
