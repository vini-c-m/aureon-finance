import { useEffect, useMemo, useState } from 'react'
import type { EvolucaoPatrimonialIpc, MinhaRentabilidadeIpc, PeriodoIpc, RendasRecebidasMensalIpc, ResultadoRealizadoMensalIpc, ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'
import { formatarMesAno } from '../format'
import { usePatrimonio } from '../patrimonio/PatrimonioContexto'
import { useValoresOcultos } from '../privacidade'
import { mudancasDeParticipacao } from './calculos'
import { useIrParaInsight, type Navegar } from './destino'
import { FaixaInsights } from './FaixaInsights'
import { ListaMudancas, type ItemMudanca } from './ListaMudancas'
import { selecionarInsightsPatrimonio } from './selecionar-patrimonio'
import type { Leitura } from './selecionar-home'
import { textoPercentualUmaCasa, textoPontosPercentuais } from './calculos'
import { ROTULO_TODOS_OS_TITULARES } from '../patrimonio/rotulos'

const semNavegar: Navegar = () => undefined
const chave = (p: PeriodoIpc) => `${p.ano}-${p.mes}`
type PorMes<T> = { chave: string; valor: Leitura<T> }

/**
 * Faixa "Destaques do patrimônio" da Visão geral. Recebe do contêiner da tela o que ele já leu (resumo da carteira do mês/visão e a evolução) e lê, por
 * mês, rentabilidade (Fundos BTG), proventos e resultado realizado. Cada fonte vale por si: BTG com cobertura parcial só afeta o que depende dele.
 */
export function InsightsPatrimonio({
  periodo,
  titular,
  resumo,
  evolucao
}: {
  periodo: PeriodoIpc
  titular: string | null
  resumo: ResumoCarteiraMensalIpc | null
  evolucao: EvolucaoPatrimonialIpc | null
}) {
  const ctx = usePatrimonio()
  const { mascarar } = useValoresOcultos()
  const k = chave(periodo)
  const [rentabilidade, setRentabilidade] = useState<Leitura<MinhaRentabilidadeIpc>>(null)
  const [rendas, setRendas] = useState<PorMes<RendasRecebidasMensalIpc> | null>(null)
  const [realizado, setRealizado] = useState<PorMes<ResultadoRealizadoMensalIpc> | null>(null)
  const origem = useMemo(() => ({ tela: 'patrimonio' as const, periodo, rotulo: `Patrimônio · ${formatarMesAno(periodo)}` }), [periodo.ano, periodo.mes]) // eslint-disable-line react-hooks/exhaustive-deps
  const ir = useIrParaInsight(ctx?.navegar ?? semNavegar, origem)
  const consolidado = titular === null

  useEffect(() => {
    if (!consolidado || typeof window.aureon?.performance?.minhaRentabilidade !== 'function') return undefined
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon.performance.minhaRentabilidade())
      .then((r) => !cancelado && setRentabilidade(r ?? null))
      .catch(() => !cancelado && setRentabilidade('erro'))
    return () => {
      cancelado = true
    }
  }, [consolidado, ctx?.versao])

  useEffect(() => {
    if (!consolidado) return undefined
    let cancelado = false
    if (typeof window.aureon?.rendasRecebidas?.mensal === 'function') {
      Promise.resolve()
        .then(() => window.aureon.rendasRecebidas.mensal(periodo))
        .then((r) => !cancelado && setRendas({ chave: k, valor: r ?? null }))
        .catch(() => !cancelado && setRendas({ chave: k, valor: 'erro' }))
    }
    if (typeof window.aureon?.resultadoRealizado?.mensal === 'function') {
      Promise.resolve()
        .then(() => window.aureon.resultadoRealizado.mensal(periodo))
        .then((r) => !cancelado && setRealizado({ chave: k, valor: r ?? null }))
        .catch(() => !cancelado && setRealizado({ chave: k, valor: 'erro' }))
    }
    return () => {
      cancelado = true
    }
  }, [consolidado, k, periodo, ctx?.versao])

  const selecao = useMemo(
    () =>
      selecionarInsightsPatrimonio({
        periodo,
        titular,
        resumo,
        evolucao,
        rentabilidade: consolidado ? rentabilidade : null,
        rendas: consolidado && rendas && rendas.chave === k ? rendas.valor : null,
        realizado: consolidado && realizado && realizado.chave === k ? realizado.valor : null,
        mascarar
      }),
    [periodo, titular, resumo, evolucao, rentabilidade, rendas, realizado, k, consolidado, mascarar]
  )

  // Lista "Mudanças de participação" (fonte Ativos, consolidado): mesma conta do cartão, em lista que entra uma vez.
  const mudancas = useMemo<ItemMudanca[]>(() => {
    if (!consolidado || !evolucao) return []
    return (mudancasDeParticipacao(evolucao, 'Ativos', periodo) ?? []).slice(0, 4).map((m) => ({
      chave: m.categoria,
      nome: m.categoria,
      sentido: m.pontos > 0 ? ('mais' as const) : ('menos' as const),
      detalhe: `${textoPercentualUmaCasa(m.anterior)} → ${textoPercentualUmaCasa(m.atual)}`,
      valor: textoPontosPercentuais(m.pontos),
      testId: `insights-patrimonio-mudanca-${m.categoria}`
    }))
  }, [consolidado, evolucao, periodo])

  return (
    <>
      <FaixaInsights titulo="Destaques do patrimônio" escopo={`${titular ?? ROTULO_TODOS_OS_TITULARES} · ${formatarMesAno(periodo)}`} selecao={selecao} chave={`${k}:${titular ?? ''}`} aoAbrir={ir} testId="insights-patrimonio" estilo="ticker" />
      {mudancas.length > 0 && (
        <section className="modulo" data-testid="insights-patrimonio-mudancas">
          <div className="modulo__cab">
            <h2>Mudanças de participação</h2>
            <span className="modulo__leg">pontos percentuais dentro da fonte Ativos · participação, não valor de mercado</span>
          </div>
          <ListaMudancas itens={mudancas} rotulo="Mudanças de participação por classe" chave={k} />
        </section>
      )}
    </>
  )
}
