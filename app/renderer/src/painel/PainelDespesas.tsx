import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { useDespesas } from '../despesas/DespesasContexto'
import { estadoMensal } from '../financeiro/leituras-mensais'
import { EVENTO_PENDENCIAS_MUDARAM, useDecisoesPendentes } from '../home/useDecisoesPendentes'
import { formatarMesAno } from '../format'
import { GradeCartoes } from '../painel-layout/GradeCartoes'
import { CATALOGO_DESPESAS_RESUMO } from '../painel-layout/catalogo'
import { useIrParaInsight, type Navegar } from '../insights/destino'
import { useValoresOcultos } from '../privacidade'
import { BentoCard } from './BentoGrid'
import { coberturaDosMeses } from './cobertura'
import { CartaoCoberturaMovimentacoes, CartaoRadar, CartaoTendencias } from './CartoesPainel'
import { mapaDespesas } from './mapa'
import { MapaConcentracao } from './MapaConcentracao'
import { CalendarioGastos } from '../calendario/CalendarioGastos'
import { FluxoDoDinheiro } from '../fluxo/FluxoDoDinheiro'
import { montarRadar } from './radar'
import { serieDespesas, serieResultado } from './tendencias'
import { useLeiturasMensais } from './useLeiturasMensais'
import { Explicacao } from '../comunicacao/Explicacao'

interface Props {
  resumo: FinanceiroMensalIpc
  meses: PeriodoIpc[]
  ler: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc>
}

export function GradeDespesas({ cartoes, complementosVisiveis = true, ...props }: Props & { cartoes: Record<string, ReactNode>; complementosVisiveis?: boolean }) {
  const d = useDadosDespesas(props)
  const [local, setLocal] = useState(0)
  useEffect(() => {
    const reler = () => setLocal((n) => n + 1)
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, reler)
    return () => window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, reler)
  }, [])
  const decisoes = useDecisoesPendentes(`painel-despesas:${d.ctx?.versao ?? 0}:${local}`)
  const radar = useMemo(() => montarRadar({ dominio: 'despesas', decisoes, periodo: d.periodo, resumo: props.resumo, mascarar: d.mascarar }), [decisoes, d.periodo, props.resumo, d.mascarar])
  const mapa = useMemo(() => mapaDespesas(props.resumo), [props.resumo])
  const mapaIndeterminado = props.resumo.vigenciaSantander.totaisSantanderIndeterminados && props.resumo.movimentacoesNosTotais === 0
  return <GradeCartoes catalogo={CATALOGO_DESPESAS_RESUMO} bloqueado={Boolean(d.ctx?.gaveta)} chaveConteudo={`${d.periodo.ano}-${d.periodo.mes}`} cartoes={{
    ...cartoes,
    ...(complementosVisiveis ? {
      radar: <CartaoRadar {...radar} aoAbrir={d.ir} />,
      'mapa-despesas': mapa && !mapaIndeterminado ? <MapaDespesas resumo={props.resumo} d={d} mapa={mapa} /> : null,
      'calendario-gastos': <CalendarioGastos periodo={d.periodo} modo="completo" versao={d.ctx?.versao ?? 0} mesParcial={estadoMensal(props.resumo) !== 'Disponível'} aoVerMovimentacoes={d.ctx ? () => d.ctx?.navegar('movimentacoes', { periodo: d.periodo }) : undefined} />,
      'fluxo-dinheiro': <FluxoDoDinheiro periodo={d.periodo} modo="completo" versao={d.ctx?.versao ?? 0} mesParcial={estadoMensal(props.resumo) !== 'Disponível'} />,
      cobertura: <CartaoCoberturaMovimentacoes cobertura={d.cobertura} acao={d.ctx ? { rotulo: 'Faturas do mês', aoClicar: () => d.ctx?.abrirGaveta('faturas') } : undefined} />,
      tendencias: <CartaoTendencias mascarar={d.mascarar} series={[
        { id: 'resultado', rotulo: 'Resultado do fluxo observado', serie: d.resultado },
        { id: 'despesas', rotulo: 'Despesas categorizadas', serie: d.despesas },
      ]} />,
    } : {}),
  }} />
}

const semNavegar: Navegar = () => undefined

/** O que Mapa, Calendário e Fluxo usam: contexto, máscara, mês e navegação (sem as leituras de meses anteriores). */
function useBaseDespesas(resumo: FinanceiroMensalIpc) {
  const ctx = useDespesas()
  const { mascarar } = useValoresOcultos()
  const periodo = resumo.periodo
  const origem = useMemo(() => ({ tela: 'financeiro' as const, periodo, rotulo: `Despesas · ${formatarMesAno(periodo)}` }), [periodo.ano, periodo.mes]) // eslint-disable-line react-hooks/exhaustive-deps
  const ir = useIrParaInsight(ctx?.navegar ?? semNavegar, origem)
  return { ctx, mascarar, periodo, ir }
}

function useDadosDespesas({ resumo, meses, ler }: Props) {
  const { ctx, mascarar, periodo, ir } = useBaseDespesas(resumo)
  const leituras = useLeiturasMensais(meses, periodo, ler, 5)
  const cobertura = useMemo(() => (leituras ? coberturaDosMeses(leituras) : null), [leituras])
  const resultado = useMemo(() => (leituras ? serieResultado(leituras) : null), [leituras])
  const despesas = useMemo(() => (leituras ? serieDespesas(leituras) : null), [leituras])
  return { ctx, mascarar, periodo, ir, cobertura, resultado, despesas }
}

/** Mapa de concentração de despesas: o mesmo consumo do donut (mês escolhido, exclusões homologadas), com subcategoria só quando a repartição fecha exatamente. */
function MapaDespesas({ resumo, d, mapa }: { resumo: FinanceiroMensalIpc; d: ReturnType<typeof useBaseDespesas>; mapa: NonNullable<ReturnType<typeof mapaDespesas>> }) {
  const parcial = estadoMensal(resumo) === 'Parcial'
  return (
    <BentoCard testId="mapa-despesas" icone="▦" nome="Mapa de concentração" descricao={`${formatarMesAno(resumo.periodo)} · área proporcional à despesa de consumo`}>
      <MapaConcentracao
        testId="mapa-despesas"
        nos={mapa.nos}
        podeFilhos={mapa.temSubcategoria}
        rotuloPai="Categoria"
        rotuloFilho="subcategoria"
        rotuloTotal="do total categorizado"
        mascarar={d.mascarar}
        aoAbrir={({ pai }) => d.ir({ tela: 'movimentacoes', periodo: d.periodo, categoria: pai.nome })}
        nota={parcial ? 'Mês parcial: valores não confirmados' : mapa.temSubcategoria ? undefined : 'só categoria (subcategoria indisponível)'}
      />
      <p className="bc__nota" style={{ position: 'relative', zIndex: 2 }}>
        Só consumo com finalidade: fatura, transferência própria e aporte ficam fora.{' '}
        <Explicacao rotulo="O que entra no mapa de concentração" testId="mapa-concentracao-explicacao">
          <p>Só consumo com finalidade. Fatura, transferência própria e aporte ficam fora, e estorno não abate categoria, como na pizza.</p>
        </Explicacao>
      </p>
    </BentoCard>
  )
}
