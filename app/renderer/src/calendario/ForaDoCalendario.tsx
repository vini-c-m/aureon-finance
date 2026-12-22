import type { DespesasPorDiaIpc } from '../../../application/ipc-contract'
import { formatarDataExibicao } from '../format'
import { ROTULO_MOTIVO_FORA, agruparForaPorFonteCategoria, type MotivoForaFiltrado } from './calendario-puro'

const pct = (parte: number, todo: number) => (todo > 0 ? `${Math.round((parte / todo) * 100)}%` : '—')

interface Props {
  dados: DespesasPorDiaIpc
  /** Parte que a grade mostra (com o filtro ativo): quantidade e centavos dentro do calendário. */
  dentro: { quantidade: number; centavos: number }
  fora: { motivos: MotivoForaFiltrado[]; quantidade: number; centavos: number }
  filtroAtivo: boolean
  moeda: (centavos: number) => string
}

/**
 * Faixa "Fora do calendário": o consumo do mês que não tem dia na grade, separado por MOTIVO e expansível por fonte e categoria. Nunca infere data nem distribui valor pelos
 * dias: os dois lados (no calendário + fora) fecham, sem filtro, com "Despesas por categoria" — a linha de conferência mostra isso na tela, em centavos exatos.
 */
export function ForaDoCalendario({ dados, dentro, fora, filtroAtivo, moeda }: Props) {
  const total = dentro.centavos + fora.centavos
  if (fora.quantidade === 0 && !filtroAtivo) {
    return (
      <section className="cal__fora" data-testid="calendario-fora" aria-label="Fora do calendário">
        <h4>Fora do calendário</h4>
        <p className="bc__nota" data-testid="calendario-fora-vazio">Todas as despesas de consumo deste mês têm dia no calendário.</p>
      </section>
    )
  }
  const aria = `No calendário: ${dentro.quantidade} lançamentos, ${moeda(dentro.centavos)}. Fora do calendário: ${fora.quantidade} lançamentos, ${moeda(fora.centavos)}.`
  return (
    <section className="cal__fora" data-testid="calendario-fora" aria-label="Fora do calendário">
      <h4>Fora do calendário</h4>
      <div className="cal__fora-barra" role="img" aria-label={aria} data-testid="calendario-fora-barra">
        <span className="cal__fora-dentro" style={{ flexGrow: Math.max(dentro.centavos, 0) }} />
        <span className="cal__fora-fora" style={{ flexGrow: Math.max(fora.centavos, 0) }} />
      </div>
      <ul className="cal__fora-resumo">
        <li data-testid="calendario-fora-dentro"><i className="cal__fora-ponto cal__fora-ponto--dentro" />No calendário <b>{moeda(dentro.centavos)}</b> · {dentro.quantidade} {dentro.quantidade === 1 ? 'lançamento' : 'lançamentos'} · {pct(dentro.centavos, total)}</li>
        <li data-testid="calendario-fora-total"><i className="cal__fora-ponto cal__fora-ponto--fora" />Fora do calendário <b>{moeda(fora.centavos)}</b> · {fora.quantidade} {fora.quantidade === 1 ? 'lançamento' : 'lançamentos'} · {pct(fora.centavos, total)}</li>
      </ul>
      {filtroAtivo ? (
        <p className="bc__nota" data-testid="calendario-reconciliacao">Filtro ativo: os valores acima são só do recorte escolhido. Sem filtro, os dois lados somam as Despesas por categoria.</p>
      ) : (
        <p className="bc__nota" data-testid="calendario-reconciliacao">
          No calendário {moeda(dentro.centavos)} + fora {moeda(fora.centavos)} = <strong>{moeda(dados.totalConsumoCentavos)}</strong> em “Despesas por categoria”
          {dentro.centavos + fora.centavos === dados.totalConsumoCentavos ? ' ✓' : ' — não fecha: nada foi estimado'}.
        </p>
      )}
      {fora.motivos.map((m) => {
        const r = ROTULO_MOTIVO_FORA[m.motivo]
        return (
          <details key={m.motivo} className="cal__motivo" data-testid={`calendario-fora-${m.motivo}`}>
            <summary>
              <span className="cal__motivo-tit">{r.titulo}</span>
              <span className="cal__motivo-num">{m.quantidade} {m.quantidade === 1 ? 'lançamento' : 'lançamentos'} · <b>{moeda(m.centavos)}</b> · {pct(m.centavos, fora.centavos)} do fora</span>
            </summary>
            <p className="bc__nota">{r.explicacao}</p>
            {agruparForaPorFonteCategoria(m.itens).map((g) => (
              <div key={g.fonte} className="cal__fonte" data-testid={`calendario-fora-${m.motivo}-fonte`}>
                <h5>{g.fonte} <small>{g.quantidade} · {moeda(g.centavos)}</small></h5>
                {g.categorias.map((c) => (
                  <details key={c.categoria} className="cal__categoria">
                    <summary>{c.categoria} <small>{c.quantidade} · {moeda(c.centavos)}</small></summary>
                    <ul className="cal__itens">
                      {c.itens.map((i, k) => (
                        <li key={k}>
                          <span>{i.descricao}<small>data no documento: {formatarDataExibicao(i.dataDocumento)}{i.subcategoria ? ` · ${i.subcategoria}` : ''}</small></span>
                          <b>{moeda(i.centavos)}</b>
                        </li>
                      ))}
                    </ul>
                  </details>
                ))}
              </div>
            ))}
          </details>
        )
      })}
    </section>
  )
}
