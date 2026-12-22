import { useEffect, useState } from 'react'
import type { PeriodoIpc } from '../../../application/ipc-contract'
import type { FinanceiroMensalIpc } from '../../../application/ipc-contract'
import { chaveMes } from '../analise/selecoes'
import { GraficoFluxoMensal, LegendaEntradasSaidas, estadoDe, type LeituraMensal } from '../charts/GraficoFluxoMensal'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { estadoMensal } from './leituras-mensais'
import { Explicacao } from '../comunicacao/Explicacao'

const MESES_PADRAO = 12

/**
 * Fluxo mensal do Financeiro: barras agrupadas Entradas × Saídas dos últimos meses (gráfico compartilhado com a Home)
 * e, recolhida, a tabela mês a mês (equivalente acessível e Resultado por mês). Fonte única: `financeiro.resumoMensal`
 * (via `ler`, cache por visita). Indeterminado / Sem cobertura / leitura indisponível nunca viram zero nem barra.
 */
export function SerieMensal({ meses, selecionado, selecionar, ler, mascarar }: {
  meses: PeriodoIpc[]; selecionado: PeriodoIpc; selecionar: (p: PeriodoIpc) => void
  ler: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc>; mascarar: (s: string) => string
}) {
  const [todos, setTodos] = useState(false)
  const [linhas, setLinhas] = useState<Record<string, LeituraMensal>>({})
  const visiveis = todos ? meses : meses.slice(-MESES_PADRAO)
  const chave = visiveis.map(chaveMes).join(',')
  useEffect(() => {
    let cancelado = false
    setLinhas({})
    void (async () => {
      // Uma leitura de série por vez. O mês selecionado compartilha a promessa do cache.
      for (const p of visiveis) {
        if (cancelado) return
        let resultado: FinanceiroMensalIpc | 'erro'
        try { resultado = await ler(p) } catch { resultado = 'erro' }
        if (!cancelado) setLinhas((atual) => ({ ...atual, [chaveMes(p)]: resultado }))
      }
    })()
    return () => { cancelado = true }
  }, [chave, ler])

  function valor(r: LeituraMensal, campo: 'entradasValor' | 'saidasValor' | 'resultadoValor') {
    if (!r) return 'Carregando…'
    if (r === 'erro') return 'Leitura indisponível'
    if (estadoMensal(r) === 'Indeterminado') return 'Indeterminado — não é zero'
    if (estadoMensal(r) === 'Sem cobertura') return 'Sem cobertura'
    return mascarar(formatarMoedaExibicao(r.fluxo[campo]))
  }
  // "Disponível" é o estado padrão: a coluna só aparece quando algum mês tem estado a comunicar (parcial, indeterminado…).
  const mostrarEstado = visiveis.some((p) => estadoDe(linhas[chaveMes(p)]) !== 'Disponível')

  return (
    <section className="modulo serie-mensal" aria-label="Fluxo mensal" data-testid="financeiro-serie-mensal">
      <div className="modulo__cab">
        <h2>Fluxo mensal</h2>
        <LegendaEntradasSaidas />
      </div>
      <p className="modulo__nota" data-testid="serie-mensal-nota">
        <strong>O que entrou e saiu</strong> em cada mês, sem transferências entre suas contas, pagamentos de fatura e investimentos já reconhecidos.{' '}
        Nem toda entrada é receita.{' '}
        {visiveis.some((p) => estadoDe(linhas[chaveMes(p)]) === 'Parcial') && <>Mês <b className="serie-mensal__parcial">parcial</b>: valores ainda não confirmados.{' '}</>}
        <Explicacao rotulo="Como ler o fluxo mensal" testId="serie-mensal-explicacao">
          <p>Créditos e débitos de terceiros entram sem prova de que sejam receita ou despesa: é o fluxo de caixa observado, não é lucro. Saídas não são só despesas classificadas.</p>
          <p>Um mês sem a marca “parcial” também pode ter documento faltando: dados disponíveis não significam cobertura documental completa.</p>
        </Explicacao>
      </p>
      <GraficoFluxoMensal
        periodos={visiveis}
        periodosContexto={meses}
        leituras={linhas}
        ativo={chaveMes(selecionado)}
        aoSelecionar={selecionar}
        mascarar={mascarar}
        idMes={(c) => `financeiro-grafico-mes-${c}`}
        alturaBase={216}
      />
      <details className="serie-mensal__tabela" data-testid="financeiro-serie-tabela">
        <summary>Ver tabela mês a mês</summary>
        <div className="tabela-editorial__scroll">
          <table className="tabela-editorial">
            <caption>Mês a mês · Entradas e Saídas observadas</caption>
            <thead><tr><th>Mês</th><th>Entradas</th><th>Saídas</th><th>Resultado</th>{mostrarEstado && <th>Estado</th>}</tr></thead>
            <tbody>
              {visiveis.map((p) => {
                const r = linhas[chaveMes(p)]
                const estado = estadoDe(r)
                return (
                  <tr key={chaveMes(p)}>
                    <th scope="row"><button type="button" className="selecao-direta" aria-pressed={chaveMes(p) === chaveMes(selecionado)} onClick={() => selecionar(p)}>{formatarMesAno(p)}</button></th>
                    {estado === 'Indeterminado' ? <td colSpan={3}>Indeterminado — não é zero</td> : <><td>{valor(r, 'entradasValor')}</td><td>{valor(r, 'saidasValor')}</td><td>{valor(r, 'resultadoValor')}</td></>}
                    {mostrarEstado && <td data-estado={estado}>{estado}</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </details>
      {!todos && meses.length > MESES_PADRAO && <button type="button" className="botao-link" onClick={() => setTodos(true)}>Ver todos os {meses.length} meses disponíveis</button>}
    </section>
  )
}
