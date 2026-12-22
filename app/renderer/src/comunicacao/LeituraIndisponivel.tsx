import type { ReactNode } from 'react'
import { Selo } from './Selo'
import './comunicacao.css'

/**
 * Leitura que falhou ou dado que não existe no recorte (auditoria de concisão). Mesma FORMA para todas as mensagens
 * mas cada uma mantém o PRÓPRIO significado: quem chama escreve o título (o que não carregou), o que a ausência NÃO significa
 * (selo sempre visível — regra: falha nunca vira vazio nem zero) e a consequência. Nunca um texto genérico.
 */
export function LeituraIndisponivel({
  titulo,
  naoSignifica,
  consequencia,
  onTentar,
  testId,
  testIdTentar,
  papel = 'alert',
  className
}: {
  titulo: ReactNode
  /** O que esta ausência NÃO significa, nas palavras da mensagem original (ex.: "Não é patrimônio zero nem ausência de posições"). */
  naoSignifica: ReactNode
  consequencia?: ReactNode
  onTentar?: () => void
  testId?: string
  testIdTentar?: string
  papel?: 'alert' | 'status'
  className?: string
}) {
  return (
    <div className={`leitura-ui${papel === 'alert' ? ' leitura-ui--falha' : ''}${className ? ` ${className}` : ''}`} role={papel} data-testid={testId}>
      <p className="leitura-ui__titulo">{titulo}</p>
      <div className="leitura-ui__linha">
        <Selo tipo="lacuna">{naoSignifica}</Selo>
        {consequencia && <span className="leitura-ui__consequencia">{consequencia}</span>}
        {onTentar && (
          <button type="button" className="leitura-ui__tentar" data-testid={testIdTentar} onClick={onTentar}>
            Tentar novamente
          </button>
        )}
      </div>
    </div>
  )
}
