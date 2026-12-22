import { useId, useState, type ReactNode } from 'react'

/**
 * Botão "Ver detalhes" das subseções de investimentos. Só revela/oculta conteúdo já calculado pelo
 * backend; não busca nem calcula nada.
 */
export function VerDetalhes({ testId, children }: { testId: string; children: ReactNode }) {
  const [aberto, setAberto] = useState(false)
  const painel = useId()
  return (
    <div className="ver-detalhes">
      <button type="button" className="botao-link" data-testid={`${testId}-botao`} aria-expanded={aberto} aria-controls={painel} onClick={() => setAberto((a) => !a)}>
        {aberto ? 'Ocultar detalhes' : 'Ver detalhes'}
      </button>
      <div id={painel} hidden={!aberto} data-testid={`${testId}-painel`}>
        {aberto && children}
      </div>
    </div>
  )
}
