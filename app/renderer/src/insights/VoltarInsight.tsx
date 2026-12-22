import { limparOrigemInsight, useOrigemInsight, type Navegar } from './destino'
import './insights.css'

/** "← Voltar" ao ponto de onde o destaque foi clicado (mesma tela e mesmo mês). Some em qualquer navegação comum. */
export function VoltarInsight({ navegar }: { navegar: Navegar }) {
  const origem = useOrigemInsight()
  if (!origem) return null
  return (
    <div className="ins-voltar" role="status" data-testid="insight-voltar">
      <span>
        Você veio de um destaque em <b>{origem.rotulo}</b>.
      </span>
      <button
        type="button"
        data-testid="insight-voltar-botao"
        onClick={() => {
          const o = origem
          limparOrigemInsight()
          navegar(o.tela, o.periodo ? { periodo: o.periodo } : undefined)
        }}
      >
        ← Voltar
      </button>
    </div>
  )
}
