import { ValorContagemMoeda } from '../animacoes/ValorContagem'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FinanceiroMensalIpc, MovimentacaoIpc, PeriodoIpc, VigenciaSantanderHomeIpc } from '../../../application/ipc-contract'
import { VigenciaSantanderMovimentacoes } from '../financeiro/VigenciaSantander'
import { AvisoEscopoFaturas } from '../financeiro/AvisoEscopoFaturas'
import { ClassificacaoEditor, ROTULO_TIPO_ECONOMICO, type AcaoAvisoAprendizado } from '../classificacao/ClassificacaoEditor'
import { useDespesas } from '../despesas/DespesasContexto'
import { FaixaDespesas } from '../despesas/FaixaDespesas'
import { QualidadeDoMes } from '../financeiro/QualidadeDoMes'
import { AvisosDoMes } from '../financeiro/AvisosDoMes'
import { MovimentacoesManuais } from '../financeiro/MovimentacoesManuais'
import { ehEstrutural, estaClassificada, semFinalidade, temCategoria } from './classificacao-lista'
import { explicarAClassificar } from './explicacao-a-classificar'
import { formatarDataExibicao, formatarMesAno, formatarMoedaExibicao } from '../format'
import { COR_NEUTRA_COMPOSICAO, PALETA_COMPOSICAO, type ItemDonut } from '../charts/DonutComposicao'
import { paraCentavos } from '../charts/tema'
import { useValoresOcultos } from '../privacidade'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'
import { noIntervalo, selecionarMes, type IntervaloMeses } from '../analise/selecoes'
import { useLarguraConteudo } from '../painel/useLarguraConteudo'
import { Explicacao } from '../comunicacao/Explicacao'

/** Abaixo desta largura de conteúdo os controles do recorte não cabem numa linha: os secundários vão para "Mais filtros". */
const LARGURA_FILTROS_EM_UMA_LINHA = 1340
const SEM_CATEGORIA = '__sem_categoria__'
const SEM_INSTITUICAO = '__sem_instituicao__'
/** D11 (b): a instituição PROVADA no documento; sem ela, o rótulo do FORMATO, sempre marcado como tal ("Extrato BB (pelo formato)"). */
export const nomeInstituicao = (item: Pick<MovimentacaoIpc, 'instituicao' | 'instituicaoFormato'>): string | null =>
  item.instituicao ?? (item.instituicaoFormato ? `${item.instituicaoFormato} (pelo formato)` : null)

/** Leitura do estado de vigência que falhou: nunca vira "sem problema" (só o texto de indeterminada é exibido). */
const VIGENCIA_NAO_VERIFICADA: VigenciaSantanderHomeIpc = {
  estado: 'indeterminada',
  extratos: 0,
  vigentes: 0,
  naoVigentes: 0,
  emConflito: 0,
  naoAvaliados: 0,
  decisoesForaDaVigencia: 0,
  correcoesNaoReconhecidas: 0,
  filtroAtivo: false,
  totaisIncluemDocumentosNaoVigentes: false,
  totaisSantanderIndeterminados: false,
  totaisNaoConfirmados: true
}

type Estado = 'carregando' | 'vazio' | 'dados' | 'erro'
const CAMPOS_EDITAVEIS = ['tipoEconomico', 'categoria', 'subcategoria'] as const

/**
 * "Classificadas"/"A classificar" (ajuste de semântica): "classificada"
 * significa finalidade explicada — Categoria/Subcategoria OU Tipo
 * Econômico presentes — nunca só Categoria. Reaproveita EXATAMENTE
 * `apresentacaoAusente`, já calculado pelo backend com essa mesma regra
 * (F3, `app/domain/apresentacao-movimentacao.ts`): `null` quando pelo
 * menos um dos dois existe. Zero lógica financeira nova no frontend — só
 * lê o campo que a Camada de Consultas já resolveu. Assim, um PIX próprio
 * classificado como TransferenciaInterna (sem Categoria) sai de "A
 * classificar" e entra em "Classificadas", mesma regra de PagamentoFatura/
 * Estorno. Nunca uma nova Pendência, nunca decisão financeira nova.
 */
type FiltroPrincipal = 'todas' | 'com-categoria' | 'estruturais' | 'a-classificar' | 'sem-finalidade'
const TODAS = '__todas__'

/**
 * Quick filters de "A classificar" por motivo (correção pós-demo — reduz a
 * sensação de "142 falhas" quando muito do que resta é dado estruturalmente
 * organizado cuja finalidade simplesmente não dá para inferir). Reaproveita
 * EXATAMENTE `apresentacaoAusente.meio`, já derivado pelo backend — nunca
 * reimplementa a derivação de meio no frontend. "outros" agrupa TED e meio
 * não identificado (a lista de quick filters pedida é só PIX/Boleto/
 * Cartão/Outros, nunca uma nova inferência financeira).
 */
type FiltroMeio = 'todos' | 'pix' | 'boleto' | 'cartao' | 'outros'

function motivoAClassificar(item: MovimentacaoIpc): FiltroMeio {
  const meio = item.apresentacaoAusente?.meio ?? (semFinalidade(item) ? 'pix' : null)
  if (meio === 'pix' || meio === 'boleto' || meio === 'cartao') return meio
  return 'outros'
}

/**
 * Correção de consistência pós-Fase 2: Entradas/Saídas vêm do contrato canônico de fluxo financeiro — pagamento de
 * fatura, transferência entre contas próprias, estorno e aporte/resgate NUNCA entram aqui;
 * créditos de fatura sem direção confirmada também não (ambíguos, nunca R$0,00). Tooltip
 * discreta (nativa, sem poluir o layout) nos rótulos dos cards.
 */
const ROTULO_FLUXO_OBSERVADO =
  'Fluxo observado nos documentos, sem pagamentos de fatura, transferências entre contas próprias e aportes/resgates. Estornos contam como Entrada.'

/**
 * Dashboard V2 (rodada exclusiva de UX/UI) — três agregações client-side,
 * todas derivadas de campos JÁ RESOLVIDOS pelo backend (categoria,
 * tipoEconomico, `fluxoFinanceiro` — contrato canônico, `app/domain/fluxo-
 * financeiro.ts` — valor, data) — nunca uma interpretação financeira nova,
 * só reagrupamento do mesmo dado já confiável, agora reativo aos filtros
 * globais (instituição/direção) que também afetam a lista. Espelha
 * EXATAMENTE a mesma regra de `app/application/home.ts` (Saída pelo
 * contrato canônico + Categoria + sem Tipo Econômico incompatível para
 * "despesas por categoria"; qualquer Tipo Econômico presente vira "outras
 * movimentações financeiras") — só recalculada aqui porque o `resumo` do
 * backend é sempre sobre TODAS as movimentações, nunca sobre um
 * subconjunto filtrado. Correção de consistência pós-Fase 2
 * : usava
 * `direcaoObservada` (sinal cru) até aqui — uma compra de fatura de cartão
 * categorizada nunca entrava em "despesas por categoria" por causa do
 * mesmo bug já corrigido na Home.
 */
function calcularDistribuicoes(itens: readonly MovimentacaoIpc[]) {
  const porCategoria = new Map<string, { quantidade: number; centavos: number }>()
  const porTipoEconomico = new Map<string, { quantidade: number; centavos: number }>()
  for (const item of itens) {
    const centavos = Math.abs(paraCentavos(item.valor))
    // PIX/TED sem finalidade: a categoria de apresentação ("PIX e TED Enviados") nunca é despesa de consumo (continua nos totais de entradas/saídas).
    if (semFinalidade(item) && item.fluxoFinanceiro.tipo !== 'excluido') continue
    // Mesmo critério de `destinoNaDistribuicao` (domain/fluxo-financeiro.ts), sobre o fluxo canônico já pronto do
    // backend: só `excluido` é "outra movimentação"; `saida` com Categoria e sem Tipo (ou `Despesa` explícito) é
    // "por categoria"; `Receita` explícita nunca é despesa nem "outra".
    if (item.fluxoFinanceiro.tipo === 'excluido' && item.tipoEconomico !== null) {
      const atual = porTipoEconomico.get(item.tipoEconomico) ?? { quantidade: 0, centavos: 0 }
      atual.quantidade += 1
      atual.centavos += centavos
      porTipoEconomico.set(item.tipoEconomico, atual)
    } else if (
      item.fluxoFinanceiro.tipo === 'saida' &&
      item.categoria !== null &&
      (item.tipoEconomico === null || item.tipoEconomico === 'Despesa')
    ) {
      const atual = porCategoria.get(item.categoria) ?? { quantidade: 0, centavos: 0 }
      atual.quantidade += 1
      atual.centavos += centavos
      porCategoria.set(item.categoria, atual)
    }
  }
  const categorias = [...porCategoria.entries()].map(([categoria, v]) => ({ categoria, ...v })).sort((a, b) => b.centavos - a.centavos)
  const outras = [...porTipoEconomico.entries()].map(([tipoEconomico, v]) => ({ tipoEconomico, ...v })).sort((a, b) => b.centavos - a.centavos)
  return { categorias, outras }
}


