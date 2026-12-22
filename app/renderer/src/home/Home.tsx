import { SaudacaoBlur } from '../animacoes/TextoAnimado'
import { AvisoRevisarDepois } from './AvisoRevisarDepois'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PeriodoIpc, ResumoCarteiraMensalIpc, ResumoHome } from '../../../application/ipc-contract'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { formatarMesAno, formatarRangePeriodo } from '../format'
import { useValoresOcultos } from '../privacidade'
import { IntegridadePromocao } from '../financeiro/IntegridadePromocao'
import { VigenciaSantanderHome } from '../financeiro/VigenciaSantander'
import { AvisoEscopoFaturas } from '../financeiro/AvisoEscopoFaturas'
import { HomePatrimonio } from './HomePatrimonio'
import { focarAlvo } from '../insights/destino'
import { HomeFluxo } from './HomeFluxo'
import { HomeComposicao } from './HomeComposicao'
import { HomeDecisoes } from './HomeDecisoes'
import { useDecisoesPendentes } from './useDecisoesPendentes'
import { criarLeitorMensal } from '../financeiro/leituras-mensais'
import { InsightsHome } from '../insights/InsightsHome'
import { PainelHome } from '../painel/PainelHome'
import { usePreferenciasPanorama } from '../painel/usePreferenciasPanorama'
import { PersonalizarPanorama } from '../painel/PersonalizarPanorama'

type Estado = 'carregando' | 'erro' | 'pronto'

/**
 * Home V3-C.1 — três contextos (Patrimônio + Evolução, Fluxo financeiro, Composição) e uma faixa de decisões.
 * Cada contexto lê o contrato real já existente; esta tela não calcula nada financeiro:
 * - patrimônio e composição: `patrimonio.resumoCarteiraMensal` (fonte "Ativos", `percentualDentroDaFonte` do backend);
 * - fluxo: `financeiro.resumoMensal` + `estadoMensal` (mesma semântica do Financeiro);
 * - decisões: os quatro contratos de Pendências (`useDecisoesPendentes`), compartilhados com o badge da sidebar.
 * Ausência ≠ zero, parcial ≠ completo, indeterminado ≠ zero: cada estado chega do DTO e é apresentado como tal.
 */
type ResumoCarteiraHome = { periodo: PeriodoIpc; resumo: ResumoCarteiraMensalIpc } | 'indisponivel' | 'erro'

function textoPatrimonioIndisponivel(resumoCarteira: ResumoCarteiraHome | null): string {
  if (resumoCarteira === null) return 'Carregando…'
  // Falha de leitura nunca vira "nenhuma posição com mês resolvido".
  if (resumoCarteira === 'erro') return 'Não foi possível carregar o patrimônio agora. Isso não significa patrimônio zero nem ausência de posições: abra Patrimônio para tentar novamente.'
  if (resumoCarteira === 'indisponivel') {
    return 'Nenhuma posição com mês resolvido ainda — patrimônio consolidado indisponível. Ver Patrimônio para posições sem data de referência.'
  }
  const motivo = resumoCarteira.resumo.patrimonioTotal.disponivel ? null : resumoCarteira.resumo.patrimonioTotal.motivo
  if (motivo === 'multiplos_snapshots_ativos_sem_data') {
    return 'Mais de um documento "Ativos" sem data de referência foi confirmado — não é possível determinar qual representa o patrimônio atual. Consolidação pendente.'
  }
  if (motivo === 'snapshots_ativos_repetidos') {
    return 'Há mais de um documento "Ativos" no mesmo mês para o mesmo titular (ou sem titular comprovado) — somá-los contaria a carteira duas vezes. Corrija o mês ou vincule cada documento ao titular em Patrimônio.'
  }
  return 'Consolidação pendente: nenhuma fonte com cobertura suficiente para um total ainda. Ver Patrimônio para os valores por fonte.'
}

