import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { EvolucaoPatrimonialIpc, FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import type { DecisoesPendentes } from '../home/useDecisoesPendentes'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { formatarMesAno } from '../format'
import { useIrParaInsight } from '../insights/destino'
import { useValoresOcultos } from '../privacidade'
import { GradeCartoes } from '../painel-layout/GradeCartoes'
import { CATALOGO_HOME } from '../painel-layout/catalogo'
import { coberturaDosMeses } from './cobertura'
import { CartaoCoberturaMovimentacoes, CartaoRadar, CartaoTendencias } from './CartoesPainel'
import { montarRadar } from './radar'
import { CalendarioGastos } from '../calendario/CalendarioGastos'
import { FluxoDoDinheiro } from '../fluxo/FluxoDoDinheiro'
import { CartaoRetrospectiva } from '../retrospectiva/Retrospectiva'
import { estadoMensal } from '../financeiro/leituras-mensais'
import { serieResultado, serieSaldoAtivos } from './tendencias'
import { useLeiturasMensais } from './useLeiturasMensais'
import type { CardPanorama } from './preferenciasPanorama'
import './panorama-configuravel.css'

interface Props {
  periodo: PeriodoIpc | null
  meses: PeriodoIpc[]
  ler: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc>
  onNavigate: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void
  /** Número de movimentações "A classificar" (não é decisão); `null` = não há. */
  aClassificar: number | null
  cardsOcultos: readonly CardPanorama[]
  decisoes: DecisoesPendentes
  cartoes: Record<string, ReactNode>
}

function useEvolucao(ativo: boolean): EvolucaoPatrimonialIpc | null | 'erro' {
  const [e, setE] = useState<EvolucaoPatrimonialIpc | null | 'erro'>(null)
  useEffect(() => {
    if (!ativo || typeof window.aureon?.patrimonio?.evolucao !== 'function') return undefined
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon.patrimonio.evolucao())
      .then((r) => !cancelado && setE(r ?? null))
      .catch(() => !cancelado && setE('erro'))
    return () => {
      cancelado = true
    }
  }, [ativo])
  return e
}

function useDadosHome({ periodo, meses, ler, onNavigate }: Pick<Props, 'periodo' | 'meses' | 'ler' | 'onNavigate'>) {
  const { mascarar } = useValoresOcultos()
  const leituras = useLeiturasMensais(meses, periodo, ler, 5)
  const evolucao = useEvolucao(periodo !== null)
  const origem = useMemo(() => ({ tela: 'home' as const, periodo, rotulo: periodo ? `Home · ${formatarMesAno(periodo)}` : 'Home' }), [periodo])
  const ir = useIrParaInsight(onNavigate, origem)
  const resumo = leituras && leituras[leituras.length - 1]!.resumo !== 'erro' ? (leituras[leituras.length - 1]!.resumo as FinanceiroMensalIpc) : null
  const cobertura = useMemo(() => (leituras ? coberturaDosMeses(leituras) : null), [leituras])
  const resultado = useMemo(() => (leituras ? serieResultado(leituras) : null), [leituras])
  const saldo = useMemo(() => (periodo && evolucao && evolucao !== 'erro' ? serieSaldoAtivos(evolucao, periodo, 6) : null), [evolucao, periodo])
  return { mascarar, ir, resumo, cobertura, resultado, saldo }
}

function Opcional({ id, ocultos, children }: { id: CardPanorama; ocultos?: readonly CardPanorama[]; children: ReactNode }) {
  return <div className="panorama-card" data-card-panorama={id} hidden={ocultos?.includes(id) ?? false}>{children}</div>
}

function devolverFocoAoPanorama() {
  requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-testid="personalizar-panorama"]')?.focus())
}

export function PainelHome({ periodo, meses, ler, onNavigate, aClassificar, cardsOcultos, decisoes, cartoes }: Props) {
  const { mascarar, ir, resumo, cobertura, resultado, saldo } = useDadosHome({ periodo, meses, ler, onNavigate })
  const radar = useMemo(() => periodo ? montarRadar({ dominio: 'home', decisoes, periodo, resumo, aClassificar, mascarar }) : null, [decisoes, periodo, resumo, aClassificar, mascarar])
  const mesParcial = resumo ? estadoMensal(resumo) !== 'Disponível' : false
  return <GradeCartoes catalogo={CATALOGO_HOME} ocultos={cardsOcultos} devolverFoco={devolverFocoAoPanorama}
    chaveConteudo={periodo ? `${periodo.ano}-${periodo.mes}` : undefined} cartoes={{
      ...cartoes,
      radar: radar && <CartaoRadar {...radar} aoAbrir={ir} />,
      ...(periodo ? {
        retrospectiva: <Opcional id="retrospectiva" ocultos={cardsOcultos}><CartaoRetrospectiva periodo={periodo} resumo={resumo} navegar={(id) => onNavigate(id)} /></Opcional>,
        calendario: <Opcional id="calendario" ocultos={cardsOcultos}><CalendarioGastos periodo={periodo} modo="compacto" mesParcial={mesParcial} aoAbrirMes={() => ir({ tela: 'financeiro', periodo })} /></Opcional>,
        'fluxo-dinheiro': <Opcional id="fluxo-dinheiro" ocultos={cardsOcultos}><FluxoDoDinheiro periodo={periodo} modo="compacto" mesParcial={mesParcial} aoAbrirMes={() => ir({ tela: 'financeiro', periodo })} /></Opcional>,
        cobertura: <CartaoCoberturaMovimentacoes cobertura={cobertura} acao={{ rotulo: 'Ver as movimentações', aoClicar: () => ir({ tela: 'movimentacoes', periodo }) }} />,
        tendencias: <Opcional id="tendencias" ocultos={cardsOcultos}><CartaoTendencias mascarar={mascarar}
          acao={{ rotulo: 'Ver a evolução', aoClicar: () => ir({ tela: 'patrimonio', periodo, alvo: 'patrimonio-evolucao' }) }}
          series={[{ id: 'resultado', rotulo: 'Resultado do fluxo observado', serie: resultado },
            { id: 'saldo', rotulo: 'Saldo da fonte Ativos', serie: saldo, nota: 'Variação do saldo, não rentabilidade.' }]} />
        </Opcional>,
      } : {}),
    }} />
}
