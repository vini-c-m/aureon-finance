import type { ReactNode } from 'react'
import './painel.css'

/**
 * Layout de duas áreas. A área principal é SEMPRE a tela de hoje, intacta. Com largura de conteúdo suficiente (`largo`), a área complementar aparece à direita
 * (`aside`); sem ela, o layout é o de hoje e o que é novo (`extras`) vem DEPOIS do conteúdo atual. Só um dos dois é montado, então nenhum componente existe em duplicata.
 */
export function LayoutComAside({
  largo,
  aside,
  extras,
  abaixo,
  children,
  testId
}: {
  largo: boolean
  aside: ReactNode
  extras?: ReactNode
  /** Só no layout largo: cartões que precisam de largura e não cabem numa lateral estreita, em linha inteira logo abaixo da área principal. */
  abaixo?: ReactNode
  children: ReactNode
  testId: string
}) {
  return (
    <div className={`layout-aside${largo ? ' layout-aside--largo' : ''}`} data-testid={testId} data-layout={largo ? 'largo' : 'vertical'}>
      <div className="layout-aside__principal">
        {children}
        {largo && abaixo ? (
          <div className="layout-aside__extras" data-testid={`${testId}-abaixo`}>
            {abaixo}
          </div>
        ) : null}
      </div>
      {largo ? (
        <aside className="layout-aside__lateral" aria-label="Painel financeiro" data-testid={`${testId}-lateral`}>
          {aside}
        </aside>
      ) : extras ? (
        <div className="layout-aside__extras" data-testid={`${testId}-extras`}>
          {extras}
        </div>
      ) : null}
    </div>
  )
}