export function Home({ onNavigate, periodoInicial }: { onNavigate: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void; periodoInicial?: PeriodoIpc }) {
  const panorama = usePreferenciasPanorama()
  const [estado, setEstado] = useState<Estado>('carregando')
  const [resumo, setResumo] = useState<ResumoHome | null>(null)
  const [resumoCarteira, setResumoCarteira] = useState<ResumoCarteiraHome | null>(null)
  const [mesesSerie, setMesesSerie] = useState<PeriodoIpc[]>([])
  const [erroMeses, setErroMeses] = useState(false)
  // Compras documentais sem competência mensal: ficam fora de qualquer mês do Fluxo (mesmo contrato do Financeiro) — declarado, nunca zero.
  const [comprasSemCompetencia, setComprasSemCompetencia] = useState(0)
  const [escopoAtencao, setEscopoAtencao] = useState(false)
  // Retomar o processamento pendente (aviso de cobertura) relê a Home inteira.
  const [recarga, setRecarga] = useState(0)
  const decisoes = useDecisoesPendentes()
  const { mascarar } = useValoresOcultos()
  // Aureon Insights: a faixa segue o mês escolhido no gráfico de Fluxo e usa o MESMO leitor mensal (cache) do gráfico.
  const lerMensal = useMemo(() => criarLeitorMensal((p) => window.aureon.financeiro.resumoMensal(p)), [])
  const [mesFluxo, setMesFluxo] = useState<PeriodoIpc | null>(null)
  const aoMudarMesFluxo = useCallback((p: PeriodoIpc | null) => setMesFluxo(p), [])

  useEffect(() => {
    let cancelado = false
    setEstado('carregando')
    // Meses com leitura mensal canônica (Financeiro). Falha → a Home continua; o Fluxo declara a indisponibilidade.
    void Promise.resolve()
      .then(() => window.aureon.financeiro.mesesDisponiveis())
      .then((r) => {
        if (!cancelado) {
          setMesesSerie(r.periodos)
          setErroMeses(r.c6MesesIndeterminados)
        }
      })
      .catch(() => {
        if (!cancelado) setErroMeses(true)
      })
    void Promise.resolve()
      .then(() => window.aureon.financeiro.comprasSemCompetencia())
      .then((n) => {
        if (!cancelado) setComprasSemCompetencia(n)
      })
      .catch(() => {
        /* aviso complementar: a ausência dele nunca impede a Home */
      })
    Promise.resolve()
      .then(() => window.aureon.home.resumo())
      .then((resultado) => {
        if (cancelado) return
        setResumo(resultado)
        setEstado('pronto')
      })
      .catch(() => {
        if (!cancelado) setEstado('erro')
      })
    // Base patrimonial aprovada, compartilhada com Patrimônio — nunca a lista bruta de posições sem período.
    Promise.resolve()
      .then(() => window.aureon.patrimonio.mesesDisponiveis())
      .then(async (meses) => {
        if (cancelado) return
        if (meses.length === 0) {
          setResumoCarteira('indisponivel')
          return
        }
        const periodo = meses[meses.length - 1]!
        const resultado = await window.aureon.patrimonio.resumoCarteiraMensal(periodo)
        if (!cancelado) setResumoCarteira({ periodo, resumo: resultado })
      })
      .catch(() => {
        if (!cancelado) setResumoCarteira('erro')
      })
    return () => {
      cancelado = true
    }
  }, [recarga])

  if (estado === 'carregando' || decisoes.estado === 'carregando') {
    return <p data-testid="home-carregando">Carregando…</p>
  }
  if (estado === 'erro') {
    return <p role="alert" data-testid="home-erro">Não foi possível carregar os dados deste mês. <button type="button" onClick={() => setRecarga((n) => n + 1)}>Tentar novamente</button></p>
  }
  if (!resumo) return null

  const patrimonioResolvido =
    resumoCarteira !== null && typeof resumoCarteira === 'object' && resumoCarteira.resumo.patrimonioTotal.disponivel
      ? { total: resumoCarteira.resumo.patrimonioTotal.total, fontes: resumoCarteira.resumo.fontes }
      : null
  const fonteAtivos = patrimonioResolvido?.fontes.find((f) => f.origem === 'Ativos')
  // Rotula a posição com o mês SÓ quando o backend o provou; sem prova, a Home mantém o texto histórico.
  const referenciaPatrimonio = resumoCarteira !== null && typeof resumoCarteira === 'object' && resumoCarteira.resumo.patrimonioTotal.disponivel ? resumoCarteira.resumo.patrimonioTotal.referencia : undefined
  const periodoDaReferencia = referenciaPatrimonio?.tipo === 'mes-do-documento' ? formatarMesAno(referenciaPatrimonio.periodo).toLowerCase() : null

  // Filtro de vigência ativo e o Santander ficou fora dos totais (conflito, não avaliado, sem escopo): a Home NÃO está
  // vazia — os valores estão indeterminados. Nunca "Ainda não há dados" nem zero.
  const santanderIndeterminado = resumo.vigenciaSantander.filtroAtivo && resumo.vigenciaSantander.totaisSantanderIndeterminados
  const c6IndeterminadoSemDados = resumo.competenciaC6Indeterminada && resumo.movimentacoesConfirmadas === 0
  const itauIndeterminadoSemDados = resumo.itauIndeterminado && resumo.movimentacoesConfirmadas === 0
  const semDados =
    resumo.movimentacoesConfirmadas === 0 &&
    resumo.posicoesConfirmadas === 0 &&
    decisoes.total === 0 &&
    !santanderIndeterminado &&
    !resumo.competenciaC6Indeterminada &&
    !resumo.itauIndeterminado

  // Home adaptativa: "0 movimentações"/"R$ 0,00" quando um domínio inteiro nunca foi documentado NÃO é fato (ausência ≠ zero).
  const temDespesas = resumo.movimentacoesConfirmadas > 0
  const temPatrimonio = resumo.posicoesConfirmadas > 0
  const manchete =
    temDespesas && temPatrimonio
      ? 'Visão consolidada das suas finanças.'
      : temDespesas
        ? 'Visão das suas despesas.'
        : temPatrimonio
          ? 'Visão do seu patrimônio.'
          : 'Visão consolidada das suas finanças.'

  const mostrarComposicao =
    temPatrimonio && !!fonteAtivos && fonteAtivos.temCobertura && fonteAtivos.composicaoPorCategoria.length > 0 && patrimonioResolvido !== null
  const mostrarFluxo = temDespesas
  // Mês dos Insights: o do gráfico de Fluxo; sem Fluxo (só patrimônio), o mês da posição que a Home mostra.
  const insightsPeriodo = mostrarFluxo ? mesFluxo : resumoCarteira !== null && typeof resumoCarteira === 'object' ? resumoCarteira.periodo : null

  const comPainel = !semDados && !!insightsPeriodo
  const insightsEl = insightsPeriodo ? <InsightsHome periodo={insightsPeriodo} ler={lerMensal} decisoes={decisoes.estado === 'pronto' ? decisoes.total : null} onNavigate={onNavigate} /> : null
  const aClassificarPainel = temDespesas && resumo.movimentacoesSemFinalidade > 0 ? resumo.movimentacoesSemFinalidade : null
  return (
    <div className="home home3">
      <div className="home3__cab">
        <div>
          <SaudacaoBlur texto={manchete} testId="home-manchete" className="home__manchete" />
          {!semDados && (
            <p className="home3__sub" data-testid="home-periodo">
              {resumo.documentosProcessados} {resumo.documentosProcessados === 1 ? 'documento organizado' : 'documentos organizados'}
              {resumo.periodo && <> · {formatarRangePeriodo(resumo.periodo)}</>}
              {decisoes.total > 0 && (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="home3__amb"
                    data-testid="home-link-decisoes"
                    onClick={() => document.getElementById('home-decisoes')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
                  >
                    {decisoes.total} {decisoes.total === 1 ? 'decisão pendente' : 'decisões pendentes'} ↓
                  </button>
                </>
              )}
            </p>
          )}
        </div>
        <div className="home3__acoes">
          <button type="button" className="botao-primario" data-testid="home-adicionar-documentos" onClick={() => onNavigate('adicionar-documentos')}>
            + Adicionar documentos
          </button>
        </div>
      </div>

      <AvisoRevisarDepois onAbrirPendencias={() => onNavigate('pendencias')} />

      <details className="home__cobertura home3__cobertura" data-testid="home-cobertura">
        <summary>
          Cobertura dos dados ·{' '}
          {resumo.integridadePromocao.estado !== 'completa' || resumo.vigenciaSantander.totaisNaoConfirmados || resumo.competenciaC6Indeterminada || resumo.itauIndeterminado
            ? 'Totais parciais ou não confirmados — ver avisos'
            : escopoAtencao
              ? 'Cobertura exige atenção — ver avisos financeiros'
              : 'Cobertura e ressalvas — ver detalhes'}
        </summary>
        <IntegridadePromocao integridade={resumo.integridadePromocao} testId="home-integridade" onRetomado={() => setRecarga((n) => n + 1)} />
        <VigenciaSantanderHome vigencia={resumo.vigenciaSantander} testId="home-vigencia" />
        <AvisoEscopoFaturas testId="home-escopo-faturas" onAtencao={setEscopoAtencao} />
        {patrimonioResolvido && (
          <p className="home__nota" data-testid="home-cobertura-patrimonio">
            <b>Patrimônio identificado:</b> o total é o informado pela fonte "Ativos"; BTG Ações já está incluído e nunca é somado de novo. BTG Renda
            Fixa/Fundos e XP aparecem à parte em Patrimônio, e a cobertura por titular não é comprovada nesta fonte.
          </p>
        )}
        {resumo.competenciaC6Indeterminada && resumo.movimentacoesConfirmadas > 0 && (
          <p className="home__nota" data-testid="home-competencia-c6-indeterminada">
            Não foi possível ler a escolha de mês da fatura C6. Os totais de Entradas/Saídas mostrados são PARCIAIS (excluem toda compra de
            fatura C6 até a leitura funcionar de novo) — não significam ausência de compras C6.
          </p>
        )}
      </details>

      {semDados ? (
        <div className="estado-vazio" data-testid="home-vazio">
          <p className="estado-vazio__titulo">Ainda não há dados.</p>
          <p className="estado-vazio__texto" data-testid="home-primeiro-passo">
            <b>Adicione seu primeiro extrato ou fatura.</b> É o único passo: o Aureon organiza o resto sozinho.
          </p>
          <p className="estado-vazio__texto home__primeiro-uso">
            Pode ser um extrato de conta, uma fatura de cartão ou uma posição de investimentos. Se o arquivo tiver senha, o Aureon pede na hora, e só pergunta
            outra coisa quando precisar da sua decisão.
          </p>
        </div>
      ) : (
        <>
          {(santanderIndeterminado || c6IndeterminadoSemDados || itauIndeterminadoSemDados) && resumo.movimentacoesConfirmadas === 0 && (
            <div className="estado-vazio" data-testid="home-totais-indeterminados">
              <p className="estado-vazio__titulo">Entradas, Saídas e Salário estão indeterminados.</p>
              <p className="estado-vazio__texto">
                {santanderIndeterminado
                  ? resumo.vigenciaSantander.estado === 'indeterminada'
                    ? 'Não foi possível ler ou verificar os dados. Isso não significa valores iguais a zero nem ausência de dados: nenhum valor é apresentado até a leitura funcionar.'
                    : 'Há extratos Santander importados, mas o Aureon ainda não sabe qual vale. Isso não significa valores iguais a zero: nenhum valor é apresentado até a versão em uso ser definida em Pendências.'
                  : itauIndeterminadoSemDados
                    ? 'Não foi possível verificar a versão em uso das faturas Itaú. Isso não significa valores iguais a zero nem ausência de dados: nenhum valor é apresentado até a verificação funcionar de novo.'
                    : 'Não foi possível ler a escolha de mês da fatura C6. Isso não significa valores iguais a zero: nenhum valor é apresentado até a leitura funcionar de novo.'}
              </p>
            </div>
          )}

          <div className="home3__contextos" data-testid="home-contextos">
            <PainelHome periodo={insightsPeriodo} meses={mesesSerie} ler={lerMensal} onNavigate={onNavigate}
              aClassificar={aClassificarPainel} cardsOcultos={panorama.ocultos} decisoes={decisoes} cartoes={{
                'home-hero-patrimonio': temPatrimonio && (
                  <HomePatrimonio
                  total={patrimonioResolvido ? patrimonioResolvido.total : null}
                  quantidadePosicoes={fonteAtivos?.quantidadePosicoes ?? 0}
                  textoIndisponivel={textoPatrimonioIndisponivel(resumoCarteira)}
                  periodoRotulo={periodoDaReferencia}
                  aoVerEvolucao={referenciaPatrimonio?.tipo === 'mes-do-documento' ? () => {
                    onNavigate('patrimonio', { periodo: referenciaPatrimonio.periodo })
                    focarAlvo('patrimonio-evolucao', { noTopo: true })
                  } : undefined}
                  mascarar={mascarar}
              />
                ),
                'home-fluxo': mostrarFluxo && <HomeFluxo periodos={mesesSerie} erroMeses={erroMeses} comprasSemCompetencia={comprasSemCompetencia} movimentacoesConfirmadas={resumo.movimentacoesConfirmadas} mascarar={mascarar} ler={lerMensal} onMesChange={aoMudarMesFluxo} mesInicial={periodoInicial ?? null} />,
                'home-composicao': mostrarComposicao && patrimonioResolvido && fonteAtivos && <HomeComposicao categorias={fonteAtivos.composicaoPorCategoria} total={patrimonioResolvido.total} mascarar={mascarar} />,
                'insights-home': insightsEl,
                'home-decisoes': <HomeDecisoes decisoes={decisoes} aClassificar={temDespesas && resumo.movimentacoesSemFinalidade > 0 ? resumo.movimentacoesSemFinalidade : null} onNavigate={onNavigate} />,
              }} />
          </div>
          {comPainel && <PersonalizarPanorama {...panorama} />}
        </>
      )}
    </div>
  )
}
