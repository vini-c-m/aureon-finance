import { SecaoRecolhivel } from './SecaoRecolhivel'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PeriodoIpc, PosicaoIpc, TaxonomiaEntradaIpc, VisaoPatrimonialIpc } from '../../../application/ipc-contract'
import { ClassificacaoEditor } from '../classificacao/ClassificacaoEditor'
import { ClassificacaoPatrimonialEditor } from './ClassificacaoPatrimonialEditor'
import { PatrimonioInformado, CompetenciaPendente, ComposicaoPatrimonio, HeroPatrimonio } from './PatrimonioInformado'
import { CompetenciasDeclaradas } from './CompetenciasDeclaradas'
import { VinculoTitularidade } from './VinculoTitularidade'
import { BensManuais } from './BensManuais'
import { FontesSeparadas } from './FontesSeparadas'
import { CoberturaBtg } from './CoberturaBtg'
import { ProvaClassificacao } from './ProvaClassificacao'
import { Carteiras } from './Carteiras'
import { EvolucaoPatrimonio, GraficoEvolucao, ResumoAnualPatrimonio, useEvolucaoPatrimonio } from './EvolucaoPatrimonio'
import { DeclaracaoAtivo } from './DeclaracaoAtivo'
import { chaveAtivoDeclarado, escopoAtivoDeclarado, useCarteiras } from './useCarteiras'
import { useResumoCarteira } from './useResumoCarteira'
import { ResultadoRealizado } from './ResultadoRealizado'
import { MeusProventos } from './MeusProventos'
import { ProventosAReceber } from './ProventosAReceber'
import { RendimentosPorAno } from './RendimentosPorAno'
import { formatarMesAno, formatarMoedaExibicao, formatarQuantidadeComUnidade } from '../format'
import { useValoresOcultos } from '../privacidade'
import { Pendencias } from '../pendencias/Pendencias'
import type { ItemDonut } from '../charts/DonutComposicao'
import { usePatrimonio } from './PatrimonioContexto'
import { mesmoRotulo, rotulosDistintos } from '../../../domain/grafias-equivalentes'
import { FaixaPatrimonio, SemanticaDoMes } from './FaixaPatrimonio'
import { DetalheComposicao } from './DetalheComposicao'
import { InsightsPatrimonio } from '../insights/InsightsPatrimonio'
import { GradePatrimonio } from '../painel/PainelPatrimonio'
import { Selo } from '../comunicacao/Selo'
import { Explicacao } from '../comunicacao/Explicacao'
import { LeituraIndisponivel } from '../comunicacao/LeituraIndisponivel'
import { ROTULO_TODOS_OS_TITULARES } from './rotulos'

type Estado = 'carregando' | 'dados' | 'erro'

/** Rótulo da categoria de uma posição, igual ao da fatia correspondente da Composição (categoria · subcategoria; sem classificação = rótulo fixo). */
function rotuloComposicao(p: PosicaoIpc): string {
  if (p.categoria === null) return CATEGORIA_PATRIMONIAL_NAO_IDENTIFICADA
  return p.subcategoria ? `${p.categoria} · ${p.subcategoria}` : p.categoria
}
const SEM_TITULAR = '__sem_titular__'
const MES_CURTO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
/** Mês imediatamente anterior, em forma curta (a variação do saldo só existe contra ele — regra `mes-anterior-ausente` da Evolução). */
const mesAnteriorCurto = (p: PeriodoIpc) => (p.mes === 1 ? `dez/${p.ano - 1}` : `${MES_CURTO[p.mes - 2]}/${p.ano}`)
/** Mesmas cores das linhas da Evolução: a contagem por fonte se liga ao gráfico sem legenda. */
const COR_FONTE_KPI: Record<string, string> = { Ativos: '#009966', XP: '#5b8def', BTG: '#e0a43a' }

const CAMPOS_EDITAVEIS = ['carteira'] as const
const VISAO_CONSOLIDADO: VisaoPatrimonialIpc = { tipo: 'consolidado' }

/**
 * Rótulo único para posição sem `classeAtivo` comprovado (hoje, BTG — sem
 * essa evidência no documento). Ausência de classe é informação legítima —
 * nunca pode desaparecer nem ser inferida; por isso é uma classe explícita.
 */
export const CLASSE_NAO_IDENTIFICADA = 'Sem classe identificada'

/**
 * Rótulo para posição sem Categoria/Subcategoria patrimonial comprovada
 * (Fase 4 — taxonomia patrimonial). Texto fixo
 * aprovado — nunca inferido pelo nome do ativo, nunca "Sem categoria"
 * (que já tem outro significado em Despesas/Movimentações). Exportada
 * porque Home e Patrimônio usam o MESMO rótulo para o mesmo conceito.
 */
export const CATEGORIA_PATRIMONIAL_NAO_IDENTIFICADA = 'Sem classificação identificada'

/**
 * Patrimônio — a tela responde, nesta ordem: (1) qual patrimônio o Aureon pode apresentar com segurança e de onde
 * vem (a leitura autorizada pelo contrato: fonte "Ativos"), (2) como está composto, (3) quais são as posições, (4) que outras
 * fontes existem — separadas, nunca somadas — e (5) as leituras financeiras relacionadas (Resultado Realizado e Proventos,
 * que são leituras próprias e não compõem o patrimônio).
 *
 * Posição e Receita continuam fontes semanticamente separadas (PosicaoObservada / ReceitaInvestimento confirmadas), nunca
 * somadas/fundidas. `PosicaoIpc` unifica BTG (ação) e XP (fundo) — campos exclusivos de um formato ficam `null` no outro.
 * A SOMA das posições exibidas não é patrimônio consolidado: aparece rebaixada, no módulo de Posições, rotulada como tal.
 * Nenhuma evolução patrimonial é apresentada: não existe contrato temporal seguro para o total da fonte "Ativos".
 *
 * `posicao.titular` só existe quando o PRÓPRIO documento prova quem é o titular (hoje, só XP). O recorte por titular é
 * construído SÓ com titulares realmente observados, e uma posição sem titular provado NUNCA aparece sob um nome específico,
 * só em Consolidado. O mesmo recorte (data-base + titular) orienta o patrimônio informado e a lista de posições.
 */
/** Patrimônio: pendências de investimentos, vigência e fluxos BTG, JCP, competência e liquidação — as mesmas seções e fontes de Pendências, no recorte de Patrimônio. */
function DecisoesPatrimonio({ versao }: { versao: number }) {
  if (typeof window.aureon?.pendencias?.resumo !== 'function') return null
  return <Pendencias key={versao} escopo="patrimonio" embutida />
}

