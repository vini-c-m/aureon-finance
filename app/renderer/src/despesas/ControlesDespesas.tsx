import { BotaoPersonalizar } from '../painel-layout/ContextoLayout'
import { SeletorMesGrupo } from '../grupo/SeletorMesGrupo'
import { useDespesas } from './DespesasContexto'

/**
 * Controles do lado direito da barra de abas de Despesas: o "?" (conceitos) e o seletor ‹ mês › ÚNICO das duas abas. Os testids são os que o seletor de Entradas e saídas já tinha
 * (`financeiro-seletor-mes`, `financeiro-mes-atual`, `financeiro-mes-anterior`, `financeiro-mes-seguinte`). Calendário puro: só escolhe o mês; os números vêm do backend para esse mês.
 */
export function ControlesDespesas() {
  const d = useDespesas()
  if (!d) return null
  return (
    <div className="app-abas__controles">
      <BotaoPersonalizar tela="despesas/resumo" />
      <button type="button" className="ajuda-conceitos__icone ajuda-conceitos__botao" data-testid="despesas-ajuda" aria-label="Ajuda: o que é movimentação, despesa e investimento" title="O que é movimentação, despesa e investimento?" onClick={() => d.abrirGaveta('ajuda')}>
        ?
      </button>
      <SeletorMesGrupo meses={d.meses} mes={d.mes} onSelecionar={d.setMes} prefixoTestId="financeiro" />
    </div>
  )
}