/**
 * Movimentações (F3-A, redesenhada como Dashboard V2) — UI funcional, fonte
 * exclusiva: Transacao confirmada. Nunca mostra Proposta/item pendente
 * como se fosse movimentação definitiva. Toda a interpretação de texto
 * (direção/meio, apresentação quando sem finalidade) já vem resolvida do
 * backend (`apresentacaoAusente`) — esta tela só compõe a UI, nunca decide
 * Categoria/Tipo Econômico a partir do texto observado.
 *
 * `periodoInicial`/`categoriaInicial` (Fase 2 — drill-down a partir de
 * Financeiro): mesmo `Periodo` (Fase 1, contexto de consulta) que o
 * Financeiro já recebeu do backend, só repassado — esta tela nunca decide
 * nem recalcula qual mês é esse. O filtro de mês aparece como chip
 * removível; removê-lo volta
 * à consulta sem filtro de período, igual ao comportamento anterior a esta
 * fase.
 */
export function Movimentacoes({ periodoInicial, categoriaInicial, buscaInicial }: { periodoInicial?: PeriodoIpc; categoriaInicial?: string; buscaInicial?: string } = {}) {
  const [estado, setEstado] = useState<Estado>('carregando')
  // Falha de leitura nunca vira 'vazio'; nova tentativa relê a lista inteira.
  const [tentativaLista, setTentativaLista] = useState(0)
  const [itens, setItens] = useState<MovimentacaoIpc[]>([])
  const [erroSincronizacao, setErroSincronizacao] = useState(false)
  const geracaoLista = useRef(0)
  const telaAtiva = useRef(true)
  useEffect(() => {
    telaAtiva.current = true
    return () => { telaAtiva.current = false; geracaoLista.current++ }
  }, [])
  const [avisoClassificacao, setAvisoClassificacao] = useState<{ id: number; texto: string; acao?: AcaoAvisoAprendizado } | null>(null)
  const geracaoClassificacao = useRef(0)
  useEffect(() => () => { geracaoClassificacao.current++ }, [])
  function iniciarOperacaoClassificacao() {
    const geracao = ++geracaoClassificacao.current
    return () => geracaoClassificacao.current === geracao
  }
  // Mês compartilhado com o Resumo do mês (contexto de Despesas): um único mês para as duas abas. Sem contexto (componente isolado) vale o comportamento de sempre.
  const ctx = useDespesas()
  const mesCtx = ctx?.mes ?? null
  const mesInicial = periodoInicial ?? mesCtx ?? undefined
  const [filtroPeriodo, setFiltroPeriodo] = useState<PeriodoIpc | null>(periodoInicial ?? null)
  const [intervalo, setIntervalo] = useState<IntervaloMeses | null>(mesInicial ? { inicio: mesInicial, fim: mesInicial } : null)
  const recorteEscolhido = useRef(false)
  const [recorteInicializado, setRecorteInicializado] = useState(mesInicial !== undefined)
  const [intervaloAberto, setIntervaloAberto] = useState(false)
  const [maisFiltros, setMaisFiltros] = useState(false)
  // Sem medida (nula ou zero: contêiner ainda sem tamanho) vale o layout completo, com todos os controles à mostra.
  const { largura: larguraDoConteudo } = useLarguraConteudo()
  const filtrosCompactos = Boolean(larguraDoConteudo) && larguraDoConteudo! < LARGURA_FILTROS_EM_UMA_LINHA
  const [mesesAutorizados, setMesesAutorizados] = useState<PeriodoIpc[]>([])
  const [mesesIndisponiveis, setMesesIndisponiveis] = useState(false)
  const [erroMeses, setErroMeses] = useState(false)
  const [lendoMeses, setLendoMeses] = useState(true)
  const [tentativaMeses, setTentativaMeses] = useState(0)
  const [idsMensais, setIdsMensais] = useState<Set<number>>(new Set())
  const [intervaloLido, setIntervaloLido] = useState<string | null>(null)
  const [atualizandoRecorte, setAtualizandoRecorte] = useState(false)
  const [erroRecorte, setErroRecorte] = useState(false)
  const [tentativaRecorte, setTentativaRecorte] = useState(0)
  const chaveIntervalo = intervalo ? `${intervalo.inicio.ano}-${intervalo.inicio.mes}:${intervalo.fim.ano}-${intervalo.fim.mes}` : null
  const lerMes = useMemo(() => {
    const cache = new Map<string, Promise<MovimentacaoIpc[]>>()
    return (p: PeriodoIpc) => {
      const chave = `${p.ano}-${p.mes}`
      if (!cache.has(chave)) cache.set(chave, Promise.resolve().then(() => window.aureon.movimentacoes.listar(p)).catch((erro: unknown) => { cache.delete(chave); throw erro }))
      return cache.get(chave)!
    }
  }, [itens, tentativaRecorte])
  const [vigenciaSantander, setVigenciaSantander] = useState<VigenciaSantanderHomeIpc | null>(null)
  const [competenciaC6Indeterminada, setCompetenciaC6Indeterminada] = useState(false)
  // O resumo do MESMO mês do grupo traz os avisos de cobertura que o Resumo mostra; 'erro' = não pôde ser lido (vira aviso, nunca "sem avisos").
  const [resumoDoMes, setResumoDoMes] = useState<FinanceiroMensalIpc | 'erro' | null>(null)

  const [filtroPrincipal, setFiltroPrincipal] = useState<FiltroPrincipal>('todas')
  const [busca, setBusca] = useState(buscaInicial ?? '')
  // A busca também casa a contraparte (complemento do PIX/TED) e o nome do documento — feita no processo principal, que devolve só os ids
  const [idsBusca, setIdsBusca] = useState<Set<number> | null>(null)
  useEffect(() => {
    const termo = busca.trim()
    const buscar = window.aureon?.movimentacoes?.buscar
    if (termo === '' || typeof buscar !== 'function') { setIdsBusca(null); return undefined }
    let vivo = true
    const t = window.setTimeout(() => {
      Promise.resolve(buscar({ termo })).then((ids) => { if (vivo) setIdsBusca(new Set(Array.isArray(ids) ? ids : [])) }, () => { if (vivo) setIdsBusca(null) })
    }, 200)
    return () => { vivo = false; window.clearTimeout(t) }
  }, [busca])
  const [filtroDirecao, setFiltroDirecao] = useState<'todas' | 'entrada' | 'saida'>('todas')
  const [filtroInstituicao, setFiltroInstituicao] = useState(TODAS)
  // Filtro pelo final do cartão (só os finais que as faturas imprimem)
  const [filtroCartao, setFiltroCartao] = useState(TODAS)
  const [filtroCategoria, setFiltroCategoria] = useState(categoriaInicial ?? TODAS)
  const [filtroMeio, setFiltroMeio] = useState<FiltroMeio>('todos')
  // Exploração compacta (V3 — mesmo padrão de Patrimônio.tsx): nunca esconde dado, só controla
  // quanto aparece de uma vez sem pedir. Reseta ao trocar de aba/filtro para nunca deixar uma
  // expansão "grudada" quando o usuário já mudou de contexto.
  const [mostrarTodas, setMostrarTodas] = useState(false)
  const { mascarar } = useValoresOcultos()

  // Trocar o mês na barra de abas move o recorte desta lista; um intervalo que termina nesse mês (escolhido aqui) é preservado.
  useEffect(() => {
    if (!mesCtx) return
    setIntervalo((atual) => (atual && atual.fim.ano === mesCtx.ano && atual.fim.mes === mesCtx.mes ? atual : { inicio: mesCtx, fim: mesCtx }))
    setRecorteInicializado(true)
  }, [mesCtx?.ano, mesCtx?.mes]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sub-aba pedida de fora ("N a classificar →", pílulas da faixa): consumida uma vez.
  const subPedida = ctx?.subPedida ?? null
  const pedirSub = ctx?.pedirSub
  useEffect(() => {
    if (!subPedida) return
    setFiltroPrincipal(subPedida === 'todas' ? 'todas' : subPedida)
    pedirSub?.(null)
  }, [subPedida, pedirSub])

  useEffect(() => {
    setMostrarTodas(false)
  }, [filtroPrincipal, busca, filtroCategoria, filtroMeio, filtroDirecao, filtroInstituicao, filtroPeriodo, chaveIntervalo])

  useEffect(() => {
    if (!intervalo || estado === 'carregando' || estado === 'erro') return
    let cancelado = false
    setErroRecorte(false)
    // Mantém a identidade das linhas no mesmo período; os totais ficam ocultos durante a leitura.
    setAtualizandoRecorte(true)
    void (async () => {
      const ids = new Set<number>()
      try {
        // A API mensal é a prova de elegibilidade. Nunca substituí-la pela data da compra.
        for (let ordinal = intervalo.inicio.ano * 12 + intervalo.inicio.mes - 1; ordinal <= intervalo.fim.ano * 12 + intervalo.fim.mes - 1; ordinal++) {
          if (cancelado) return
          const linhas = await lerMes({ ano: Math.floor(ordinal / 12), mes: ordinal % 12 + 1 })
          for (const linha of linhas) ids.add(linha.id)
        }
        if (!cancelado) { setIdsMensais(ids); setIntervaloLido(chaveIntervalo); setAtualizandoRecorte(false) }
      } catch { if (!cancelado) { setErroRecorte(true); setAtualizandoRecorte(false) } }
    })()
    return () => { cancelado = true }
  }, [chaveIntervalo, lerMes, estado])

  // Com o contexto de Despesas os meses são lidos UMA vez pelo provedor (uma falha vira o mesmo aviso aqui, nunca "sem movimentações").
  const ctxMeses = ctx?.meses
  const ctxLidos = ctx?.mesesLidos
  const ctxErro = ctx?.mesesErro
  const ctxC6 = ctx?.c6MesesIndeterminados
  useEffect(() => {
    if (!ctx) return
    setErroMeses(ctx.mesesErro)
    setLendoMeses(!ctx.mesesLidos)
    if (ctx.mesesLidos) {
      setMesesAutorizados(ctx.meses)
      setMesesIndisponiveis(ctx.c6MesesIndeterminados)
      if (!ctx.mesesErro) setRecorteInicializado(true)
    }
  }, [ctxMeses, ctxLidos, ctxErro, ctxC6]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (ctx) return
    let cancelado = false
    setErroMeses(false)
    setLendoMeses(true)
    Promise.resolve().then(() => window.aureon.financeiro.mesesDisponiveis()).then(({ periodos, c6MesesIndeterminados }) => {
      if (!cancelado) {
        setMesesAutorizados(periodos); setMesesIndisponiveis(c6MesesIndeterminados)
        if (!ctx && !periodoInicial && !recorteEscolhido.current && periodos.length > 0) {
          const recente = periodos.reduce((a, b) => a.ano * 12 + a.mes > b.ano * 12 + b.mes ? a : b)
          setIntervalo({ inicio: recente, fim: recente })
        }
        setRecorteInicializado(true)
        setLendoMeses(false)
      }
    }).catch(() => { if (!cancelado) { setErroMeses(true); setLendoMeses(false) } })
    return () => { cancelado = true }
  }, [tentativaMeses, periodoInicial, ctx !== null]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelado = false
    setEstado('carregando')
    const leitura = ++geracaoLista.current
    Promise.resolve()
      .then(() => window.aureon.movimentacoes.listar())
      .then((resultado) => {
        if (cancelado || leitura !== geracaoLista.current) return
        setItens(resultado)
        setEstado(resultado.length === 0 ? 'vazio' : 'dados')
      })
      .catch(() => {
        if (!cancelado && leitura === geracaoLista.current) setEstado('erro')
      })
    // Estado de vigência Santander do mesmo recorte: é ele que impede um mês bloqueado de parecer "sem movimentações".
    Promise.resolve()
        .then(() => window.aureon.movimentacoes.vigenciaSantander?.())
      .then((resultado) => {
        if (!cancelado) setVigenciaSantander(resultado ?? null)
      })
      .catch(() => {
        if (!cancelado) setVigenciaSantander(VIGENCIA_NAO_VERIFICADA)
      })
    // Falha ao ler a decisão C6: não é específico de período — mesma leitura declarada por Home/Financeiro.
    Promise.resolve()
      .then(() => window.aureon.movimentacoes.competenciaC6Indeterminada?.())
      .then((resultado) => {
        if (!cancelado) setCompetenciaC6Indeterminada(resultado?.indeterminado ?? false)
      })
      .catch(() => {
        if (!cancelado) setCompetenciaC6Indeterminada(true)
      })
      .catch(() => {
        /* resumo é só um complemento visual — ausência dele nunca impede a lista de movimentações */
      })
    return () => {
      cancelado = true
    }
  }, [tentativaLista])

  const versaoDoGrupo = ctx?.versao ?? 0
  useEffect(() => {
    if (!mesCtx || typeof window.aureon?.financeiro?.resumoMensal !== 'function') {
      setResumoDoMes(null)
      return
    }
    let cancelado = false
    setResumoDoMes(null)
    window.aureon.financeiro
      .resumoMensal(mesCtx)
      .then((r) => {
        if (!cancelado) setResumoDoMes(r)
      })
      .catch(() => {
        if (!cancelado) setResumoDoMes('erro')
      })
    return () => {
      cancelado = true
    }
  }, [mesCtx?.ano, mesCtx?.mes, versaoDoGrupo]) // eslint-disable-line react-hooks/exhaustive-deps

  // Classificação em lote (correção pós-demo, item 10) — depois de aplicar a outras movimentações,
  // a lista precisa refletir a mudança nelas também (o editor só atualiza a SUA própria linha via
  // `onAtualizado`). Recarrega em silêncio, sem voltar ao estado "carregando" (evita piscar a tela).
  // Preserva o filtro de mês ativo (Fase 2) — nunca "vaza" para todas as movimentações ao recarregar.
  function relerListaEmSilencio() {
    const leitura = ++geracaoLista.current
    void window.aureon.movimentacoes.listar().then((resultado) => {
      if (telaAtiva.current && leitura === geracaoLista.current) { setItens(resultado); setErroSincronizacao(false) }
    }).catch(() => { if (telaAtiva.current && leitura === geracaoLista.current) setErroSincronizacao(true) })
  }
  function recarregarLista() {
    if (!telaAtiva.current) return
    ctx?.recarregar()
    avisarPendenciasMudaram()
    // Com o contexto de Despesas, a releitura vem do efeito abaixo (a versão do grupo subiu); sem ele, relê aqui.
    if (!ctx) relerListaEmSilencio()
  }
  // A versão do grupo sobe com QUALQUER decisão (inclusive na gaveta aberta sobre esta lista): linhas e totais do recorte relêem na hora, sem trocar de aba.
  const versaoListada = useRef(versaoDoGrupo)
  useEffect(() => {
    if (versaoListada.current === versaoDoGrupo) return
    versaoListada.current = versaoDoGrupo
    if (telaAtiva.current) relerListaEmSilencio()
  }, [versaoDoGrupo]) // eslint-disable-line react-hooks/exhaustive-deps

  function corresponde(item: MovimentacaoIpc, ignorar?: 'categoria' | 'instituicao' | 'periodo') {
    return (filtroDirecao === 'todas' || item.fluxoFinanceiro.tipo === filtroDirecao) &&
      (ignorar === 'instituicao' || filtroInstituicao === TODAS || (nomeInstituicao(item) ?? SEM_INSTITUICAO) === filtroInstituicao) &&
      (ignorar === 'categoria' || filtroCategoria === TODAS || (item.categoria ?? SEM_CATEGORIA) === filtroCategoria) &&
      // "Categorias do recorte" e as instituições do recorte obedecem a TODOS os filtros, inclusive o cartão (antes mostravam o mês inteiro).
      (filtroCartao === TODAS || item.cartao?.final4 === filtroCartao) &&
      (ignorar === 'periodo' || !intervalo || (intervaloLido === chaveIntervalo && idsMensais.has(item.id)))
  }
  const itensCategoria = itens.filter((i) => corresponde(i, 'categoria'))
  const itensInstituicao = itens.filter((i) => corresponde(i, 'instituicao'))
  // Categoria de RECEITA (tipo econômico Receita, do contrato) não é categoria de despesa: nunca entra nesta lista. A categoria de APRESENTAÇÃO de um PIX/TED sem finalidade
  // ("PIX e TED Enviados") também não: é o tipo de movimentação, não uma categoria de despesa.
  const categoriasDisponiveis = [...new Set(itensCategoria.filter((i) => i.tipoEconomico !== 'Receita' && !semFinalidade(i)).map((i) => i.categoria ?? SEM_CATEGORIA))].sort()
  const instituicoesDisponiveis = [...new Set(itensInstituicao.map((i) => nomeInstituicao(i) ?? SEM_INSTITUICAO))].sort()

  // Um único recorte para números, gráficos, tabelas e detalhe. Apenas filtra o DTO
  // canônico; não reinterpreta direção econômica, competência ou titularidade.
  const itensParaDashboard = useMemo(
    () =>
      itens.filter((item) => {
        // Filtro "Só entradas"/"Só saídas" (rótulo do <select>) também usa o contrato canônico —
        // nunca sinal cru — para nunca divergir do que os cards/gráficos abaixo mostram.
        if (filtroDirecao !== 'todas' && item.fluxoFinanceiro.tipo !== filtroDirecao) return false
        if (filtroInstituicao !== TODAS && (nomeInstituicao(item) ?? SEM_INSTITUICAO) !== filtroInstituicao) return false
        if (filtroCartao !== TODAS && item.cartao?.final4 !== filtroCartao) return false
        if (intervalo && (intervaloLido !== chaveIntervalo || !idsMensais.has(item.id))) return false
        if (filtroCategoria !== TODAS && (item.categoria ?? SEM_CATEGORIA) !== filtroCategoria) return false
        return true
      }),
    [itens, filtroDirecao, filtroInstituicao, filtroCartao, intervalo, filtroCategoria, intervaloLido, chaveIntervalo, idsMensais]
  )
  const finaisDisponiveis = useMemo(() => [...new Set(itens.map((i) => i.cartao?.final4).filter((f): f is string => typeof f === 'string'))].sort(), [itens])

  const contagemPorMotivo = useMemo(() => {
    const contagem: Record<FiltroMeio, number> = { todos: 0, pix: 0, boleto: 0, cartao: 0, outros: 0 }
    for (const item of itensParaDashboard) {
      if (estaClassificada(item)) continue
      contagem.todos++
      contagem[motivoAClassificar(item)]++
    }
    return contagem
  }, [itensParaDashboard])

  const { categorias: distribuicaoCategorias, outras: distribuicaoOutras } = useMemo(
    () => ({ categorias: calcularDistribuicoes(itensCategoria).categorias, outras: calcularDistribuicoes(itensParaDashboard).outras }),
    [itensCategoria, itensParaDashboard]
  )

  const entradasObservadas = useMemo(() => itensParaDashboard.filter((i) => i.fluxoFinanceiro.tipo === 'entrada'), [itensParaDashboard])
  // Os contadores das abas refletem a BUSCA (calculados depois dela)
  const buscaAtiva = busca.trim().toLowerCase()
  const itensBuscados = useMemo(
    () => (buscaAtiva === '' ? itensParaDashboard : itensParaDashboard.filter((item) => item.descricao.toLowerCase().includes(buscaAtiva) || (idsBusca?.has(item.id) ?? false))),
    [itensParaDashboard, buscaAtiva, idsBusca]
  )
  const quantidadeComCategoria = itensBuscados.filter(temCategoria).length
  const quantidadeEstruturais = itensBuscados.filter(ehEstrutural).length
  const quantidadeAClassificar = itensBuscados.filter((i) => !estaClassificada(i)).length
  const quantidadeSemFinalidade = itensBuscados.filter(semFinalidade).length
  const saidasObservadas = useMemo(() => itensParaDashboard.filter((i) => i.fluxoFinanceiro.tipo === 'saida'), [itensParaDashboard])
  const entradasCentavos = useMemo(() => entradasObservadas.reduce((soma, i) => soma + Math.abs(paraCentavos(i.valor)), 0), [entradasObservadas])
  const estornosCentavos = useMemo(() => entradasObservadas.reduce((soma, i) => soma + (i.fluxoFinanceiro.tipo === 'entrada' && i.fluxoFinanceiro.estorno ? Math.abs(paraCentavos(i.valor)) : 0), 0), [entradasObservadas])
  const saidasCentavos = useMemo(() => saidasObservadas.reduce((soma, i) => soma + Math.abs(paraCentavos(i.valor)), 0), [saidasObservadas])
  // "Categorizadas" separa a categoria real do tratamento estrutural (antes somados como "finalidade identificada")
  const categorizadas = useMemo(() => itensParaDashboard.filter(temCategoria), [itensParaDashboard])
  const estruturaisDoRecorte = useMemo(() => itensParaDashboard.filter(ehEstrutural).length, [itensParaDashboard])
  const percentualCategorizadas = itensParaDashboard.length === 0 ? 0 : Math.round((categorizadas.length / itensParaDashboard.length) * 100)
  const saidasCategorizadasCentavos = useMemo(() => categorizadas.filter((i) => i.fluxoFinanceiro.tipo === 'saida').reduce((s, i) => s + Math.abs(paraCentavos(i.valor)), 0), [categorizadas])
  const percentualValorCategorizado = saidasCentavos === 0 ? null : Math.round((saidasCategorizadasCentavos / saidasCentavos) * 100)

  function clicarCategoria(categoria: string) {
    setFiltroPrincipal('todas')
    setFiltroCategoria((atual) => atual === categoria ? TODAS : categoria)
  }

  const itensFiltrados = useMemo(() => {
    return itensBuscados.filter((item) => {
      if (filtroPrincipal === 'com-categoria' && !temCategoria(item)) return false
      if (filtroPrincipal === 'estruturais' && !ehEstrutural(item)) return false
      if (filtroPrincipal === 'a-classificar' && estaClassificada(item)) return false
      if (filtroPrincipal === 'sem-finalidade' && !semFinalidade(item)) return false
      if (filtroPrincipal === 'com-categoria' && filtroCategoria !== TODAS && item.categoria !== filtroCategoria) return false
      if (filtroPrincipal === 'a-classificar' && filtroMeio !== 'todos' && motivoAClassificar(item) !== filtroMeio) return false
      if (filtroDirecao !== 'todas' && item.fluxoFinanceiro.tipo !== filtroDirecao) return false
      if (filtroInstituicao !== TODAS && (nomeInstituicao(item) ?? SEM_INSTITUICAO) !== filtroInstituicao) return false
      return true
    })
  }, [itensBuscados, filtroPrincipal, filtroCategoria, filtroMeio, filtroDirecao, filtroInstituicao])

  const mesesSelecao = mesesAutorizados.map((mes) => ({ ...mes, chave: `${mes.ano}-${mes.mes}` }))
  const lendoRecorte = !recorteInicializado || (intervalo !== null && (atualizandoRecorte || intervaloLido !== chaveIntervalo) && !erroRecorte)
  const instituicoesDoRecorte = useMemo(() => {
    const grupos = new Map<string, { quantidade: number; entradas: number; saidas: number }>()
    for (const item of itensInstituicao) {
      if (item.fluxoFinanceiro.tipo !== 'saida' && item.fluxoFinanceiro.tipo !== 'entrada') continue
      const nome = nomeInstituicao(item) ?? SEM_INSTITUICAO
      const atual = grupos.get(nome) ?? { quantidade: 0, entradas: 0, saidas: 0 }
      atual.quantidade++
      if (item.fluxoFinanceiro.tipo === 'entrada') atual.entradas += Math.abs(paraCentavos(item.valor))
      else atual.saidas += Math.abs(paraCentavos(item.valor))
      grupos.set(nome, atual)
    }
    return grupos
  }, [itensInstituicao])

  function limparRecorte() {
    iniciarOperacaoClassificacao()
    recorteEscolhido.current = true
    setRecorteInicializado(true)
    // Dentro de Despesas o mês do cabeçalho continua valendo — o recorte volta a ele, nunca a "todos os meses" sob o cabeçalho de um mês
    // ("Todos os meses" segue em Intervalo…). Fora do grupo (sem cabeçalho de mês), limpar continua mostrando todos.
    setIntervalo(mesCtx ? { inicio: mesCtx, fim: mesCtx } : null); setFiltroPeriodo(null); setFiltroCategoria(TODAS); setFiltroInstituicao(TODAS); setFiltroCartao(TODAS)
    setFiltroDirecao('todas'); setFiltroPrincipal('todas'); setFiltroMeio('todos'); setBusca('')
  }

  // Exploração compacta (V3): nunca dezenas de cards em sequência por padrão — só as mais recentes
  // (ordem em que já chegam, mais recente primeiro, mesma ordem do backend), com expansão explícita
  // dentro de um scroll interno controlado. Busca/filtros já reduzem o conjunto antes disso.
  const LIMITE_COMPACTO = 12
  const listaTruncada = !mostrarTodas && itensFiltrados.length > LIMITE_COMPACTO
  const itensParaMostrar = listaTruncada ? itensFiltrados.slice(0, LIMITE_COMPACTO) : itensFiltrados

  if (estado === 'carregando' || (lendoMeses && tentativaMeses > 0)) {
    return <p data-testid="movimentacoes-carregando">Carregando movimentações…</p>
  }
  if (erroMeses) {
    return <p role="alert" data-testid="despesas-meses-erro">Não foi possível carregar os meses de Despesas. Os totais do recorte estão indisponíveis. <button type="button" onClick={() => (ctx ? ctx.recarregar() : setTentativaMeses((n) => n + 1))}>Tentar novamente</button></p>
  }
  if (estado === 'erro') {
    return (
      <p role="alert" data-testid="movimentacoes-erro">
        Não foi possível carregar as movimentações. Isso não significa que não existam: nenhum valor é apresentado até a leitura funcionar.{' '}
        <button type="button" data-testid="movimentacoes-erro-tentar" onClick={() => setTentativaLista((n) => n + 1)}>Tentar novamente</button>
      </p>
    )
  }
  if (estado === 'vazio') {
    const bloqueadoPorVigencia = vigenciaSantander !== null && vigenciaSantander.filtroAtivo && vigenciaSantander.totaisSantanderIndeterminados
    return (
      <div className="estado-vazio" data-testid="movimentacoes-vazio">
        {ctx && <FaixaDespesas comVoltar />}
        {vigenciaSantander && <VigenciaSantanderMovimentacoes vigencia={vigenciaSantander} testId="movimentacoes-vigencia" />}
        <AvisoEscopoFaturas testId="movimentacoes-escopo-faturas" />
        {bloqueadoPorVigencia ? (
          <p className="estado-vazio__titulo">As movimentações do Santander estão ocultas até a versão em uso ser definida.</p>
        ) : competenciaC6Indeterminada ? (
          <>
            <p className="estado-vazio__titulo" data-testid="movimentacoes-competencia-c6-indeterminada">
              Mês da fatura C6 indeterminado.
            </p>
            <p className="estado-vazio__texto">
              Não foi possível ler a escolha de mês da fatura C6. Isso não significa que o mês está vazio: toda
              compra C6 fica fora da lista até a leitura funcionar de novo.
            </p>
          </>
        ) : (
          <>
            <p className="estado-vazio__titulo">Nenhuma movimentação organizada ainda.</p>
            <p className="estado-vazio__texto">Adicione um extrato ou fatura para ver suas movimentações aqui.</p>
          </>
        )}
        {ctx && <MovimentacoesManuais periodo={mesCtx ?? mesCorrenteLocal()} mascarar={mascarar} onAlterado={() => { recarregarLista(); ctx.recarregar() }} />}
      </div>
    )
  }

  // Composição das despesas (barra de categorias + legenda interativa). Segmentos: só despesas válidas do recorte (`distribuicaoCategorias`:
  // Saída confirmada com Categoria e sem Tipo incompatível — categoria de RECEITA nunca entra). A legenda lista também as
  // categorias do recorte sem saída categorizada e "Sem categoria", explicadas, sem segmento: nunca se mente graficamente.
  // O percentual é a razão de cada categoria sobre o total categorizado EXIBIDO (apresentação do gráfico).
  const somaCategorizadaCentavos = distribuicaoCategorias.reduce((soma, c) => soma + c.centavos, 0)
  const categoriasComGasto = new Set(distribuicaoCategorias.map((c) => c.categoria))
  const ordemLegenda = [
    ...distribuicaoCategorias.map((c) => c.categoria).filter((nome) => categoriasDisponiveis.includes(nome)),
    ...categoriasDisponiveis.filter((nome) => nome !== SEM_CATEGORIA && !categoriasComGasto.has(nome)),
    ...(categoriasDisponiveis.includes(SEM_CATEGORIA) ? [SEM_CATEGORIA] : [])
  ]
  let indiceCor = 0
  const itensCategorias: ItemDonut[] = ordemLegenda.map((nome) => {
    const rotulo = nome === SEM_CATEGORIA ? 'Sem categoria' : nome
    const grupo = distribuicaoCategorias.find((c) => c.categoria === nome)
    if (grupo) {
      return {
        chave: nome,
        rotulo,
        valor: (grupo.centavos / 100).toFixed(2),
        percentual: somaCategorizadaCentavos > 0 ? (grupo.centavos / somaCategorizadaCentavos) * 100 : null,
        cor: PALETA_COMPOSICAO[indiceCor++ % PALETA_COMPOSICAO.length]!,
        arco: grupo.centavos > 0,
        detalhe: `${grupo.quantidade} ${grupo.quantidade === 1 ? 'mov.' : 'movs.'}`
      }
    }
    return {
      chave: nome,
      rotulo,
      valor: null,
      percentual: null,
      cor: COR_NEUTRA_COMPOSICAO,
      arco: false,
      etiqueta: nome === SEM_CATEGORIA ? 'Fora do subtotal categorizado' : 'Sem saídas categorizadas no recorte'
    }
  })
  const dinheiro = (centavos: number) => mascarar(formatarMoedaExibicao((centavos / 100).toFixed(2)))
  const semMovimentos = itensParaDashboard.length === 0
  const mesesNoRecorte = intervalo ? (intervalo.inicio.ano === intervalo.fim.ano && intervalo.inicio.mes === intervalo.fim.mes ? formatarMesAno(intervalo.inicio) : `${formatarMesAno(intervalo.inicio)} a ${formatarMesAno(intervalo.fim)}`) : 'Todos os meses'
  const escolherIntervalo = (novo: IntervaloMeses | null) => {
    setIntervalo(novo)
    setFiltroPeriodo(null)
    // O Resumo é mensal: segue o último mês do intervalo. Sem intervalo ("Todos os meses") o mês compartilhado não muda.
    if (novo && ctx) ctx.setMes(novo.fim)
  }
  const abrirFormularioManual = () => {
    const botao = document.querySelector<HTMLButtonElement>('[data-testid="movimentacoes-manuais-nova"]')
    botao?.scrollIntoView({ block: 'center' })
    botao?.click()
  }
  const mesDasManuais: PeriodoIpc = intervalo?.fim ?? mesCtx ?? mesCorrenteLocal()
  const sufixoSub = (n: number) => `(${n})`

  const seletorInstituicao = (
    <select className="desp-recorte__instituicao" aria-label="Instituição" data-testid="filtro-instituicao-select" value={filtroInstituicao} onChange={(e) => setFiltroInstituicao(e.target.value)}>
      <option value={TODAS}>Todas as instituições</option>
      {instituicoesDisponiveis.map((nome) => <option key={nome} value={nome}>{nome === SEM_INSTITUICAO ? 'Sem instituição comprovada' : nome}</option>)}
    </select>
  )
  const seletorCartao = finaisDisponiveis.length > 0 && (
    <select aria-label="Cartão" data-testid="filtro-cartao-select" value={filtroCartao} onChange={(e) => setFiltroCartao(e.target.value)}>
      <option value={TODAS}>Todos os cartões</option>
      {finaisDisponiveis.map((f) => <option key={f} value={f}>{`final ${f}`}</option>)}
    </select>
  )
  const botaoIntervalo = ctx && <button type="button" className="botao-link" data-testid="despesas-intervalo" aria-expanded={intervaloAberto} onClick={() => setIntervaloAberto((v) => !v)}>Intervalo…</button>
  const secundariosAbertos = maisFiltros || intervaloAberto
  const secundariosAtivos = (filtroInstituicao !== TODAS ? 1 : 0) + (filtroCartao !== TODAS ? 1 : 0)

  return (
    <div className="movimentacoes desp">
      {ctx && (
        <FaixaDespesas comVoltar>
          <QualidadeDoMes testId="movimentacoes-qualidade">
            {resumoDoMes === 'erro' && (
              <p className="home__nota" data-testid="movimentacoes-avisos-indisponiveis">
                Não foi possível verificar os avisos de cobertura deste mês. Isso não significa que os dados estejam completos.
              </p>
            )}
            {resumoDoMes && resumoDoMes !== 'erro' && (
              <AvisosDoMes resumo={resumoDoMes} prefixo="movimentacoes" mascarar={mascarar} onResolverCartoes={() => setFiltroPrincipal('todas')} onAbrirPendencias={() => ctx?.abrirGaveta('pendencias')} />
            )}
            {vigenciaSantander && <VigenciaSantanderMovimentacoes vigencia={vigenciaSantander} testId="movimentacoes-vigencia" />}
            <AvisoEscopoFaturas testId="movimentacoes-escopo-faturas" />
            {competenciaC6Indeterminada && (
              <p className="home__nota" data-testid="movimentacoes-competencia-c6-indeterminada">
                Não foi possível ler a escolha de mês da fatura C6. Esta lista está PARCIAL (exclui toda compra de
                fatura C6 até a leitura funcionar de novo) — as demais movimentações abaixo seguem confirmadas normalmente.
              </p>
            )}
          </QualidadeDoMes>
        </FaixaDespesas>
      )}
      {!ctx && vigenciaSantander && <VigenciaSantanderMovimentacoes vigencia={vigenciaSantander} testId="movimentacoes-vigencia" />}
      {!ctx && <AvisoEscopoFaturas testId="movimentacoes-escopo-faturas" />}
      {!ctx && competenciaC6Indeterminada && (
        <p className="home__nota" data-testid="movimentacoes-competencia-c6-indeterminada">
          Não foi possível ler a escolha de mês da fatura C6. Esta lista está PARCIAL (exclui toda compra de
          fatura C6 até a leitura funcionar de novo) — as demais movimentações abaixo seguem confirmadas normalmente.
        </p>
      )}

      {erroSincronizacao && <p role="alert">Não foi possível atualizar as classificações. Seus rascunhos foram preservados. <button type="button" onClick={recarregarLista}>Tentar novamente</button></p>}
      {avisoClassificacao && (
        <div role="status" aria-live="polite" data-testid={`classificacao-aprendizado-aviso-${avisoClassificacao.id}`}>
          <p>
            {avisoClassificacao.texto}
            {avisoClassificacao.acao && (
              <>
                {' '}
                <button type="button" className="botao-link" data-testid={`classificacao-voltar-a-lembrar-${avisoClassificacao.id}`} onClick={avisoClassificacao.acao.executar}>
                  {avisoClassificacao.acao.rotulo}
                </button>
              </>
            )}
          </p>
          <button type="button" className="botao-link" onClick={() => { iniciarOperacaoClassificacao(); setAvisoClassificacao(null) }}>Fechar aviso</button>
        </div>
      )}

      {/* ===== Recorte: barra (rola com a página) com busca, categoria, instituição, direção e intervalo — o que está sendo analisado ===== */}
      <section className={`desp-recorte desp-recorte--barra${filtrosCompactos ? ' desp-recorte--compacta' : ''}`} aria-label="Recorte da análise" role="search">
        <div className="desp-recorte__controles">
          <input
            type="search"
            className="movimentacoes__busca"
            placeholder="Buscar por descrição"
            aria-label="Buscar por descrição"
            data-testid="busca-descricao"
            value={busca}
            onChange={(evento) => setBusca(evento.target.value)}
          />
          <select aria-label="Categoria" data-testid="filtro-categoria-select" value={filtroCategoria} onChange={(e) => { setFiltroPrincipal('todas'); setFiltroCategoria(e.target.value) }}>
            <option value={TODAS}>Todas as categorias</option>
            {categoriasDisponiveis.map((nome) => <option key={nome} value={nome}>{nome === SEM_CATEGORIA ? 'Sem categoria' : nome}</option>)}
          </select>
          {!filtrosCompactos && seletorInstituicao}
          {!filtrosCompactos && seletorCartao}
          <div className="analise__meses" aria-label="Direção do fluxo">
            {(['todas','entrada','saida'] as const).map((d) => <button type="button" key={d} className="selecao-direta" aria-pressed={filtroDirecao === d} onClick={() => setFiltroDirecao(d)}>{d === 'todas' ? 'Entrada e saída' : d === 'saida' ? 'Saídas' : 'Entradas'}</button>)}
          </div>
          {!filtrosCompactos && botaoIntervalo}
          {filtrosCompactos && (
            <button type="button" className="botao-secundario desp-recorte__mais" data-testid="despesas-mais-filtros" aria-expanded={secundariosAbertos} onClick={() => { setMaisFiltros(!secundariosAbertos); if (secundariosAbertos) setIntervaloAberto(false) }}>
              Mais filtros{secundariosAtivos > 0 ? ` (${secundariosAtivos})` : ''} <span aria-hidden="true">{secundariosAbertos ? '▴' : '▾'}</span>
            </button>
          )}
        </div>
        {filtrosCompactos && secundariosAbertos && (
          <div className="desp-recorte__controles" role="group" aria-label="Mais filtros" data-testid="despesas-filtros-secundarios">
            {seletorInstituicao}
            {seletorCartao}
            {botaoIntervalo}
          </div>
        )}
        {(!ctx || intervaloAberto) && (
          <div className="analise__meses" aria-label="Selecionar meses" title="Um mês seleciona; outro estende o intervalo. Clique novamente no mês único para remover; após um intervalo, um clique inicia outra seleção.">
            <button type="button" className="selecao-direta" aria-pressed={recorteInicializado && intervalo === null} onClick={() => { iniciarOperacaoClassificacao(); recorteEscolhido.current = true; setRecorteInicializado(true); setIntervalo(null); setFiltroPeriodo(null) }}>Todos os meses</button>
            {mesesSelecao.map((mes) => <button type="button" key={mes.chave} className="selecao-direta" aria-pressed={intervalo !== null && noIntervalo(mes, intervalo)} onClick={() => { iniciarOperacaoClassificacao(); setRecorteInicializado(true); escolherIntervalo(selecionarMes(intervalo, mes)) }}>{formatarMesAno(mes)}</button>)}
          </div>
        )}
        {mesesIndisponiveis && <p className="home__nota" role="status">A lista de meses está indisponível ou parcial. Um mês ausente não significa ausência documental; nenhum mês é inferido pela data da compra.</p>}
        <div className="analise__universo" role="status" data-testid="despesas-universo">
          <span>Mostrando {filtroDirecao === 'saida' ? 'saídas' : filtroDirecao === 'entrada' ? 'entradas' : 'entrada e saída'}</span>
          {intervalo && <button type="button" className="selecao-direta" onClick={() => { iniciarOperacaoClassificacao(); setIntervalo(null); setFiltroPeriodo(null) }} aria-label="Remover intervalo">{formatarMesAno(intervalo.inicio)}{intervalo.inicio.ano !== intervalo.fim.ano || intervalo.inicio.mes !== intervalo.fim.mes ? ` a ${formatarMesAno(intervalo.fim)}` : ''} ×</button>}
          {filtroCategoria !== TODAS && <button type="button" className="selecao-direta" onClick={() => setFiltroCategoria(TODAS)} aria-label="Remover categoria">{filtroCategoria === SEM_CATEGORIA ? 'Sem categoria' : filtroCategoria} ×</button>}
          {filtroInstituicao !== TODAS && <button type="button" className="selecao-direta" onClick={() => setFiltroInstituicao(TODAS)} aria-label="Remover instituição">{filtroInstituicao === SEM_INSTITUICAO ? 'Sem instituição comprovada' : filtroInstituicao} ×</button>}
          {filtroCartao !== TODAS && <button type="button" className="selecao-direta" onClick={() => setFiltroCartao(TODAS)} aria-label="Remover cartão">final {filtroCartao} ×</button>}
          {/* A busca filtra só a lista e as abas; números e gráficos seguem o recorte. Com busca, o contador diz as duas coisas. */}
          <span data-testid="despesas-universo-contagem">
            {lendoRecorte
              ? 'Atualizando recorte…'
              : erroRecorte && intervalo
                ? 'Recorte indisponível — não é zero'
                : buscaAtiva !== ''
                  ? `${itensBuscados.length} de ${itensParaDashboard.length} movimentações do recorte correspondem à busca · números e gráficos mostram o recorte inteiro`
                  : `${itensParaDashboard.length} movimentações no recorte`}
          </span>
          <button type="button" className="botao-link" onClick={limparRecorte}>Limpar filtros</button>
        </div>
        {(!ctx || intervaloAberto) && <p className="home__nota">Recortes mensais usam o mês do lançamento, não a data da compra. Registros históricos podem estar fora de qualquer mês.</p>}
        {erroRecorte && intervalo && <p role="alert">Não foi possível ler o recorte; valores não são apresentados como zero. <button type="button" onClick={() => setTentativaRecorte((n) => n + 1)}>Tentar novamente</button></p>}
      </section>

      <div className="movimentacoes__recorte" hidden={erroSincronizacao || lendoRecorte || (erroRecorte && intervalo !== null)}>
      {/* Chip de mês (drill-down de fora): removível, nunca "grudado" quando o usuário quer voltar a ver todas as movimentações. */}
      {filtroPeriodo && (
        <div className="chips-ativos" data-testid="movimentacoes-chips-ativos">
          <button
            type="button"
            className="chip chip--removivel"
            data-testid="chip-periodo"
            onClick={() => { iniciarOperacaoClassificacao(); setFiltroPeriodo(null); setIntervalo(null) }}
          >
            {formatarMesAno(filtroPeriodo)} <span aria-hidden="true">×</span>
          </button>
        </div>
      )}

      {/* ===== 1. Quanto foi gasto: uma linha de resumo do recorte (o valor de Saídas lidera) ===== */}
      <section className="desp-resumo-linha" data-testid="despesas-resumo" aria-live="polite">
        <span className="desp-resumo-linha__ctx">{mesesNoRecorte} · {itensParaDashboard.length} {itensParaDashboard.length === 1 ? 'movimentação' : 'movimentações'}</span>
        <span className="desp-resumo-linha__item" title={ROTULO_FLUXO_OBSERVADO}>
          Saídas observadas{' '}
          <b className="desp-resumo-linha__valor" data-testid="despesas-kpi-saidas">{semMovimentos ? '—' : <ValorContagemMoeda decimal={(saidasCentavos / 100).toFixed(2)} texto={dinheiro(saidasCentavos)} />}</b>
          <small> · {semMovimentos ? 'sem movimentações no recorte' : `${saidasObservadas.length} ${saidasObservadas.length === 1 ? 'movimentação' : 'movimentações'}`}</small>
        </span>
        <span className="desp-resumo-linha__item" title={ROTULO_FLUXO_OBSERVADO}>
          Entradas observadas{' '}
          <b className="desp-resumo-linha__valor desp-resumo-linha__valor--entrada" data-testid="despesas-kpi-entradas">{semMovimentos ? '—' : <ValorContagemMoeda decimal={(entradasCentavos / 100).toFixed(2)} texto={dinheiro(entradasCentavos)} />}</b>
          <small> · {semMovimentos ? 'sem movimentações no recorte' : `${entradasObservadas.length} ${entradasObservadas.length === 1 ? 'movimentação' : 'movimentações'}`}</small>
          {estornosCentavos > 0 && <small data-testid="despesas-kpi-estornos"> · inclui {dinheiro(estornosCentavos)} de estornos e devoluções</small>}
        </span>
        <span className="desp-resumo-linha__item">
          Com categoria{' '}
          <b className="desp-resumo-linha__valor" data-testid="despesas-kpi-finalidade">{semMovimentos ? '—' : `${percentualCategorizadas}%`}</b>
          <small data-testid="despesas-kpi-categorizadas-detalhe">
            {' · '}{categorizadas.length} de {itensParaDashboard.length}
            {percentualValorCategorizado !== null ? ` · ${percentualValorCategorizado}% do valor das saídas` : ''}
            {estruturaisDoRecorte > 0 ? ` · ${estruturaisDoRecorte} com tratamento estrutural` : ''}
          </small>
          {quantidadeAClassificar > 0 && (
            <>
              {' · '}
              <button type="button" className="botao-link" data-testid="despesas-ver-a-classificar" onClick={() => setFiltroPrincipal('a-classificar')}>
                {quantidadeAClassificar} a classificar →
              </button>
            </>
          )}
        </span>
      </section>

      {/* ===== 2. Em quais categorias: barra compacta que filtra a lista no mesmo lugar (a pizza fica no Resumo do mês) ===== */}
      <section className="modulo desp-cat desp-cat--barra" aria-label="Categorias do recorte" data-testid="despesas-distribuicao-categorias">
        <div className="modulo__cab">
          <h2>Categorias do recorte</h2>
          <span className="modulo__leg" data-testid="despesas-categorias-centro">
            {somaCategorizadaCentavos > 0 ? `percentuais sobre o total categorizado ${dinheiro(somaCategorizadaCentavos)}` : 'sem saídas categorizadas'}
          </span>
        </div>
        {itensCategorias.length === 0 ? (
          <p className="estado-vazio__texto" data-testid="despesas-categorias-vazio">Nenhuma categoria no recorte. Isso não significa gasto igual a zero.</p>
        ) : (
          <>
            <div className={`catbar ${filtroCategoria !== TODAS ? 'catbar--dim' : ''}`} role="group" aria-label="Despesas por categoria">
              {itensCategorias.filter((i) => i.arco && i.valor !== null).map((i) => (
                <button
                  key={i.chave}
                  type="button"
                  className="catbar__seg"
                  style={{ flexGrow: Math.max(Number(i.valor), 0.01), background: i.cor }}
                  aria-pressed={filtroCategoria === i.chave}
                  aria-label={`${i.rotulo}: ${i.valor === null ? '' : mascarar(formatarMoedaExibicao(i.valor))}${i.percentual !== null && i.percentual !== undefined ? `, ${i.percentual.toFixed(1).replace('.', ',')}%` : ''}`}
                  title={`${i.rotulo}${i.valor === null ? '' : `: ${mascarar(formatarMoedaExibicao(i.valor))}`}`}
                  onClick={() => clicarCategoria(i.chave)}
                />
              ))}
            </div>
            {/* O que compõe a barra fica separado do que está fora dela; cada item mantém o próprio motivo. */}
            <div data-testid="despesas-categorias-legenda">
              {[
                { chave: 'dentro', titulo: null, itens: itensCategorias.filter((i) => i.arco && i.valor !== null) },
                { chave: 'fora', titulo: 'Fora da barra', itens: itensCategorias.filter((i) => !(i.arco && i.valor !== null)) }
              ].filter((g) => g.itens.length > 0).map((g) => (
                <div key={g.chave} className={`catleg-grupo catleg-grupo--${g.chave}`} data-testid={`categorias-grupo-${g.chave}`}>
                  {g.titulo && <span className="catleg-grupo__tit">{g.titulo}</span>}
                  <ul className="catleg">
                    {g.itens.map((i) => (
                      <li key={i.chave}>
                        <button type="button" className="catleg__item" data-testid={`categoria-${i.chave}`} aria-pressed={filtroCategoria === i.chave} onClick={() => clicarCategoria(i.chave)}>
                          <i style={{ background: i.cor }} aria-hidden="true" />
                          <span className="catleg__nome">{i.rotulo}</span>
                          {i.valor !== null ? (
                            <span className="catleg__valor">
                              {mascarar(formatarMoedaExibicao(i.valor))}
                              {i.percentual !== null && i.percentual !== undefined ? <span className="catleg__pct"> {i.percentual.toFixed(1).replace('.', ',')}%</span> : null}
                            </span>
                          ) : (
                            <span className="catleg__etiqueta">{i.etiqueta}</span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </>
        )}
        <p className="modulo__nota">
          Fatura, transferências e aportes/resgates não entram. Clique numa categoria para filtrar a lista.{' '}
          <Explicacao rotulo="O que entra nas categorias do recorte" testId="categorias-recorte-explicacao">
            <p>Só saídas categorizadas; pagamentos de fatura, transferências e aportes/resgates ficam fora, e estornos não abatem categorias.</p>
          </Explicacao>
        </p>
      </section>

      {/* ===== 3. Quais movimentações formam esses valores: sub-abas e lista (densa, uma linha por movimentação) ===== */}
      <section className="desp-lista" aria-label="Movimentações do recorte">
      <div className="modulo__cab desp-lista__cab">
        <h2>Movimentações</h2>
        {ctx && <button type="button" className="botao-secundario" data-testid="movimentacoes-adicionar" onClick={abrirFormularioManual}>+ Adicionar movimentação</button>}
      </div>
      {/* ============ EXPLORAÇÃO — sub-abas, filtros e lista compacta ============ */}
      <div className="movimentacoes__abas" role="group" aria-label="Detalhe por classificação" data-testid="movimentacoes-abas">
        <button
          type="button"
          className={`aba ${filtroPrincipal === 'todas' ? 'aba--ativa' : ''}`}
          data-testid="filtro-todas"
          aria-pressed={filtroPrincipal === 'todas'}
          onClick={() => setFiltroPrincipal('todas')}
        >
          Todas ({itensBuscados.length})
        </button>
        <button
          type="button"
          className={`aba ${filtroPrincipal === 'a-classificar' ? 'aba--ativa' : ''}`}
          data-testid="filtro-a-classificar"
          aria-pressed={filtroPrincipal === 'a-classificar'}
          onClick={() => setFiltroPrincipal('a-classificar')}
        >
          A classificar {sufixoSub(quantidadeAClassificar)}
        </button>
        {quantidadeSemFinalidade > 0 && (
          <button
            type="button"
            className={`aba ${filtroPrincipal === 'sem-finalidade' ? 'aba--ativa' : ''}`}
            data-testid="filtro-sem-finalidade"
            aria-pressed={filtroPrincipal === 'sem-finalidade'}
            onClick={() => setFiltroPrincipal('sem-finalidade')}
          >
            Sem finalidade {sufixoSub(quantidadeSemFinalidade)}
          </button>
        )}
        <button
          type="button"
          className={`aba ${filtroPrincipal === 'com-categoria' ? 'aba--ativa' : ''}`}
          data-testid="filtro-com-categoria"
          aria-pressed={filtroPrincipal === 'com-categoria'}
          onClick={() => setFiltroPrincipal('com-categoria')}
        >
          Com categoria {sufixoSub(quantidadeComCategoria)}
        </button>
        {quantidadeEstruturais > 0 && (
          <button
            type="button"
            className={`aba ${filtroPrincipal === 'estruturais' ? 'aba--ativa' : ''}`}
            data-testid="filtro-estruturais"
            aria-pressed={filtroPrincipal === 'estruturais'}
            onClick={() => setFiltroPrincipal('estruturais')}
          >
            Estruturais {sufixoSub(quantidadeEstruturais)}
          </button>
        )}
      </div>

      {filtroPrincipal === 'a-classificar' && (
        <div className="movimentacoes__filtros">
          <div className="movimentacoes__filtros-meio" role="group" aria-label="Filtrar por meio" data-testid="filtro-meio-grupo">
            {(['todos', 'pix', 'boleto', 'cartao', 'outros'] as const).map((meio) => (
              <button
                key={meio}
                type="button"
                className={`aba ${filtroMeio === meio ? 'aba--ativa' : ''}`}
                data-testid={`filtro-meio-${meio}`}
                onClick={() => setFiltroMeio(meio)}
              >
                {meio === 'todos' ? 'Todos' : meio === 'pix' ? 'PIX' : meio === 'boleto' ? 'Boleto' : meio === 'cartao' ? 'Cartão' : 'Outros'} (
                {contagemPorMotivo[meio]})
              </button>
            ))}
          </div>
        </div>
      )}

      {filtroPrincipal === 'a-classificar' && quantidadeAClassificar > 0 && (
        <div className="nota-modo" data-testid="a-classificar-explicacao">
          <p className="home__nota">
            Data, valor e meio já reconhecidos. Falta a finalidade, que o documento não comprova sozinho: é decisão sua, não falha.{' '}
            <Explicacao rotulo="Por que estas movimentações esperam você" testId="a-classificar-explicacao-detalhe">
              <p>Estas movimentações já estão organizadas — o Aureon reconheceu a data, o valor e, quando havia, o meio (PIX, boleto, cartão). O que falta é a finalidade específica, que o documento não comprova sozinho. Não são falhas do sistema, são decisões que ainda dependem de você.</p>
            </Explicacao>
          </p>
          {ctx && <button type="button" className="botao-secundario" data-testid="abrir-lote" onClick={() => ctx.abrirGaveta('lote')}>Classificar em lote</button>}
        </div>
      )}

      {filtroPrincipal === 'sem-finalidade' && quantidadeSemFinalidade > 0 && (
        <div className="nota-modo">
          <p className="home__nota" data-testid="sem-finalidade-explicacao-lista">
            Seguem nos totais de entradas e saídas, mas não contam como despesa de consumo nem como receita identificada. Reclassifique um a um ou todos de uma pessoa em "Classificar por pessoa".{' '}
            <Explicacao rotulo="O que são PIX e TED sem finalidade" testId="sem-finalidade-explicacao-detalhe">
              <p>PIX e TED cuja finalidade o documento não revela. Seguem nos totais de entradas e saídas, mas não contam como despesa de consumo nem como receita identificada.</p>
              <p>Filtre por pessoa (busca), por entrada ou saída e por período, e reclassifique um a um aqui ou todos de uma pessoa em "Classificar por pessoa".</p>
            </Explicacao>
          </p>
          {ctx && <button type="button" className="botao-secundario" data-testid="abrir-pix-por-pessoa" onClick={() => ctx.abrirGaveta('pix')}>Classificar por pessoa</button>}
        </div>
      )}

      {itensFiltrados.length === 0 ? (
        <p className="estado-vazio__texto" data-testid="movimentacoes-filtro-vazio">
          Nenhuma movimentação encontrada com esses filtros.
        </p>
      ) : (
        <>
          <ul
            className={`movimentacoes__lista ${mostrarTodas ? 'movimentacoes__lista--rolavel' : ''}`}
            data-testid="movimentacoes-lista"
          >
            {itensParaMostrar.map((item, indice) => {
              const temFinalidade = estaClassificada(item)
              const anterior = indice > 0 ? itensParaMostrar[indice - 1]! : null
              const novoDia = item.data !== anterior?.data
              return (
                <li key={item.id} className="movimentacoes__linha" data-testid={`movimentacao-${item.id}`}>
                  {novoDia && <div className="movimentacoes__dia" aria-hidden="true" data-testid="movimentacoes-dia">{formatarDataExibicao(item.data)}</div>}
                  <div className="movimentacoes__linha-principal">
                    <span className="movimentacoes__linha-nome">{item.descricao}</span>
                    <span className="movimentacoes__linha-meta">
                      {formatarDataExibicao(item.data)}
                      <span aria-hidden="true"> • </span>
                      <span data-testid={`movimentacao-${item.id}-instituicao`}>{nomeInstituicao(item) ?? 'Instituição não identificada'}</span>
                      {item.cartao && (item.cartao.final4 || item.cartao.portador || item.cartao.parcela) && (
                        <>
                          <span aria-hidden="true"> • </span>
                          <span data-testid={`movimentacao-${item.id}-cartao`}>
                            {[item.cartao.final4 ? `final ${item.cartao.final4}` : null, item.cartao.portador, item.cartao.parcela ? `${item.cartao.parcela.atual}/${item.cartao.parcela.total}` : null].filter(Boolean).join(' · ')}
                          </span>
                        </>
                      )}
                      {item.documentoNome && (
                        <>
                          <span aria-hidden="true"> • </span>
                          <span className="movimentacoes__linha-doc" data-testid={`movimentacao-${item.id}-documento`} title="Documento de origem">{item.documentoNome}</span>
                        </>
                      )}
                      <span aria-hidden="true"> • </span>
                      <span
                        className={temFinalidade ? '' : 'texto-atencao'}
                        data-testid={`movimentacao-${item.id}-tipo-economico`}
                      >
                        {item.apresentacaoAusente
                          ? item.apresentacaoAusente.principal
                          : semFinalidade(item)
                            ? 'PIX/TED'
                            : (item.tipoEconomico ? (ROTULO_TIPO_ECONOMICO[item.tipoEconomico] ?? item.tipoEconomico) : 'Sem tipo de movimentação')}
                      </span>
                      <span aria-hidden="true"> • </span>
                      <span data-testid={`movimentacao-${item.id}-categoria`}>
                        {semFinalidade(item)
                          ? (
                              <span className="movimentacoes__sem-finalidade" data-testid={`movimentacao-${item.id}-sem-finalidade`} title={item.finalidadeNaoIdentificada === 'obrigatoria' ? 'Finalidade não identificada; o valor é alto e a decisão está nas pendências.' : 'Finalidade não identificada. Não é pendência obrigatória.'}>
                                Sem finalidade{item.finalidadeNaoIdentificada === 'obrigatoria' ? ' · decisão pendente' : ''}
                              </span>
                            )
                          : item.apresentacaoAusente
                            ? (item.apresentacaoAusente.secundario ?? '')
                            : item.categoria
                            ? `${item.categoria}${item.subcategoria ? ` / ${item.subcategoria}` : ''}`
                            : 'Sem categoria'}
                      </span>
                    </span>
                  </div>
                  {/* Cor pelo contrato canônico (fluxoFinanceiro), nunca sinal cru — uma compra de fatura de
                      cartão (valor positivo) precisa aparecer com a MESMA cor neutra de uma Saída de extrato,
                      nunca com a cor de Entrada só porque o payload guarda o valor sem sinal negativo. */}
                  <span className={`movimentacoes__linha-valor ${item.fluxoFinanceiro.tipo === 'entrada' ? 'valor--entrada' : 'valor--saida'}`}>
                    {mascarar(formatarMoedaExibicao(item.valor))}
                  </span>
                  <div className="movimentacoes__linha-acoes">
                    <ClassificacaoEditor
                      entidadeDefinitivaId={item.id}
                      valor={item}
                      campos={CAMPOS_EDITAVEIS}
                      rotuloAbrir={temFinalidade ? 'Editar' : 'Classificar'}
                      onLoteAplicado={recarregarLista}
                      aprendizado
                      simplificado
                      iniciarOperacao={iniciarOperacaoClassificacao}
                      onAvisoAprendizado={(texto, acao) => setAvisoClassificacao(texto ? { id: item.id, texto, ...(acao ? { acao } : {}) } : null)}
                      onAtualizado={recarregarLista}
                    />
                  </div>
                  {!temFinalidade && <PorqueAClassificar item={item} />}
                </li>
              )
            })}
          </ul>
          {listaTruncada && (
            <button type="button" className="botao-link movimentacoes__ver-todas" onClick={() => setMostrarTodas(true)} data-testid="movimentacoes-ver-todas">
              Ver todas as {itensFiltrados.length} movimentações →
            </button>
          )}
        </>
      )}
      </section>

      {/* "Movimentações adicionadas por você": mora aqui, junto da lista onde elas aparecem (antes ficava em Entradas e saídas). */}
      {ctx && <MovimentacoesManuais periodo={mesDasManuais} mascarar={mascarar} onAlterado={() => { recarregarLista(); ctx.recarregar() }} />}
      </div>
    </div>
  )

}

function mesCorrenteLocal(): PeriodoIpc {
  const agora = new Date()
  return { ano: agora.getFullYear(), mes: agora.getMonth() + 1 }
}

/** Por que esta linha está sem finalidade explicada: só o que o DTO já diz (`explicarAClassificar`), fechado por padrão. */
function PorqueAClassificar({ item }: { item: MovimentacaoIpc }) {
  const e = explicarAClassificar(item)
  return (
    <details className="movimentacoes__porque" data-testid={`movimentacao-${item.id}-porque`} data-motivo={e.motivo}>
      <summary>Por que está a classificar?</summary>
      <p data-testid={`movimentacao-${item.id}-porque-texto`}>{e.porque}</p>
      <p className="movimentacoes__porque-rotulo">O que o Aureon afirma com segurança</p>
      <ul>
        {e.afirma.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <p className="movimentacoes__porque-acao">{e.acao}</p>
    </details>
  )
}
