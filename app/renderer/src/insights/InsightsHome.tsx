import { useEffect, useMemo, useState } from 'react'
import type { EvolucaoPatrimonialIpc, FinanceiroMensalIpc, PeriodoIpc, RendasRecebidasMensalIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { formatarMesAno } from '../format'
import { useValoresOcultos } from '../privacidade'
import { useIrParaInsight } from './destino'
import { FaixaInsights } from './FaixaInsights'
import { selecionarInsightsHome, type Leitura } from './selecionar-home'

const chave = (p: PeriodoIpc) => `${p.ano}-${p.mes}`
type PorMes<T> = { chave: string; valor: Leitura<T> }

/**
 * Faixa "Em movimento" da Home, para o MÊS ESCOLHIDO no gráfico de Fluxo: trocar o mês no gráfico refaz os destaques. O resumo mensal vem do
 * mesmo leitor (com cache) do gráfico; o saldo do patrimônio (`patrimonio.evolucao`) e os proventos (`rendasRecebidas.mensal`) são leituras próprias,
 * cada uma com a sua cobertura — falha ou ausência de uma nunca derruba as outras nem vira zero.
 */
export function InsightsHome({
  periodo,
  ler,
  decisoes,
  onNavigate
}: {
  periodo: PeriodoIpc
  ler: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc>
  decisoes: number | null
  onNavigate: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void
}) {
  const { mascarar } = useValoresOcultos()
  const k = chave(periodo)
  const [resumo, setResumo] = useState<PorMes<FinanceiroMensalIpc> | null>(null)
  const [rendas, setRendas] = useState<PorMes<RendasRecebidasMensalIpc> | null>(null)
  const [evolucao, setEvolucao] = useState<Leitura<EvolucaoPatrimonialIpc>>(null)
  const origem = useMemo(() => ({ tela: 'home' as const, periodo, rotulo: `Home · ${formatarMesAno(periodo)}` }), [periodo.ano, periodo.mes]) // eslint-disable-line react-hooks/exhaustive-deps
  const ir = useIrParaInsight(onNavigate, origem)

  useEffect(() => {
    let cancelado = false
    Promise.resolve()
      .then(() => ler(periodo))
      .then((r) => !cancelado && setResumo({ chave: k, valor: r ?? null }))
      .catch(() => !cancelado && setResumo({ chave: k, valor: 'erro' }))
    if (typeof window.aureon?.rendasRecebidas?.mensal === 'function') {
      Promise.resolve()
        .then(() => window.aureon.rendasRecebidas.mensal(periodo))
        .then((r) => !cancelado && setRendas({ chave: k, valor: r ?? null }))
        .catch(() => !cancelado && setRendas({ chave: k, valor: 'erro' }))
    }
    return () => {
      cancelado = true
    }
  }, [k, ler, periodo])

  useEffect(() => {
    if (typeof window.aureon?.patrimonio?.evolucao !== 'function') return undefined
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon.patrimonio.evolucao())
      .then((e) => !cancelado && setEvolucao(e ?? null))
      .catch(() => !cancelado && setEvolucao('erro'))
    return () => {
      cancelado = true
    }
  }, [])

  const selecao = useMemo(
    () =>
      selecionarInsightsHome({
        periodo,
        // Leitura de OUTRO mês (troca em voo) nunca aparece sob o mês novo.
        resumo: resumo && resumo.chave === k ? resumo.valor : null,
        evolucao,
        rendas: rendas && rendas.chave === k ? rendas.valor : null,
        decisoes,
        mascarar
      }),
    [periodo, k, resumo, evolucao, rendas, decisoes, mascarar]
  )

  return <FaixaInsights titulo="Em movimento" escopo={`${formatarMesAno(periodo)} · mês escolhido no Fluxo`} selecao={selecao} chave={k} aoAbrir={ir} testId="insights-home" estilo="marquee" />
}
