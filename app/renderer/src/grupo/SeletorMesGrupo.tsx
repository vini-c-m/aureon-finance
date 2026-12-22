import type { PeriodoIpc } from '../../../application/ipc-contract'
import { formatarMesAno } from '../format'

function Seta({ direcao }: { direcao: 'esquerda' | 'direita' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={direcao === 'esquerda' ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} />
    </svg>
  )
}

const chave = (p: { ano: number; mes: number }) => p.ano * 12 + p.mes

/**
 * Seletor ‹ mês › único de um grupo de abas (calendário puro: só escolhe o mês entre os disponíveis; os números vêm do backend para esse mês).
 * `prefixoTestId` mantém os testids históricos de cada módulo; `rotulo` diz o que o mês significa na aba (ex.: "Data-base").
 */
export function SeletorMesGrupo({
  meses,
  mes,
  onSelecionar,
  prefixoTestId,
  rotulo
}: {
  meses: PeriodoIpc[]
  mes: PeriodoIpc | null
  onSelecionar: (p: PeriodoIpc) => void
  prefixoTestId: string
  rotulo?: string
}) {
  if (!mes || meses.length === 0) return null
  const anterior = meses.filter((m) => chave(m) < chave(mes)).pop() ?? null
  const seguinte = meses.find((m) => chave(m) > chave(mes)) ?? null
  return (
    <nav className="financeiro__seletor-mes" aria-label="Selecionar mês" data-testid={`${prefixoTestId}-seletor-mes`}>
      <button type="button" aria-label="Mês anterior" data-testid={`${prefixoTestId}-mes-anterior`} disabled={!anterior} onClick={() => anterior && onSelecionar(anterior)}>
        <Seta direcao="esquerda" />
      </button>
      <span className="financeiro__mes-atual" data-testid={`${prefixoTestId}-mes-atual`} aria-live="polite">
        {rotulo && <small className="seletor-mes__rotulo" data-testid={`${prefixoTestId}-mes-rotulo`}>{rotulo}</small>}
        {formatarMesAno(mes)}
      </span>
      <button type="button" aria-label="Próximo mês" data-testid={`${prefixoTestId}-mes-seguinte`} disabled={!seguinte} onClick={() => seguinte && onSelecionar(seguinte)}>
        <Seta direcao="direita" />
      </button>
    </nav>
  )
}
