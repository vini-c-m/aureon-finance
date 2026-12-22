import { useEffect, useMemo, useState } from 'react'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { useDespesas } from '../despesas/DespesasContexto'
import { formatarMesAno } from '../format'
import { useValoresOcultos } from '../privacidade'
import { useIrParaInsight, type Navegar } from './destino'
import { FaixaInsights } from './FaixaInsights'
import { evidenciaDeRecorrencia, selecionarInsightsDespesas, type EvidenciaRecorrencia } from './selecionar-despesas'

const semNavegar: Navegar = () => undefined
const chave = (p: PeriodoIpc) => `${p.ano}-${p.mes}`
type Recorrencia = { chave: string; evidencia: EvidenciaRecorrencia | null; falha: boolean }

/**
 * Faixa "Destaques do mês" do Resumo de Despesas. Lê só o que a tela já leu (o resumo do mês) e, para "presentes mês a mês", os dois meses
 * disponíveis imediatamente anteriores pelo MESMO leitor com cache do Resumo — nenhuma consulta nova ao backend além dessas leituras mensais.
 */
export function InsightsDespesas({ resumo, meses, ler }: { resumo: FinanceiroMensalIpc; meses: PeriodoIpc[]; ler: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc> }) {
  const ctx = useDespesas()
  const { mascarar } = useValoresOcultos()
  const periodo = resumo.periodo
  const k = chave(periodo)
  const origem = useMemo(() => ({ tela: 'financeiro' as const, periodo, rotulo: `Despesas · ${formatarMesAno(periodo)}` }), [periodo.ano, periodo.mes]) // eslint-disable-line react-hooks/exhaustive-deps
  const ir = useIrParaInsight(ctx?.navegar ?? semNavegar, origem)
  const [recorrencia, setRecorrencia] = useState<Recorrencia | null>(null)

  const posicao = useMemo(() => {
    const ordenados = [...meses].sort((a, b) => a.ano * 12 + a.mes - (b.ano * 12 + b.mes))
    const i = ordenados.findIndex((m) => m.ano === periodo.ano && m.mes === periodo.mes)
    return i >= 2 ? [ordenados[i - 2]!, ordenados[i - 1]!] : null
  }, [meses, periodo.ano, periodo.mes])

  const liberado = (resumo.insights ?? []).length > 0 && !!resumo.gastosPorEstabelecimento
  useEffect(() => {
    if (!liberado || !posicao) return undefined
    let cancelado = false
    Promise.all(posicao.map((p) => ler(p)))
      .then((anteriores) => {
        if (cancelado) return
        const leituras = [...posicao.map((p, i) => ({ periodo: p, resumo: anteriores[i]! })), { periodo, resumo }]
        setRecorrencia({ chave: k, evidencia: evidenciaDeRecorrencia(leituras), falha: false })
      })
      .catch(() => {
        if (!cancelado) setRecorrencia({ chave: k, evidencia: null, falha: true })
      })
    return () => {
      cancelado = true
    }
  }, [liberado, posicao, k, resumo, ler, periodo])

  const atual = recorrencia && recorrencia.chave === k ? recorrencia : null
  const selecao = useMemo(
    () =>
      selecionarInsightsDespesas({
        resumo,
        recorrencia: atual?.evidencia ?? null,
        recorrenciaIndisponivel: !liberado ? null : !posicao ? 'presença mês a mês: menos de 3 meses com movimentações' : atual?.falha ? 'presença mês a mês: leitura dos meses anteriores indisponível' : null,
        mascarar
      }),
    [resumo, atual, liberado, posicao, mascarar]
  )

  return <FaixaInsights titulo="Destaques do mês" escopo={formatarMesAno(periodo)} selecao={selecao} chave={k} aoAbrir={ir} testId="insights-despesas" estilo="marquee" />
}