export function Patrimonio({ onCompetenciaDeclarada, vista = 'geral' }: { onCompetenciaDeclarada?: () => void; vista?: 'geral' | 'carteira' } = {}) {
  // Dentro do grupo Patrimônio (com provedor) a tela vira Visão geral ou Carteira; sem provedor (testes de componente isolados) mantém o layout de sempre.
  const ctx = usePatrimonio()
  const jaCarregou = useRef(false)
  const [estado, setEstado] = useState<Estado>('carregando')
  const [posicoes, setPosicoes] = useState<PosicaoIpc[]>([])
  // "Posições" nunca é a soma de TODOS os snapshots já confirmados em qualquer mês — só o período mais recente com
  // competência declarada (mesma base de `mesesDisponiveis()`), somado às posições sem data de referência por natureza
  // (`periodoAno === null`, nunca inferido). Sem NENHUM período declarado ainda (`[]`), mantém o conjunto completo.
  const [periodoLocal, setPeriodoLocal] = useState<PeriodoIpc | null>(null)
  const periodoMaisRecente = ctx ? ctx.mes : periodoLocal
  const setPeriodoMaisRecente = (p: PeriodoIpc | null) => (ctx ? ctx.setMes(p) : setPeriodoLocal(p))
  const [periodos, setPeriodos] = useState<PeriodoIpc[]>([])
  const [filtroClasse, setFiltroClasse] = useState<string | null>(null)
  const [filtroInstituicao, setFiltroInstituicao] = useState<string | null>(null)
  const [somenteSemTitular, setSomenteSemTitular] = useState(false)
  const [semCompetenciaDeclarada, setSemCompetenciaDeclarada] = useState(false)
  // Taxonomia patrimonial (Fase 4) — carregada uma única vez para popular os selects de Categoria/Subcategoria da
  // classificação manual; nunca texto livre, nunca outra fonte.
  const [taxonomiaPatrimonial, setTaxonomiaPatrimonial] = useState<TaxonomiaEntradaIpc[]>([])
  const [filtroTitularLocal, setFiltroTitularLocal] = useState<string | null>(null) // null = Consolidado
  const filtroTitular = ctx ? ctx.titular : filtroTitularLocal
  const setFiltroTitular = (t: string | null) => (ctx ? ctx.setTitular(t) : setFiltroTitularLocal(t))
  // Carteira: recortes extras, pedidos por 'Ver as N na Carteira' da Composição ou escolhidos nos selects. Só filtram a exibição.
  const [filtroCategoria, setFiltroCategoria] = useState<string | null>(() => ctx?.pedidoCarteira?.categoria ?? null)
  const [filtroFonte, setFiltroFonte] = useState<'Ativos' | null>(() => ctx?.pedidoCarteira?.fonte ?? null)
  const [filtroCarteira, setFiltroCarteira] = useState<string | null>(null)
  // Busca é client-side sobre o array já carregado — nenhuma chamada nova, nenhum dado novo.
  const [buscaPosicoes, setBuscaPosicoes] = useState('')
  const [mostrarTodasPosicoes, setMostrarTodasPosicoes] = useState(false)
  // Resultado Realizado e Meus Proventos são entidades independentes de Posição: aqui só decidem o gate de "nenhum dado
  // ainda" (a tela nunca some quando só Operações Finalizadas ou só o extrato de conta foram importados). Cada seção busca
  // os próprios dados; esta consulta nunca é reaproveitada como fonte de dado.
  const [resultadoRealizadoTemVigente, setResultadoRealizadoTemVigente] = useState(false)
  const [rendasRecebidasAcessivel, setRendasRecebidasAcessivel] = useState(false)
  const { mascarar } = useValoresOcultos()
  // Declarar a competência de um documento muda os meses disponíveis e o patrimônio informado: a tela relê tudo, sem voltar a "carregando".
  const [recarga, setRecarga] = useState(0)
  // Releitura que falha depois de uma leitura válida mantém os dados na tela, declarados como não atualizados.
  const [erroAtualizacao, setErroAtualizacao] = useState(false)

  useEffect(() => {
    let cancelado = false
    if (!jaCarregou.current) setEstado('carregando')
    Promise.resolve()
      .then(() =>
        Promise.all([
          window.aureon.patrimonio.listarPosicoes(),
          // Falha ao ler os meses NUNCA vira "nenhum mês declarado" (que somaria posições de todos os meses).
          window.aureon.patrimonio.mesesDisponiveis(),
          window.aureon.resultadoRealizado.periodosDisponiveis().catch(() => ({ vigente: false, periodos: [] })),
          window.aureon.rendasRecebidas.periodosDisponiveis().catch(() => null),
          window.aureon.patrimonio.taxonomiaListar().catch(() => [])
        ])
      )
      .then(([posicoesResultado, meses, resultadoRealizado, rendasRecebidas, taxonomiaResultado]) => {
        if (cancelado) return
        setPosicoes(posicoesResultado)
        setPeriodos(meses)
        setSemCompetenciaDeclarada(meses.length === 0)
        setPeriodoLocal(meses.length > 0 ? meses[meses.length - 1]! : null)
        setResultadoRealizadoTemVigente(resultadoRealizado.vigente)
        setRendasRecebidasAcessivel(
          rendasRecebidas !== null &&
            (rendasRecebidas.coberturaBtg !== undefined || rendasRecebidas.estado === 'identidade-bloqueada' || (rendasRecebidas.estado === 'disponivel' && rendasRecebidas.periodos.length > 0))
        )
        setTaxonomiaPatrimonial(taxonomiaResultado)
        jaCarregou.current = true
        setErroAtualizacao(false)
        setEstado('dados')
      })
      .catch(() => {
        if (cancelado) return
        if (jaCarregou.current) setErroAtualizacao(true)
        else setEstado('erro')
      })
    return () => {
      cancelado = true
    }
  }, [recarga, ctx?.versao])

  const valorCentavos = (decimal: string): number => Math.round(Number(decimal) * 100)

  const posicoesDoPeriodo = useMemo(
    () =>
      semCompetenciaDeclarada || periodoMaisRecente === null
        ? posicoes
        : posicoes.filter((p) => p.aindaSemPeriodoResolvido || (p.periodoAno === periodoMaisRecente.ano && p.periodoMes === periodoMaisRecente.mes)),
    [posicoes, periodoMaisRecente, semCompetenciaDeclarada]
  )

  const titularesDistintos = useMemo(
    () => [...new Set(posicoesDoPeriodo.map((p) => p.titular).filter((t): t is string => t !== null))].sort(),
    [posicoesDoPeriodo]
  )
  const qtdSemTitular = useMemo(() => posicoesDoPeriodo.filter((p) => p.titular === null).length, [posicoesDoPeriodo])

  const posicoesFiltradas = useMemo(
    () =>
      posicoesDoPeriodo.filter(
        (p) =>
          (filtroTitular === null || p.titular === filtroTitular) &&
          (!somenteSemTitular || p.titular === null) &&
          (filtroClasse === null || (p.classeAtivo ?? CLASSE_NAO_IDENTIFICADA) === filtroClasse) &&
          (filtroInstituicao === null || (p.instituicao ?? 'Sem instituição comprovada') === filtroInstituicao) &&
          (filtroCategoria === null || mesmoRotulo(rotuloComposicao(p), filtroCategoria)) &&
          (filtroFonte === null || p.fonte === filtroFonte) &&
          (filtroCarteira === null || p.carteira === filtroCarteira)
      ),
    [posicoesDoPeriodo, filtroTitular, somenteSemTitular, filtroClasse, filtroInstituicao, filtroCategoria, filtroFonte, filtroCarteira]
  )

  const patrimonioTotalCentavos = useMemo(() => posicoesFiltradas.reduce((soma, p) => soma + valorCentavos(p.saldoBruto), 0), [posicoesFiltradas])

  // Nomes dos filtros de classe e de instituição: alternativas continuam acessíveis (saem de `posicoesDoPeriodo`); só a
  // seleção atual limita a lista. Os valores de cada posição ficam na própria lista — aqui só se escolhe o recorte.
  const nomesClasse = useMemo(() => [...new Set(posicoesDoPeriodo.map((p) => p.classeAtivo ?? CLASSE_NAO_IDENTIFICADA))].sort(), [posicoesDoPeriodo])
  const nomesCategoria = useMemo(() => rotulosDistintos(posicoesDoPeriodo.map(rotuloComposicao)), [posicoesDoPeriodo]) // Uma opção por rótulo equivalente
  const nomesCarteira = useMemo(() => [...new Set(posicoesDoPeriodo.map((p) => p.carteira).filter((c): c is string => c !== null))].sort(), [posicoesDoPeriodo])
  const nomesInstituicao = useMemo(() => [...new Set(posicoesDoPeriodo.map((p) => p.instituicao ?? 'Sem instituição comprovada'))].sort(), [posicoesDoPeriodo])
  //  (decisão de 25/11/2026): o filtro só existe quando ajuda — pelo menos uma instituição PROVADA e mais de uma opção. Com tudo "Sem instituição comprovada" (nenhum
  // documento de carteira prova a marca no conteúdo, regra F3-C) ele não oferece escolha nenhuma e só ocupa espaço.
  const filtroInstituicaoUtil = nomesInstituicao.length > 1 && nomesInstituicao.some((n) => n !== 'Sem instituição comprovada')

  // "Nunca deixe uma posição parecer um duplicado acidental": quando o mesmo ativo aparece mais de uma vez SEM titular
  // provado (hoje, BTG de arquivos diferentes), o aviso só liga com evidência real de repetição, nunca por suposição.
  const haRepeticaoSemTitular = useMemo(() => {
    const contagem = new Map<string, number>()
    for (const p of posicoesFiltradas) {
      if (p.titular !== null) continue
      const chave = p.codigoAtivo ?? p.ativo
      contagem.set(chave, (contagem.get(chave) ?? 0) + 1)
    }
    return [...contagem.values()].some((qtd) => qtd > 1)
  }, [posicoesFiltradas])

  // O recorte por titular orienta também o patrimônio informado; "sem titular" é só filtro de posições (visão consolidada).
  const visao = useMemo<VisaoPatrimonialIpc>(() => (filtroTitular !== null ? { tipo: 'titular', nome: filtroTitular } : VISAO_CONSOLIDADO), [filtroTitular])
  const carteira = useResumoCarteira(periodoMaisRecente, visao)
  // Carteiras e declarações do USUÁRIO (agrupador manual, distinto de Titular): fonte própria, nunca altera valores.
  const carteirasUsuario = useCarteiras()
  const declaracoesPorAtivo = new Map((carteirasUsuario.lista?.declaracoes ?? []).map((d) => [d.chaveAtivo, d]))

  // O pedido de filtro vindo da Composição vale uma vez: já foi lido no estado inicial.
  useEffect(() => {
    if (ctx?.pedidoCarteira) ctx.pedirCarteira(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Hero da Visão geral: a variação do saldo do mês vem do contrato da Evolução (o backend já calcula; aqui só se lê e se mostra, com o rótulo "não é rendimento").
  const estadoEvolucao = useEvolucaoPatrimonio(recarga + (ctx?.versao ?? 0), filtroTitular, Boolean(ctx && vista === 'geral'))
  const evolucaoHero = estadoEvolucao.tipo === 'pronto' ? estadoEvolucao.dados : null
  // Gaveta fechada ou decisão tomada: o resumo e os documentos sem mês são relidos, sem voltar a "carregando".
  useEffect(() => {
    if (ctx && ctx.versao > 0) {
      carteira.recarregarResumo()
      carteira.recarregarPendentes()
      carteirasUsuario.recarregar() // as carteiras editadas na gaveta chegam à lista de posições
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx?.versao])
  // Voltou da Carteira: restaura a rolagem da Visão geral (a categoria fixada já está no contexto). Tenta algumas vezes porque o conteúdo ainda está montando.
  useEffect(() => {
    if (!ctx || vista !== 'geral' || !ctx.retorno || estado !== 'dados') return
    const alvo = ctx.retorno.rolagem
    let tentativas = 0
    const t = window.setInterval(() => {
      const corpo = document.querySelector('.app-content__corpo')
      if (corpo) corpo.scrollTop = alvo
      tentativas += 1
      if (tentativas >= 8 || (corpo && Math.abs(corpo.scrollTop - alvo) < 2 && tentativas >= 2)) window.clearInterval(t)
    }, 80)
    ctx.setRetorno(null)
    return () => window.clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estado])
  // Esc solta a categoria fixada na Composição (a gaveta, quando aberta, trata o próprio Esc).
  useEffect(() => {
    if (!ctx || vista !== 'geral' || !ctx.categoriaFixada) return
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !ctx.gaveta) ctx.setCategoriaFixada(null)
    }
    window.addEventListener('keydown', aoTeclar)
    return () => window.removeEventListener('keydown', aoTeclar)
  }, [ctx, vista])

  if (estado === 'carregando') {
    return <p data-testid="patrimonio-carregando">Carregando patrimônio…</p>
  }
  if (estado === 'erro') {
    return (
      <LeituraIndisponivel
        testId="patrimonio-erro"
        testIdTentar="patrimonio-erro-tentar"
        titulo="Não foi possível carregar o patrimônio."
        naoSignifica="Isso não significa patrimônio zero nem ausência de posições"
        consequencia="Nenhum valor é apresentado até a leitura funcionar."
        onTentar={() => setRecarga((n) => n + 1)}
      />
    )
  }
  const avisoAtualizacao = erroAtualizacao && (
    <p role="alert" className="modulo__nota" data-testid="patrimonio-erro-atualizacao">
      Não foi possível atualizar o patrimônio; os dados abaixo são da última leitura e podem estar desatualizados.{' '}
      <button type="button" onClick={() => setRecarga((n) => n + 1)}>Tentar novamente</button>
    </p>
  )

  // Resultado Realizado e Meus Proventos são independentes de Posição — nunca escondem a tela inteira quando só Operações
  // Finalizadas ou só extratos de conta foram importados. As demais seções degradam para seus próprios estados vazios.
  const semDados = posicoes.length === 0 && !resultadoRealizadoTemVigente && !rendasRecebidasAcessivel

  if (semDados) {
    return (
      <>
        {avisoAtualizacao}
        <div className="estado-vazio" data-testid="patrimonio-vazio">
          <p className="estado-vazio__titulo">Nenhuma posição ou provento confirmado ainda.</p>
          <p className="estado-vazio__texto">
            Importe um extrato de investimentos (ex.: posição BTG/XP) para ver aqui suas posições e os rendimentos
            recebidos.
          </p>
        </div>
        {/* O cadastro manual não depende de documento importado: continua acessível sem nenhum dado. */}
        {ctx ? <FaixaPatrimonio /> : <DecisoesPatrimonio versao={recarga} />}
        <BensManuais />
      </>
    )
  }

  // Exploração compacta: busca é só um filtro de texto sobre o array já em memória. Com busca ativa mostra TODOS os
  // resultados; sem busca, só as top N por valor, com expansão explícita — nenhum dado desaparece.
  const LIMITE_POSICOES_COMPACTO = 8
  const termoBuscaNormalizado = buscaPosicoes.trim().toLowerCase()
  const posicoesBuscadas = termoBuscaNormalizado
    ? posicoesFiltradas.filter((p) =>
        [p.ativo, p.codigoAtivo, p.classeAtivo, p.titular, p.carteira]
          .filter((v): v is string => v !== null)
          .some((v) => v.toLowerCase().includes(termoBuscaNormalizado))
      )
    : posicoesFiltradas
  const posicoesOrdenadas = [...posicoesBuscadas].sort((a, b) => valorCentavos(b.saldoBruto) - valorCentavos(a.saldoBruto))
  const posicoesTruncadas = !termoBuscaNormalizado && !mostrarTodasPosicoes && posicoesOrdenadas.length > LIMITE_POSICOES_COMPACTO
  const posicoesParaMostrar = posicoesTruncadas ? posicoesOrdenadas.slice(0, LIMITE_POSICOES_COMPACTO) : posicoesOrdenadas

  const patrimonioBaseadoEmAtivos = carteira.resumo !== null && carteira.resumo.patrimonioTotal.disponivel

  const blocoPosicoes = (
      <section className="modulo pat-posicoes" aria-label="Posições" data-testid="patrimonio-posicoes">
          <div className="modulo__cab">
            <h2>Posições</h2>
            <span className="modulo__leg">{posicoesFiltradas.length} {posicoesFiltradas.length === 1 ? 'posição' : 'posições'} no recorte</span>
          </div>
  
          {/* A soma das posições exibidas NÃO é o patrimônio informado: fontes com escopos e datas distintos. Rebaixada e rotulada. */}
          <div className="pat-pos__resumo" data-testid="patrimonio-resumo">
            <span className="pat-pos__rotulo">Soma das posições listadas — não consolidada</span>
            <b className="pat-pos__valor" data-testid="patrimonio-valor-recorte">
              {posicoesFiltradas.length > 0 ? mascarar(formatarMoedaExibicao((patrimonioTotalCentavos / 100).toFixed(2))) : 'Sem posições no recorte'}
            </b>
            {/*  Exige "não consolidada" no rótulo e "Consolidação pendente". Sem o selo âmbar, que parecia pedir uma
                providência: a linha é neutra e diz o motivo e que não há decisão nesta soma. */}
            <span className="pat-pos__pendente-linha">
              <span className="pat-pos__motivo" data-testid="patrimonio-total-pendente">
                Consolidação pendente porque as fontes cobrem períodos ou posições diferentes. Não pede decisão sua.
              </span>
              <Explicacao rotulo="Por que a soma não é consolidada" testId="patrimonio-soma-explicacao">
                <p>Soma das posições exibidas, não patrimônio consolidado: as fontes têm cobertura ou referência temporal distintas.</p>
              </Explicacao>
            </span>
          </div>
  
          {!ctx && !semCompetenciaDeclarada && periodoMaisRecente && (
            <p className="modulo__nota" data-testid="patrimonio-posicoes-periodo">
              {formatarMesAno(periodoMaisRecente)} ({ctx ? 'data-base selecionada' : 'mês mais recente declarado'}) + posições sem data no documento (Ativos, BTG Ações/Renda Fixa).
              {ctx ? 'Posições de outros meses não aparecem aqui.' : 'Posições de meses anteriores não aparecem aqui.'}
            </p>
          )}
          {semCompetenciaDeclarada && (
            <p className="modulo__nota" data-testid="patrimonio-posicoes-sem-competencia">
              Nenhum mês declarado ainda — mostrando todas as posições confirmadas, sem recorte por mês.
            </p>
          )}
          {filtroTitular === null && qtdSemTitular > 0 && titularesDistintos.length > 0 && (
            <p className="modulo__nota" data-testid="patrimonio-titular-nao-identificado">
              {qtdSemTitular} {qtdSemTitular === 1 ? 'posição' : 'posições'} sem titular identificado no documento: {qtdSemTitular === 1 ? 'aparece' : 'aparecem'} só
              em {ROTULO_TODOS_OS_TITULARES}.
            </p>
          )}
          {haRepeticaoSemTitular && (
            <p className="modulo__nota" data-testid="patrimonio-nota-repeticao">
              Alguns ativos aparecem mais de uma vez porque vêm de documentos diferentes sem titular identificado. Não é duplicidade: cada
              linha tem os próprios números.
            </p>
          )}
  
          {!ctx && (
          <div className="pat-pos__filtros">
            <div className="pat-pos__grupo" role="group" aria-label="Filtrar por classe">
              <span className="pat-pos__grupo-rotulo">Classe</span>
              {nomesClasse.map((nome) => (
                <button type="button" key={nome} className="selecao-direta" aria-pressed={filtroClasse === nome} onClick={() => setFiltroClasse((atual) => (atual === nome ? null : nome))}>
                  {nome}
                  {filtroClasse === nome && ' ×'}
                </button>
              ))}
            </div>
            {filtroInstituicaoUtil && <div className="pat-pos__grupo" role="group" aria-label="Filtrar por instituição">
              <span className="pat-pos__grupo-rotulo">Instituição</span>
              {nomesInstituicao.map((nome) => (
                <button type="button" key={nome} className="selecao-direta" aria-pressed={filtroInstituicao === nome} onClick={() => setFiltroInstituicao((atual) => (atual === nome ? null : nome))}>
                  {nome}
                  {filtroInstituicao === nome && ' ×'}
                </button>
              ))}
            </div>}
          </div>
          )}
  
          {posicoesFiltradas.length === 0 ? (
            <p className="estado-vazio__texto" data-testid="posicoes-vazio">
              Nenhuma posição confirmada ainda.
            </p>
          ) : (
            <>
              {!ctx && posicoesFiltradas.length > LIMITE_POSICOES_COMPACTO && (
                <input
                  type="search"
                  className="patrimonio__busca"
                  placeholder={`Buscar entre ${posicoesFiltradas.length} posições — ativo, classe, titular ou carteira...`}
                  value={buscaPosicoes}
                  onChange={(evento) => setBuscaPosicoes(evento.target.value)}
                  data-testid="patrimonio-busca-posicoes"
                />
              )}
              {termoBuscaNormalizado && posicoesOrdenadas.length === 0 ? (
                <p className="estado-vazio__texto">Nenhuma posição encontrada para "{buscaPosicoes}".</p>
              ) : (
                <ul
                  className={`patrimonio__lista-compacta ${mostrarTodasPosicoes || termoBuscaNormalizado ? 'patrimonio__lista-compacta--rolavel' : ''}`}
                  data-testid="posicoes-lista"
                >
                  {posicoesParaMostrar.map((posicao) => (
                    <li className="patrimonio__linha" key={posicao.id} data-testid={`posicao-${posicao.id}`}>
                      <div className="patrimonio__linha-principal">
                        <span className="patrimonio__linha-nome">
                          {posicao.codigoAtivo && <strong>{posicao.codigoAtivo} </strong>}
                          {posicao.ativo}
                        </span>
                        <span className="patrimonio__linha-meta">
                          {posicao.quantidade !== null && <><span data-testid={`posicao-${posicao.id}-quantidade`}>{formatarQuantidadeComUnidade(posicao.quantidade)}</span><span aria-hidden="true"> • </span></>}
                          {posicao.classeAtivo && <>{posicao.classeAtivo}<span aria-hidden="true"> • </span></>}
                          <span data-testid={`posicao-${posicao.id}-categoria`}>
                            {posicao.categoria
                              ? `${posicao.categoria}${posicao.subcategoria ? ` / ${posicao.subcategoria}` : ''}`
                              : CATEGORIA_PATRIMONIAL_NAO_IDENTIFICADA}
                          </span>
                          <span aria-hidden="true"> • </span>
                          {posicao.titular && (
                            <>
                              <span data-testid={`posicao-${posicao.id}-titular`}>{posicao.titular}</span>
                              <span aria-hidden="true"> • </span>
                            </>
                          )}
                          {!posicao.titular && <><span className="pat-ausente" data-testid={`posicao-${posicao.id}-titular-ausente`}>Sem titular comprovado</span><span aria-hidden="true"> • </span></>}
                          <span className={posicao.instituicao ? undefined : 'pat-ausente'} data-testid={`posicao-${posicao.id}-instituicao`}>{posicao.instituicao ?? 'Sem instituição comprovada'}</span>
                          {posicao.carteira && <><span aria-hidden="true"> • </span><span data-testid={`posicao-${posicao.id}-carteira`}>{posicao.carteira}</span></>}
                        </span>
                      </div>
                      <span className="patrimonio__linha-valor">{mascarar(formatarMoedaExibicao(posicao.saldoBruto))}</span>
                      <div className="patrimonio__linha-acoes">
                        {carteirasUsuario.lista && (
                          <DeclaracaoAtivo
                            chaveAtivo={chaveAtivoDeclarado(posicao)}
                            rotulo={posicao.codigoAtivo ?? posicao.ativo}
                            escopo={escopoAtivoDeclarado(posicao)}
                            carteiras={carteirasUsuario.lista}
                            declaracao={declaracoesPorAtivo.get(chaveAtivoDeclarado(posicao)) ?? null}
                            onSalvo={carteirasUsuario.recarregar}
                          />
                        )}
                        <ClassificacaoPatrimonialEditor
                          entidadeDefinitivaId={posicao.id}
                          categoria={posicao.categoria}
                          subcategoria={posicao.subcategoria}
                          origem={posicao.origem}
                          aprendidaDeDecisaoAnterior={posicao.aprendidaDeDecisaoAnterior}
                          versao={posicao.versao}
                          taxonomia={taxonomiaPatrimonial}
                          onAtualizado={(novo) => {
                            setPosicoes((atual) => atual.map((item) => (item.id === posicao.id ? { ...item, ...novo } : item)))
                            carteira.recarregarResumo() // a composição por categoria acompanha a nova classificação, sem sair da tela
                          }}
                        />
                        <ClassificacaoEditor
                          entidadeDefinitivaId={posicao.id}
                          valor={posicao}
                          campos={CAMPOS_EDITAVEIS}
                          onAtualizado={(novo) => {
                            setPosicoes((atual) => atual.map((item) => (item.id === posicao.id ? { ...item, ...novo } : item)))
                            carteira.recarregarResumo()
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {posicoesTruncadas && (
                <button type="button" className="botao-link patrimonio__ver-todas" onClick={() => setMostrarTodasPosicoes(true)} data-testid="patrimonio-ver-todas-posicoes">
                  Ver todas as {posicoesOrdenadas.length} posições →
                </button>
              )}
            </>
          )}
        </section>
  )

  if (ctx) {
    const semDataBaseNoMes = periodoMaisRecente !== null && !periodos.some((p) => p.ano === periodoMaisRecente.ano && p.mes === periodoMaisRecente.mes)
    const notaSemDataBase = semDataBaseNoMes && periodoMaisRecente && (
      <LeituraIndisponivel
        papel="status"
        testId="patrimonio-sem-database"
        titulo={`Nenhum documento tem data-base em ${formatarMesAno(periodoMaisRecente).toLowerCase()}.`}
        naoSignifica="Isso não significa patrimônio zero"
        consequencia="Aparecem só as posições sem data de referência no documento."
      />
    )
    if (vista === 'carteira') {
      const chips: Array<{ chave: string; texto: string; limpar: () => void }> = []
      if (filtroCategoria) chips.push({ chave: 'categoria', texto: `Categoria: ${filtroCategoria}`, limpar: () => setFiltroCategoria(null) })
      if (filtroFonte) chips.push({ chave: 'fonte', texto: `Fonte: ${filtroFonte}`, limpar: () => setFiltroFonte(null) })
      if (filtroClasse) chips.push({ chave: 'classe', texto: `Classe: ${filtroClasse}`, limpar: () => setFiltroClasse(null) })
      if (filtroInstituicao) chips.push({ chave: 'instituicao', texto: `Instituição: ${filtroInstituicao}`, limpar: () => setFiltroInstituicao(null) })
      if (filtroCarteira) chips.push({ chave: 'carteira', texto: `Carteira: ${filtroCarteira}`, limpar: () => setFiltroCarteira(null) })
      if (somenteSemTitular) chips.push({ chave: 'semtitular', texto: 'Sem titular comprovado', limpar: () => setSomenteSemTitular(false) })
      else if (filtroTitular) chips.push({ chave: 'titular', texto: `Titular: ${filtroTitular}`, limpar: () => setFiltroTitular(null) })
      const limparTudo = () => { setFiltroTitular(null); setSomenteSemTitular(false); setFiltroClasse(null); setFiltroInstituicao(null); setFiltroCategoria(null); setFiltroFonte(null); setFiltroCarteira(null); setBuscaPosicoes('') }
      return (
        <div className="patrimonio pat pat--grupo" data-testid="patrimonio-carteira">
          <FaixaPatrimonio comVoltar>
            <SemanticaDoMes tipo="data-base" />
          </FaixaPatrimonio>
          {avisoAtualizacao}
          {notaSemDataBase}
          <section className="pat-recorte pat-recorte--barra" aria-label="Recorte da carteira" data-testid="patrimonio-recorte">
            <div className="pat-recorte__controles">
              <input type="search" className="patrimonio__busca" placeholder="Buscar na carteira…" value={buscaPosicoes} onChange={(e) => setBuscaPosicoes(e.target.value)} data-testid="patrimonio-busca-posicoes" aria-label="Buscar posições" />
              <label className="pat-filtro">
                <span>Titular</span>
                <select data-testid="patrimonio-filtro-titular" value={somenteSemTitular ? SEM_TITULAR : (filtroTitular ?? '')} onChange={(e) => { const v = e.target.value; setSomenteSemTitular(v === SEM_TITULAR); setFiltroTitular(v === '' || v === SEM_TITULAR ? null : v) }}>
                  <option value="">{ROTULO_TODOS_OS_TITULARES}</option>
                  {titularesDistintos.map((t) => <option key={t} value={t}>{t}</option>)}
                  {qtdSemTitular > 0 && <option value={SEM_TITULAR}>Sem titular comprovado ({qtdSemTitular})</option>}
                </select>
              </label>
              <label className="pat-filtro">
                <span>Categoria</span>
                <select data-testid="patrimonio-filtro-categoria" value={filtroCategoria ?? ''} onChange={(e) => setFiltroCategoria(e.target.value || null)}>
                  <option value="">Todas</option>
                  {nomesCategoria.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="pat-filtro">
                <span>Classe</span>
                <select data-testid="patrimonio-filtro-classe" value={filtroClasse ?? ''} onChange={(e) => setFiltroClasse(e.target.value || null)}>
                  <option value="">Todas</option>
                  {nomesClasse.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              {filtroInstituicaoUtil && (
                <label className="pat-filtro">
                  <span>Instituição</span>
                  <select data-testid="patrimonio-filtro-instituicao" value={filtroInstituicao ?? ''} onChange={(e) => setFiltroInstituicao(e.target.value || null)}>
                    <option value="">Todas</option>
                    {nomesInstituicao.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
              )}
              {nomesCarteira.length > 0 && (
                <label className="pat-filtro">
                  <span>Carteira</span>
                  <select data-testid="patrimonio-filtro-carteira" value={filtroCarteira ?? ''} onChange={(e) => setFiltroCarteira(e.target.value || null)}>
                    <option value="">Todas</option>
                    {nomesCarteira.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
              )}
              <button type="button" className="botao-link" data-testid="patrimonio-minhas-carteiras" onClick={() => ctx.abrirGaveta('carteiras')}>Minhas carteiras</button>
            </div>
            {chips.length > 0 && (
              <div className="pat-chips" data-testid="patrimonio-chips">
                {chips.map((c) => (
                  <button key={c.chave} type="button" className="selecao-direta" aria-pressed="true" data-testid={`patrimonio-chip-${c.chave}`} onClick={c.limpar}>{c.texto} ×</button>
                ))}
                <button type="button" className="botao-link" data-testid="patrimonio-limpar-filtros" onClick={limparTudo}>Limpar filtros</button>
              </div>
            )}
          </section>
          {blocoPosicoes}
        </div>
      )
    }
    const painel = (item: ItemDonut) => {
      const daCategoria = posicoesDoPeriodo.filter((p) => p.fonte === 'Ativos' && mesmoRotulo(rotuloComposicao(p), item.rotulo)).sort((a, b) => valorCentavos(b.saldoBruto) - valorCentavos(a.saldoBruto))
      return (
        <DetalheComposicao
          rotulo={item.rotulo}
          valorFormatado={item.valor === null ? '—' : mascarar(formatarMoedaExibicao(item.valor))}
          percentual={item.percentual === null ? null : `${item.percentual.toFixed(1).replace('.', ',')}%`}
          posicoes={daCategoria}
          mascarar={mascarar}
          onSoltar={() => ctx.setCategoriaFixada(null)}
          onVer={() => {
            const corpo = document.querySelector('.app-content__corpo')
            ctx.setRetorno({ categoria: item.rotulo, rolagem: corpo ? corpo.scrollTop : 0 })
            ctx.pedirCarteira({ categoria: item.rotulo, fonte: 'Ativos' })
            ctx.navegar('patrimonio-carteira')
          }}
        />
      )
    }
    const resumo = carteira.estado === 'dados' && periodoMaisRecente ? carteira.resumo : null
    return (
      <div className="patrimonio pat pat--grupo" data-testid="patrimonio-visao-geral">
        <FaixaPatrimonio>
          <SemanticaDoMes tipo="data-base" />
        </FaixaPatrimonio>
        {avisoAtualizacao}
        {notaSemDataBase}
        <GradePatrimonio periodo={periodoMaisRecente} titular={filtroTitular} resumo={resumo} evolucao={evolucaoHero} cartoes={{
          'patrimonio-principal': <HeroPatrimonio
          estado={carteira.estado}
          resumo={carteira.resumo}
          mascarar={mascarar}
          visaoTitular={filtroTitular}
          periodoRotulo={periodoMaisRecente ? formatarMesAno(periodoMaisRecente) : null}
          semPosicoes={posicoes.length === 0}
          titulares={
            titularesDistintos.length > 0 ? (
              <div className="patrimonio__abas pat-hero__titulares" role="group" aria-label="Titulares comprovados" data-testid="patrimonio-abas-titular">
                <button type="button" className={`aba ${filtroTitular === null ? 'aba--ativa' : ''}`} data-testid="filtro-titular-consolidado" aria-pressed={filtroTitular === null} onClick={() => setFiltroTitular(null)}>
                  {ROTULO_TODOS_OS_TITULARES}
                </button>
                {titularesDistintos.map((titular) => (
                  <button key={titular} type="button" className={`aba ${filtroTitular === titular ? 'aba--ativa' : ''}`} data-testid={`filtro-titular-${titular}`} aria-pressed={filtroTitular === titular} onClick={() => setFiltroTitular(titular)}>
                    {titular}
                  </button>
                ))}
              </div>
            ) : null
          }
          lateral={
            carteira.resumo && carteira.resumo.fontes.some((fonte) => fonte.temCobertura) ? (
              <>
              <div className="pat-kpi" data-testid="patrimonio-kpi-variacao">
                {(() => {
                  const ponto = periodoMaisRecente ? evolucaoHero?.series.find((x) => x.fonte === 'Ativos')?.pontos.find((p) => p.ano === periodoMaisRecente.ano && p.mes === periodoMaisRecente.mes) : undefined
                  // Com variação, o mês de comparação aparece explícito (a Evolução só calcula contra o mês imediatamente anterior).
                  return (
                    <>
                      <span className="pat-kpi__rot">Variação do saldo (Ativos)</span>
                      {ponto?.variacao ? (
                        <span className="pat-kpi__linha">
                          <b data-testid="patrimonio-kpi-variacao-valor">{mascarar(formatarMoedaExibicao(ponto.variacao.valor))}</b>
                          {' '}
                          <span>{mascarar(`${ponto.variacao.percentual.toFixed(1).replace('.', ',')}%`)}</span>
                          {periodoMaisRecente && <span className="pat-kpi__comparacao" data-testid="patrimonio-kpi-variacao-comparacao"> vs. {mesAnteriorCurto(periodoMaisRecente)}</span>}
                        </span>
                      ) : (
                        <span className="pat-kpi__linha" data-testid="patrimonio-kpi-variacao-vazia">—</span>
                      )}
                    </>
                  )
                })()}
                {/*  Exige o rótulo "não é rendimento": visível como selo; o porquê no ⓘ. */}
                <span className="selos-ui">
                  <Selo tipo="conceito" testId="patrimonio-kpi-variacao-nota">não é rendimento</Selo>
                  <Explicacao rotulo="Por que a variação não é rendimento">
                    <p>A variação é em relação ao mês anterior com documento e inclui aportes, resgates e proventos: mostra quanto o saldo mudou, não quanto o investimento rendeu.</p>
                  </Explicacao>
                </span>
              </div>
              <div className="pat-kpi" data-testid="patrimonio-kpi-posicoes">
                <span className="pat-kpi__rot">Posições na data-base</span>
                <span className="pat-kpi__linha pat-kpi__linha--fontes">
                  {carteira.resumo.fontes.filter((fonte) => fonte.temCobertura).map((fonte, i) => (
                    <span key={fonte.origem} className="pat-kpi__fonte" data-testid={`patrimonio-kpi-posicoes-${fonte.origem}`}>
                      <span className="pat-kpi__ponto" aria-hidden="true" style={{ background: COR_FONTE_KPI[fonte.origem] ?? 'var(--cor-texto-fraco)' }} />
                      {i > 0 && <span className="visualmente-oculto"> · </span>}
                      <b>{fonte.quantidadePosicoes}</b> {fonte.origem}
                    </span>
                  ))}
                </span>
                <span className="pat-kpi__nota">contagem por fonte · nunca somadas</span>
                <button type="button" className="botao-link" data-testid="patrimonio-kpi-ver-carteira" onClick={() => ctx.navegar('patrimonio-carteira')}>ver na Carteira →</button>
              </div>
              </>
            ) : null
          }
        />,
          'patrimonio-composicao': <ComposicaoPatrimonio
            resumo={carteira.resumo}
            mascarar={mascarar}
            fixaRotulo={ctx.categoriaFixada}
            aoAlternarRotulo={(r) => ctx.setCategoriaFixada(ctx.categoriaFixada === r ? null : r)}
            renderPainel={painel}
          />,
          evolucao: <GraficoEvolucao estado={estadoEvolucao} titular={filtroTitular} mesSelecionado={periodoMaisRecente} aoSelecionarMes={ctx.setMes} separado />,
          'resumo-anual': <ResumoAnualPatrimonio estado={estadoEvolucao} titular={filtroTitular} separado />,
          'insights-patrimonio': resumo && periodoMaisRecente && <InsightsPatrimonio periodo={periodoMaisRecente} titular={filtroTitular} resumo={resumo} evolucao={evolucaoHero} />,
          'pat-secao-fontes': carteira.estado === 'dados' && carteira.resumo && (
          <SecaoRecolhivel id="fontes" titulo="Fontes e cobertura" resumo="o que cada documento cobre">
            <FontesSeparadas resumo={carteira.resumo} mascarar={mascarar} patrimonioBaseadoEmAtivos={patrimonioBaseadoEmAtivos} />
            <CoberturaBtg cobertura={carteira.resumo.coberturaBtg} mascarar={mascarar} />
            <ProvaClassificacao prova={carteira.resumo.provaClassificacao} />
          </SecaoRecolhivel>
        ),
          'pat-secao-bens': <SecaoRecolhivel id="bens" titulo="Bens declarados" resumo="separados do patrimônio informado">
          <BensManuais />
        </SecaoRecolhivel>,
        }} />
      </div>
    )
  }

  return (
    <div className="patrimonio pat">
      {avisoAtualizacao}
      <DecisoesPatrimonio versao={recarga} />
      {/* ===== Recorte: data-base e titular — orientam o patrimônio informado e a lista de posições ===== */}
      <section className="pat-recorte" aria-label="Recorte do patrimônio">
        <div className="analise__meses" aria-label="Data-base patrimonial">
          {periodos.map((p) => (
            <button
              type="button"
              key={`${p.ano}-${p.mes}`}
              className="selecao-direta"
              aria-pressed={p.ano === periodoMaisRecente?.ano && p.mes === periodoMaisRecente?.mes}
              onClick={() => setPeriodoMaisRecente(p)}
            >
              {formatarMesAno(p)}
            </button>
          ))}
          {qtdSemTitular > 0 && (
            <button type="button" className="selecao-direta" aria-pressed={somenteSemTitular} onClick={() => { setSomenteSemTitular((atual) => !atual); setFiltroTitular(null) }}>
              Sem titular comprovado ({qtdSemTitular})
            </button>
          )}
        </div>
        <div className="pat-recorte__linha">
          {titularesDistintos.length > 0 ? (
            <div className="patrimonio__abas" role="group" aria-label="Titulares comprovados" data-testid="patrimonio-abas-titular">
              <button
                type="button"
                className={`aba ${filtroTitular === null ? 'aba--ativa' : ''}`}
                data-testid="filtro-titular-consolidado"
                aria-pressed={filtroTitular === null && !somenteSemTitular}
                onClick={() => { setFiltroTitular(null); setSomenteSemTitular(false) }}
              >
                {ROTULO_TODOS_OS_TITULARES}
              </button>
              {titularesDistintos.map((titular) => (
                <button
                  key={titular}
                  type="button"
                  className={`aba ${filtroTitular === titular ? 'aba--ativa' : ''}`}
                  data-testid={`filtro-titular-${titular}`}
                  aria-pressed={filtroTitular === titular}
                  onClick={() => { setFiltroTitular(titular); setSomenteSemTitular(false) }}
                >
                  {titular}
                </button>
              ))}
            </div>
          ) : (
            <span />
          )}
          <div className="analise__universo pat-recorte__universo" role="status" data-testid="patrimonio-universo">
            <span>
              Mostrando {somenteSemTitular ? 'sem titular comprovado' : filtroTitular ?? 'todos os titulares'} · {periodoMaisRecente ? formatarMesAno(periodoMaisRecente) : 'sem mês declarado'} ·{' '}
              {filtroClasse ?? 'todas as classes'} · {filtroInstituicao ?? 'todas as instituições'} · {posicoesFiltradas.length} posições
            </span>
            <button
              type="button"
              className="botao-link"
              onClick={() => { setFiltroTitular(null); setSomenteSemTitular(false); setFiltroClasse(null); setFiltroInstituicao(null); setPeriodoMaisRecente(periodos[periodos.length - 1] ?? null) }}
            >
              Limpar filtros
            </button>
          </div>
        </div>
      </section>

      {/* ===== 1–3. Qual patrimônio, de onde vem e como está composto ===== */}
      <PatrimonioInformado
        estado={carteira.estado}
        resumo={carteira.resumo}
        mascarar={mascarar}
        visaoTitular={filtroTitular}
        periodoRotulo={periodoMaisRecente ? formatarMesAno(periodoMaisRecente) : null}
        semPosicoes={posicoes.length === 0}
      />
      <CompetenciaPendente documentos={carteira.documentosPendentes} onDeclarado={() => { carteira.recarregarPendentes(); carteira.recarregarResumo(); setRecarga((n) => n + 1); onCompetenciaDeclarada?.() }} />

      {/* Seções de apoio recolhidas — o topo é o patrimônio identificado e o que precisa de decisão. Mesmas consultas e valores de antes. */}
      <SecaoRecolhivel id="evolucao" titulo="Evolução do patrimônio" resumo="variação de saldo por fonte e mês" montagemTardia>
        <EvolucaoPatrimonio recarga={recarga} titular={filtroTitular} />
      </SecaoRecolhivel>

      {/* ===== 4. Quais são as posições ===== */}
      <SecaoRecolhivel id="posicoes" titulo="Posições" resumo={`${posicoesFiltradas.length} ${posicoesFiltradas.length === 1 ? 'posição' : 'posições'} no recorte`}>
      {blocoPosicoes}
      </SecaoRecolhivel>

      {/* ===== 5. Outras fontes: existem, mas não fazem parte automaticamente do patrimônio informado ===== */}
      {carteira.estado === 'dados' && carteira.resumo && (
        <SecaoRecolhivel id="fontes" titulo="Fontes e cobertura" resumo="o que cada documento cobre">
          <FontesSeparadas resumo={carteira.resumo} mascarar={mascarar} patrimonioBaseadoEmAtivos={patrimonioBaseadoEmAtivos} />
          <CoberturaBtg cobertura={carteira.resumo.coberturaBtg} mascarar={mascarar} />
            <ProvaClassificacao prova={carteira.resumo.provaClassificacao} />
        </SecaoRecolhivel>
      )}

      {/* ===== 5a. Carteiras do usuário: agrupador manual de ativos (não é Titular; não altera valores) ===== */}
      <SecaoRecolhivel id="carteiras" titulo="Carteiras" resumo="seus agrupamentos de ativos">
        <Carteiras lista={carteirasUsuario.lista} erro={carteirasUsuario.erro} onAlterado={carteirasUsuario.recarregar} />
      </SecaoRecolhivel>

      {/* ===== 5b. Bens declarados manualmente: fonte SEPARADA (nunca somada ao patrimônio informado) ===== */}
      <SecaoRecolhivel id="bens" titulo="Bens declarados" resumo="separados do patrimônio identificado">
        <BensManuais />
      </SecaoRecolhivel>

      {/* Mês e titular dos documentos: correções e vínculos feitos por você. */}
      <SecaoRecolhivel id="meses" titulo="Mês e titular dos documentos" resumo="o que você declarou">
        <CompetenciasDeclaradas recarga={recarga} onAlterado={() => { carteira.recarregarPendentes(); carteira.recarregarResumo(); setRecarga((n) => n + 1); onCompetenciaDeclarada?.() }} />
        <VinculoTitularidade recarga={recarga} onAlterado={() => { carteira.recarregarResumo(); setRecarga((n) => n + 1) }} />
      </SecaoRecolhivel>

      {/* ===== 6. Leituras financeiras relacionadas: próprias (também resumidas em Performance), nunca somadas ao patrimônio ===== */}
      <SecaoRecolhivel id="rendimentos" titulo="Proventos, rendimentos e resultado" resumo="leituras próprias, nunca somadas ao patrimônio">
      <section className="pat-leituras" aria-label="Leituras financeiras relacionadas">
        <div className="pat-leituras__cab">
          <h2>Leituras financeiras relacionadas</h2>
          <p className="modulo__nota">
            Resultado realizado e proventos recebidos são leituras financeiras próprias (resumidas em Performance): não compõem o patrimônio informado nem se
            somam a ele.
          </p>
        </div>
        <ResultadoRealizado />
        <MeusProventos />
        <ProventosAReceber />
        <RendimentosPorAno recarga={recarga} />
      </section>
      </SecaoRecolhivel>
    </div>
  )
}
