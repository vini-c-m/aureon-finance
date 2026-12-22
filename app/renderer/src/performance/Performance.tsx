import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import { MinhaRentabilidade } from './MinhaRentabilidade'
import { usePatrimonio } from '../patrimonio/PatrimonioContexto'
import { Explicacao } from '../comunicacao/Explicacao'
import { Selo } from '../comunicacao/Selo'
import { FaixaPatrimonio, SemanticaDoMes } from '../patrimonio/FaixaPatrimonio'
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import type {
  FundoInformadoIpc,
  GrupoRendaIpc,
  GrupoRetornoInformadoIpc,
  PeriodoIpc,
  PosicaoIpc,
  RendasRecebidasMensalIpc,
  ResultadoRealizadoMensalIpc,
  RetornoInformadoIpc
} from '../../../application/ipc-contract'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { GraficoSerie, type CategoriaSerie, type SerieGrafico } from '../charts/GraficoSerie'
import { movimentoReduzido } from '../charts/graficos'
import { BarrasMes } from './BarrasMes'
import {
  JANELAS,
  ROTULO_JANELA,
  TEXTO_JANELA,
  chaveCompetencia,
  chaveFundo,
  dataEmissao,
  estadoDoFundo,
  formatarPercentual,
  periodoDe,
  recortarInformado,
  rotuloCompetencia,
  serieDoFundo,
  valorDaJanela,
  type Janela,
  type PontoSerie
} from './leituras'

/**
 * Performance (A-FINAL). Quatro leituras INDEPENDENTES — nunca somadas nem
 * apresentadas como "rentabilidade total": Informado (retorno publicado pelo
 * BTG), Acumulado (ganho desde o custo, como o documento "Ativos" declara),
 * Realizado (operações encerradas) e Recebido (proventos creditados). Todo
 * número chega pronto do backend; aqui só se recorta e se formata.
 * Ausência ≠ zero: sem documento, sem competência ou fonte fora do recorte
 * são estados explícitos.
 */

type ResultadoMes = Extract<ResultadoRealizadoMensalIpc, { vigente: true }>
type ProventosMes = Extract<RendasRecebidasMensalIpc, { estado: 'disponivel' }>
type EstadoCarga = 'carregando' | 'erro' | 'pronto'

interface Carga {
  coberturaBtg?: import('../../../application/ipc-contract').CoberturaBtgIpc
  informado: RetornoInformadoIpc
  posicoes: PosicaoIpc[] | null
  periodosPatrimonio: PeriodoIpc[]
  resultado: Map<string, ResultadoMes> | null
  proventos: { estado: 'ok'; meses: Map<string, ProventosMes> } | { estado: 'identidade-bloqueada' } | { estado: 'ausente' } | { estado: 'falha' }
}

type Fonte = 'BTG' | 'XP' | 'Ativos' | 'Operações Finalizadas'
const FONTES: readonly Fonte[] = ['BTG', 'XP', 'Ativos', 'Operações Finalizadas']
type Gaveta = 'fonte' | 'periodo' | 'janela' | null

const CRITERIOS: Record<number, string> = {
  1: 'Calculado pelo BTG, não pelo Aureon. Janelas de mês, ano e 12 meses, como publicadas. Não inclui proventos nem resultado de operações.',
  2: 'Valores do documento “Ativos”: investido, atual e ganho acumulado desde o custo, como declarados. Não é retorno mensal nem anual. O mês é declarado por você.',
  3: 'Valor declarado por Operações Finalizadas, para operações encerradas. Não inclui proventos nem posições abertas; taxas e impostos não são identificáveis.',
  4: 'Conta Corrente BTG, pela data do crédito. Não é retorno do investimento.'
}

/** A ressalva de cada leitura que muda a interpretação do número fica visível; o critério completo vai para o "i". */
const CONCEITO: Record<number, string> = {
  1: 'não inclui proventos',
  2: 'não é retorno mensal nem anual',
  3: 'não inclui proventos nem posições abertas',
  4: 'não é retorno do investimento'
}

/** Rótulo de cada grupo no card "Recebido": um por grupo do contrato (grupo novo sem rótulo não compila). */
const ROTULO_GRUPO_RECEBIDO: Readonly<Record<GrupoRendaIpc, string>> = { Dividendos: 'Dividendos e JCP', RendimentosFii: 'Rendimentos de FII', RendimentosAcoes: 'Rendimentos de ações' }

const MAXIMO_ATIVOS = 8

function inteiroCentavos(decimal: string): { sinal: string; inteiro: string; centavos: string } {
  const f = formatarMoedaExibicao(decimal)
  const negativo = f.startsWith('- ')
  const corpo = f.replace(/^- /, '').replace('R$ ', '')
  const [inteiro = '', centavos = '00'] = corpo.split(',')
  return { sinal: negativo ? '−' : '', inteiro, centavos }
}

function compacto(decimal: string): string {
  return Number(decimal).toLocaleString('pt-BR', { maximumFractionDigits: 0 })
}

function porTeclado(acao: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      acao()
    }
  }
}

async function carregar(): Promise<Carga> {
  const api = window.aureon
  const [informado, posicoes, periodosPatrimonio, resultadoPeriodos, proventosPeriodos] = await Promise.all([
    api.performance.retornoInformado(),
    api.patrimonio.listarPosicoes().catch(() => null),
    api.patrimonio.mesesDisponiveis().catch(() => [] as PeriodoIpc[]),
    api.resultadoRealizado.periodosDisponiveis().catch(() => null),
    api.rendasRecebidas.periodosDisponiveis().catch(() => null)
  ])

  let resultado: Carga['resultado'] = null
  if (resultadoPeriodos) {
    const mapa = new Map<string, ResultadoMes>()
    const lidos = await Promise.all(resultadoPeriodos.periodos.map((p) => api.resultadoRealizado.mensal(p).then((r) => [p, r] as const).catch(() => null)))
    if (lidos.some((l) => l === null)) resultado = null
    else {
      for (const l of lidos) if (l && l[1].vigente) mapa.set(chaveCompetencia(l[0]), l[1])
      resultado = mapa
    }
  }

  let proventos: Carga['proventos'] = { estado: 'falha' }
  if (proventosPeriodos) {
    if (proventosPeriodos.estado === 'identidade-bloqueada') proventos = { estado: 'identidade-bloqueada' }
    else if (proventosPeriodos.estado === 'ausente') proventos = { estado: 'ausente' }
    else {
      const lidos = await Promise.all(proventosPeriodos.periodos.map((p) => api.rendasRecebidas.mensal(p).then((r) => [p, r] as const).catch(() => null)))
      if (lidos.some((l) => l === null)) proventos = { estado: 'falha' }
      else {
        const meses = new Map<string, ProventosMes>()
        for (const l of lidos) if (l && l[1].estado === 'disponivel') meses.set(chaveCompetencia(l[0]), l[1])
        proventos = { estado: 'ok', meses }
      }
    }
  }
  return { coberturaBtg: proventosPeriodos?.coberturaBtg ?? informado.coberturaBtg, informado, posicoes, periodosPatrimonio, resultado, proventos }
}

/* ---------- peças de apresentação ---------- */

function Regua({ valor, benchmark, minimo, maximo, selecionado, rotulo }: { valor: number | null; benchmark: number | null; minimo: number; maximo: number; selecionado: boolean; rotulo: string }) {
  const largura = 176
  const pad = (maximo - minimo) * 0.1 || 1
  const lo = minimo - pad
  const hi = maximo + pad
  const x = (v: number) => 6 + ((v - lo) / (hi - lo)) * (largura - 12)
  return (
    <svg width={largura} height={34} viewBox={`0 0 ${largura} 34`} role="img" aria-label={rotulo} className="performance__regua-svg">
      <line x1={6} x2={largura - 6} y1={17} y2={17} stroke="#26302b" strokeWidth={1} />
      {lo < 0 && hi > 0 && <line x1={x(0)} x2={x(0)} y1={10} y2={24} stroke="#3a4540" strokeWidth={1} strokeDasharray="2 2" />}
      {valor !== null && benchmark !== null && <line x1={x(Math.min(valor, benchmark))} x2={x(Math.max(valor, benchmark))} y1={17} y2={17} stroke="#56635c" strokeWidth={2} />}
      {benchmark !== null && <line x1={x(benchmark)} x2={x(benchmark)} y1={8} y2={26} stroke="#868f8a" strokeWidth={2} />}
      {valor !== null && <circle cx={x(valor)} cy={17} r={4.8} fill={selecionado ? '#4ad496' : '#eaf0ed'} />}
    </svg>
  )
}

function SerieMes({ pontos, competenciaAtual, benchmark }: { pontos: PontoSerie[]; competenciaAtual: string; benchmark: string | null }) {
  const valores = pontos.flatMap((p) => [p.fundo, p.benchmark]).filter((v): v is number => v !== null)
  if (valores.length === 0) return <p className="performance__nota">Sem retorno do mês publicado nos documentos.</p>
  let lo = Math.min(...valores)
  let hi = Math.max(...valores)
  const pad = (hi - lo) * 0.25 || 0.5
  lo -= pad
  hi += pad
  // Estados honestos: mês sem valor publicado NÃO tem ponto nem é zero; o estado aparece sob o rótulo do mês.
  const categorias: CategoriaSerie[] = pontos.map((p) => ({
    chave: p.competencia,
    rotulo: rotuloCompetencia(p.competencia).split('/')[0]!,
    nota: p.estado !== 'valor' || p.fundo === null ? (p.estado === 'divergente' ? 'divergente' : p.estado === 'valor' ? 'n/i' : 'sem documento') : undefined,
    ativa: p.competencia === competenciaAtual
  }))
  const series: SerieGrafico[] = [
    ...(benchmark !== null || pontos.some((p) => p.benchmark !== null) ? [{ chave: 'benchmark', nome: 'Benchmark', cor: '#6f7873', referencia: true, valores: pontos.map((p) => p.benchmark) }] : []),
    { chave: 'fundo', nome: 'Fundo', cor: '#eaf0ed', corArea: '#4ad496', valores: pontos.map((p) => p.fundo) }
  ]
  const temNota = categorias.some((c) => c.nota)
  return (
    <GraficoSerie
      rotuloGrafico="retorno do mês em cada documento"
      categorias={categorias}
      series={series}
      largura={340}
      altura={temNota ? 146 : 124}
      dominio={[lo, hi]}
      formatarY={null}
      grade={false}
      folgaX={44}
      interativo={false}
      textoPonto={(s, i) => (s.chave === 'fundo' && s.valores[i] !== null ? formatarPercentual(s.valores[i]!) : null)}
      destaque={(s, i) => (s.chave === 'fundo' && pontos[i]?.competencia === competenciaAtual ? '#4ad496' : null)}
      reduzido={movimentoReduzido()}
    />
  )
}

/* ---------- componente principal ---------- */

export function Performance({ onNavigate }: { onNavigate: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void }) {
  // No grupo Patrimônio o mês vem da barra de abas e Realizado/Recebido vivem em "Proventos e resultado" (sem duplicar). Sem provedor, a tela é a de sempre.
  const ctx = usePatrimonio()
  const [estado, setEstado] = useState<EstadoCarga>('carregando')
  const [carga, setCarga] = useState<Carga | null>(null)
  const [periodo, setPeriodo] = useState<string | null>(null)
  const [janela, setJanela] = useState<Janela>('ano')
  const [fonte, setFonte] = useState<Fonte | null>(null)
  const [gaveta, setGaveta] = useState<Gaveta>(null)
  const [fundoSel, setFundoSel] = useState<string | null>(null)
  const [origemAberta, setOrigemAberta] = useState(false)
  const [xpAberto, setXpAberto] = useState(false)
  const [todosAtivos, setTodosAtivos] = useState(false)
  const { mascarar } = useValoresOcultos()
  const ocultos = mascarar('x') !== 'x'

  useEffect(() => {
    let cancelado = false
    Promise.resolve()
      .then(carregar)
      .then((c) => {
        if (cancelado) return
        setCarga(c)
        setEstado('pronto')
      })
      .catch(() => {
        if (!cancelado) setEstado('erro')
      })
    return () => {
      cancelado = true
    }
  }, [])

  const grupos: GrupoRetornoInformadoIpc[] = useMemo(() => (carga?.informado.estado === 'disponivel' ? carga.informado.grupos : []), [carga])

  const competencias = useMemo(() => {
    const todas = new Set<string>(grupos.map((g) => g.competencia))
    carga?.resultado?.forEach((_, k) => todas.add(k))
    if (carga?.proventos.estado === 'ok') carga.proventos.meses.forEach((_, k) => todas.add(k))
    return [...todas].sort()
  }, [carga, grupos])

  const competenciasInformado = useMemo(() => [...new Set(grupos.map((g) => g.competencia))].sort(), [grupos])
  const maisRecente = competencias[competencias.length - 1] ?? null
  const periodoEfetivo = ctx?.mes ? chaveCompetencia(ctx.mes) : (periodo ?? maisRecente)
  const rotPeriodo = periodoEfetivo ? rotuloCompetencia(periodoEfetivo) : null

  const recorte = useMemo(() => recortarInformado(grupos, periodoEfetivo), [grupos, periodoEfetivo])
  // O chip diz quantas contas ainda estão sem titular; com todas identificadas, deixa de afirmar "sem titular".
  const contasSemTitular = recorte.filter((b) => b.titular === null).length

  const onFonte = {
    informado: fonte === null || fonte === 'BTG',
    xp: fonte === null || fonte === 'XP',
    ativos: fonte === null || fonte === 'Ativos',
    resultado: fonte === null || fonte === 'Operações Finalizadas',
    proventos: fonte === null || fonte === 'BTG'
  }

  const fundosVisiveis = useMemo(
    () => (onFonte.informado ? recorte.flatMap((b) => b.grupos.flatMap((g) => g.fundos.map((f) => ({ g, f })))) : []),
    [recorte, onFonte.informado]
  )
  // Em vez de "parcial", diz o que o documento não informa. O retorno preenchido continua valendo.
  const semIndice = fundosVisiveis.filter(({ f }) => !f.divergente && f.valores && f.benchmark === null).length
  const semDozeMeses = fundosVisiveis.filter(({ f }) => !f.divergente && f.valores && f.valores.dozeMeses.fundo === null).length
  const lacunas = [
    semIndice > 0 ? `${semIndice} sem índice de comparação` : null,
    semDozeMeses > 0 ? `${semDozeMeses} sem retorno de 12 meses` : null
  ].filter((t): t is string => t !== null)
  const divergentes = fundosVisiveis.filter(({ f }) => estadoDoFundo(f).tipo === 'divergente').length
  const semDocumento = onFonte.informado ? recorte.filter((b) => b.grupos.length === 0).length : 0

  const filtrosAtivos = fonte !== null || (!ctx && periodo !== null && periodo !== maisRecente) || janela !== 'ano' || fundoSel !== null
  const limpar = () => {
    setFonte(null)
    setPeriodo(null)
    setJanela('ano')
    setFundoSel(null)
    setGaveta(null)
  }

  // Ativos (Acumulado): — o MESMO mês do grupo que a Visão geral usa (antes, só o mês mais recente), mais as posições ainda sem mês resolvido. `algumMesResolvido` diz se existe
  // Ativos com mês identificado ou declarado em QUALQUER mês: só então um mês sem documento é "sem documento neste mês" (e nunca "sem mês declarado", que seria falso).
  const ativos = useMemo(() => {
    if (!carga?.posicoes) return null
    const comGanho = carga.posicoes.filter((p) => p.ganho !== null)
    const doPeriodo = comGanho.filter(
      (p) => p.aindaSemPeriodoResolvido || (periodoEfetivo !== null && p.periodoAno !== null && p.periodoMes !== null && chaveCompetencia({ ano: p.periodoAno, mes: p.periodoMes }) === periodoEfetivo)
    )
    return { algumMesResolvido: comGanho.some((p) => !p.aindaSemPeriodoResolvido), semMesResolvido: doPeriodo.some((p) => p.aindaSemPeriodoResolvido), linhas: doPeriodo }
  }, [carga, periodoEfetivo])


  if (estado === 'carregando') return <p data-testid="performance-carregando">Carregando…</p>
  if (estado === 'erro' || !carga) {
    return (
      <p role="alert" data-testid="performance-erro">
        Não foi possível carregar a Performance.
      </p>
    )
  }

  /* ---------- seções ---------- */

  const marg = (n: number, titulo: string, sub: string) => (
    <div className="performance__marg">
      <div className="performance__marg-tit">
        <h2>{titulo}</h2>
        <Explicacao rotulo={`Critérios: ${titulo}`}>
          <p>{CRITERIOS[n]}</p>
        </Explicacao>
      </div>
      <p>{sub}</p>
      <div className="performance__conceito">
        <Selo tipo="conceito">{CONCEITO[n]}</Selo>
      </div>
    </div>
  )

  const fora = (id: string, n: number, titulo: string, sub: string) => (
    <section className="performance__sec performance__sec--fora" id={id} data-testid={`performance-${id}`}>
      {marg(n, titulo, sub)}
      <div className="performance__vazio" data-testid={`performance-${id}-fora`}>
        <b>Fora do recorte</b>Fonte selecionada: {fonte}.{' '}
        <button type="button" className="performance__lk-inline" onClick={() => setFonte(null)}>
          Ver todas as fontes
        </button>
      </div>
    </section>
  )

  const xpVisivel = onFonte.xp && carga.informado.estado === 'disponivel' && carga.informado.xpRetornoSemPeriodo !== null
  const xpBloco = xpVisivel ? (
    <div className="performance__xp" data-testid="performance-xp">
      <b>XP</b>Retorno disponível · período não identificado
      <button type="button" onClick={() => setXpAberto((v) => !v)} aria-expanded={xpAberto}>
        {xpAberto ? 'ocultar' : 'detalhes'}
      </button>
      {xpAberto && (
        <div className="performance__xp-exp">
          O documento traz rentabilidade líquida e bruta, sem declarar a janela (mês, ano ou desde a aplicação). O percentual não é exibido. Valor aplicado e valor líquido seguem em Patrimônio.
        </div>
      )}
    </div>
  ) : null

  const extremos = (() => {
    const v = fundosVisiveis
      .filter(({ f }) => estadoDoFundo(f).tipo !== 'divergente')
      .flatMap(({ f }) => {
        const j = valorDaJanela(f, janela)
        return j ? [j.fundo, j.benchmark] : []
      })
      .filter((x): x is number => x !== null)
    return { min: Math.min(0, ...v), max: Math.max(0, ...v) }
  })()

  const dossie = (g: GrupoRetornoInformadoIpc, f: FundoInformadoIpc) => {
    const est = estadoDoFundo(f)
    const v = f.valores
    const ultima = g.emissoes[g.emissoes.length - 1]!
    const money = (s: string | null | undefined) => (s === null || s === undefined ? '—' : mascarar(formatarMoedaExibicao(s)))
    const serie = serieDoFundo(grupos, g.origemId, f.nomeFundo, competenciasInformado.slice(-6))
    return (
      <div className="performance__dos" role="region" aria-label={`detalhe de ${f.nomeFundo}`} data-testid="performance-dossie">
        {est.tipo === 'divergente' && (
          <div className="performance__div2" data-testid="performance-divergencia">
            <div className="t">
              Duas emissões para {rotuloCompetencia(g.competencia)} com valores diferentes. Nenhuma foi escolhida.
            </div>
            {f.porEmissao.map((pe, i) => (
              <div key={g.emissoes[i]!.emitidoEm} data-testid="performance-emissao">
                <div className="e">Emitido em {dataEmissao(g.emissoes[i]!.emitidoEm)}</div>
                {pe ? (
                  <>
                    <div className="x">{pe.mes.fundo === null ? 'mês não informado' : `${formatarPercentual(pe.mes.fundo)} no mês`}</div>
                    <div className="y">saldo final {money(pe.posicao?.saldoLiquido)}</div>
                  </>
                ) : (
                  <div className="x">fundo ausente nesta emissão</div>
                )}
              </div>
            ))}
          </div>
        )}
        {v && (
          <div className="performance__eq" role="group" aria-label="conferência do mês">
            <div>
              <div className="k">Saldo anterior</div>
              <div className="n">{money(v.posicao?.saldoAnterior)}</div>
              <div className="s">{v.posicao ? (v.posicao.saldoAnterior === null ? 'não informado' : 'início do mês') : 'posição não casada'}</div>
            </div>
            <div>
              <div className="k">+ Aplicações</div>
              <div className="n">{money(v.aplicacoesLiquidas)}</div>
            </div>
            <div>
              <div className="k">− Resgates</div>
              <div className="n">{money(v.resgatesLiquidos)}</div>
            </div>
            <div>
              <div className="k">± Variação nominal</div>
              <div className="n">{money(v.posicao?.variacaoNominal)}</div>
            </div>
            <div>
              <div className="k">= Saldo final</div>
              <div className="n">{money(v.posicao?.saldoLiquido)}</div>
            </div>
          </div>
        )}
        <div className="performance__dos2">
          <div className="performance__mov">
            {est.tipo === 'divergente'
              ? 'Aplicações, resgates e saldo não são mostrados como definitivos enquanto houver duas emissões.'
              : 'Aplicações e resgates são os totais líquidos do bloco Movimentações do documento; “—” indica que o documento não os informa.'}
          </div>
          <div className="performance__serie">
            <div className="cap">Retorno do mês, por documento{f.benchmark ? ` · tracejado: ${f.benchmark}` : ''}</div>
            <SerieMes pontos={serie} competenciaAtual={g.competencia} benchmark={f.benchmark} />
          </div>
        </div>
        <div className="performance__orig">
          <button type="button" onClick={() => setOrigemAberta((o) => !o)} aria-expanded={origemAberta} data-testid="performance-origem-toggle">
            Origem {origemAberta ? '▴' : '▾'}
          </button>
          {origemAberta && (
            <div className="det" data-testid="performance-origem">
              Documento BTG de {rotuloCompetencia(g.competencia)}, emitido em {dataEmissao(ultima.emitidoEm)}. Titular não comprovado (conta {g.contaMascarada}). Percentuais e benchmark são os publicados pelo BTG; o
              Aureon não os recalcula.
              {g.emissoes.length > 1 &&
                (est.tipo === 'divergente'
                  ? ` Emissões: ${g.emissoes.map((e) => dataEmissao(e.emitidoEm)).join(' e ')}.`
                  : ` Documento reemitido em ${g.emissoes.map((e) => dataEmissao(e.emitidoEm)).join(' e ')} sem mudança nos valores.`)}
            </div>
          )}
        </div>
      </div>
    )
  }

  const linhaFundo = (g: GrupoRetornoInformadoIpc, f: FundoInformadoIpc) => {
    const est = estadoDoFundo(f)
    const k = chaveFundo(g, f)
    const sel = fundoSel === k
    const alternarFundo = () => {
      setFundoSel(sel ? null : k)
      setOrigemAberta(false)
    }
    const celula = (j: Janela) => {
      const val = valorDaJanela(f, j)
      if (est.tipo === 'divergente' || !val) {
        return (
          <div className={`performance__cell${janela === j ? ' on' : ''}`} key={j}>
            <div className="v1 performance__fraco">—</div>
            <div className="v2">&nbsp;</div>
          </div>
        )
      }
      return (
        <div className={`performance__cell${janela === j ? ' on' : ''}`} key={j}>
          <div className="v1">{val.fundo === null ? <span className="ni">n/i</span> : formatarPercentual(val.fundo)}</div>
          <div className="v2">{f.benchmark && val.benchmark !== null ? formatarPercentual(val.benchmark) : 'n/i'}</div>
        </div>
      )
    }
    const jan = valorDaJanela(f, janela)
    return (
      <div key={k}>
        <div
          className={`performance__t1-r${sel ? ' performance__t1-r--sel' : ''}`}
          role="button"
          tabIndex={0}
          aria-pressed={sel}
          data-testid="performance-fundo"
          onClick={alternarFundo}
          onKeyDown={porTeclado(alternarFundo)}
        >
          <div>
            <div className="f-nome">{f.nomeFundo}</div>
            <div className="f-sub">
              {est.tipo === 'divergente' ? (
                <span className="p">Divergente entre documentos</span>
              ) : est.tipo === 'parcial' ? (
                <span className="p">
                  {[f.benchmark === null ? 'Índice de comparação não informado' : null, f.valores?.dozeMeses.fundo === null ? 'Retorno de 12 meses não informado' : null].filter(Boolean).join(' · ')}
                </span>
              ) : (
                `vs ${f.benchmark}`
              )}
            </div>
          </div>
          {JANELAS.map(celula)}
          <div className="performance__regua">
            {est.tipo === 'divergente' || !jan ? (
              <div className="lg2">sem retorno definitivo</div>
            ) : (
              <Regua valor={jan.fundo} benchmark={f.benchmark ? jan.benchmark : null} minimo={extremos.min} maximo={extremos.max} selecionado={sel} rotulo={`fundo e benchmark, retorno ${TEXTO_JANELA[janela]}`} />
            )}
          </div>
        </div>
        {sel && dossie(g, f)}
      </div>
    )
  }

  const sec1 = () => {
    if (!onFonte.informado && !xpVisivel && fonte !== 'XP') return fora('s1', 1, 'Retorno informado', 'BTG · como publicado')
    if (!onFonte.informado) {
      return (
        <section className="performance__sec" id="s1" data-testid="performance-s1">
          {marg(1, 'Retorno informado', 'BTG · como publicado')}
          <div>{xpBloco ?? <div className="performance__vazio"><b>Fora do recorte</b>Fonte selecionada: {fonte}.</div>}</div>
        </section>
      )
    }
    let corpo: ReactNode
    if (carga.informado.estado === 'identidade-bloqueada') {
      corpo = (
        <div className="performance__vazio" data-testid="performance-identidade-bloqueada">
          <b>Leitura suspensa</b>A identidade das contas está bloqueada. <Selo tipo="lacuna">Isso não indica ausência de retorno.</Selo>
        </div>
      )
    } else if (carga.informado.estado === 'ausente') {
      corpo = (
        <div className="performance__vazio" data-testid="performance-sem-informado">
          <b>Nenhum documento BTG com retorno informado</b><Selo tipo="lacuna">Isso não indica retorno zero.</Selo>
        </div>
      )
    } else if (recorte.length === 0) {
      corpo = (
        <div className="performance__vazio" data-testid="performance-sem-documento">
          <b>Sem documento BTG de {rotPeriodo}</b><Selo tipo="lacuna">Isso não indica posição zero.</Selo>
        </div>
      )
    } else {
      corpo = (
        <div className="performance__t1">
          <div className="performance__t1-h">
            <span>Fundo</span>
            {JANELAS.map((j) => (
              <button key={j} type="button" className={janela === j ? 'on' : ''} aria-pressed={janela === j} onClick={() => setJanela(j)}>
                {ROTULO_JANELA[j]}
              </button>
            ))}
            <span className="lg">
              <span>
                <i className="dot" />
                fundo
              </span>
              <span>
                <i className="tk" />
                benchmark
              </span>
            </span>
          </div>
          {recorte.map((b) => {
            const emissao = b.grupos.length > 0 ? dataEmissao(b.grupos[0]!.emissoes[b.grupos[0]!.emissoes.length - 1]!.emitidoEm) : null
            return (
              <div key={b.origemId} data-testid="performance-origem-bloco">
                <div className="performance__grp">
                  <b>Conta {b.contaMascarada}</b>
                  <i>·</i>
                  {b.titular ? (
                    <span data-testid="performance-titular-conta">
                      {b.titular}{b.titularOrigem === 'identificado-pela-capa' ? ' (identificado pela Capa)' : b.titularOrigem === 'pessoa' ? ' (declarado por você)' : ''}
                    </span>
                  ) : (
                    'titular não comprovado'
                  )}
                  {emissao && (
                    <>
                      <i>·</i>emitido em {emissao}
                    </>
                  )}
                </div>
                {b.grupos.length === 0 ? (
                  <div className="performance__vazio performance__vazio--linha" data-testid="performance-ausencia">
                    <b>Sem documento BTG de {rotPeriodo}</b><Selo tipo="lacuna">Isso não indica posição zero.</Selo>
                  </div>
                ) : (
                  b.grupos.flatMap((g) => g.fundos.map((f) => linhaFundo(g, f)))
                )}
              </div>
            )
          })}
        </div>
      )
    }
    return (
      <section className="performance__sec" id="s1" data-testid="performance-s1">
        {marg(1, 'Retorno informado', 'BTG · como publicado')}
        <div>
          {corpo}
          {xpBloco}
        </div>
      </section>
    )
  }

  const sec2 = () => {
    if (!onFonte.ativos) return fora('s2', 2, 'Ganho sobre custo', 'Acumulado desde a compra')
    const sub = 'Acumulado desde a compra'
    const classe = 'performance__sec'
    let corpo: ReactNode
    if (!ativos) {
      corpo = (
        <div className="performance__vazio">
          <b>Não foi possível carregar</b>As posições do documento “Ativos” não estão disponíveis agora.
        </div>
      )
    } else if (ativos.linhas.length === 0) {
      corpo = ativos.algumMesResolvido ? (
        <div className="performance__vazio" data-testid="performance-ativos-sem-competencia">
          <b>Sem documento “Ativos” em {rotPeriodo}</b>Há documentos “Ativos” de outros meses. <Selo tipo="lacuna">Isso não indica ganho zero.</Selo>
        </div>
      ) : (
        <div className="performance__vazio" data-testid="performance-ativos-ausente">
          <b>Sem documento “Ativos” com ganho declarado</b><Selo tipo="lacuna">Isso não indica ganho zero.</Selo>
        </div>
      )
    } else {
      const lista = todosAtivos ? ativos.linhas : ativos.linhas.slice(0, MAXIMO_ATIVOS)
      corpo = (
        <>
          <div className="performance__t2">
            <div className="performance__t2-h">
              <span>Ativo</span>
              <span>Investido</span>
              <span>Atual</span>
              <span>Ganho</span>
              <span>%</span>
            </div>
            {lista.map((p) => (
              <div className="performance__t2-r" key={p.id} data-testid="performance-ativo">
                <span className="a">{p.ativo}</span>
                <span className="m">{p.valorAplicado === null ? '—' : mascarar(formatarMoedaExibicao(p.valorAplicado))}</span>
                <span className="m">{mascarar(formatarMoedaExibicao(p.saldoBruto))}</span>
                <span className="g">{p.ganho === null ? '—' : mascarar(formatarMoedaExibicao(p.ganho))}</span>
                <span className="g">{p.percentualGanho === null ? '—' : formatarPercentual(p.percentualGanho)}</span>
              </div>
            ))}
          </div>
          {ativos.linhas.length > MAXIMO_ATIVOS && (
            <button type="button" className="performance__lk" onClick={() => setTodosAtivos((v) => !v)}>
              {todosAtivos ? 'Mostrar menos' : `Ver todos os ${ativos.linhas.length} ativos`}
            </button>
          )}
          <div className="performance__nota" style={{ marginTop: 10 }}>
            {ativos.semMesResolvido ? 'Mês ainda não definido para algum documento.' : `Posição de ${rotPeriodo} (mês do documento).`} Cada linha é independente.
          </div>
        </>
      )
    }
    return (
      <section className={classe} id="s2" data-testid="performance-s2">
        {marg(2, 'Ganho sobre custo', sub)}
        <div>{corpo}</div>
      </section>
    )
  }

  const barrasMes = (itens: Array<{ competencia: string; valor: string }>, selecionada: string | null, negativo: boolean) => (
    <BarrasMes
      itens={itens}
      selecionada={selecionada}
      negativo={negativo}
      rotuloValor={(v) => mascarar(compacto(v))}
      tituloValor={(v) => mascarar(formatarMoedaExibicao(v))}
      rotuloCompetencia={rotuloCompetencia}
    />
  )

  const sec3 = () => {
    if (!onFonte.resultado) return fora('s3', 3, 'Resultado realizado', 'Operações encerradas')
    const classe = 'performance__sec'
    const sub = rotPeriodo ?? 'Período não identificado'
    let corpo: ReactNode
    const mes = periodoEfetivo && carga.resultado ? carga.resultado.get(periodoEfetivo) : undefined
    if (carga.resultado === null) {
      corpo = (
        <div className="performance__vazio">
          <b>Não foi possível carregar</b>O resultado realizado não está disponível agora.
        </div>
      )
    } else if (carga.resultado.size === 0) {
      corpo = (
        <div className="performance__vazio" data-testid="performance-resultado-ausente">
          <b>Sem Operações Finalizadas em uso</b><Selo tipo="lacuna">Isso não indica resultado zero.</Selo>
        </div>
      )
    } else if (!mes) {
      corpo = (
        <div className="performance__vazio" data-testid="performance-resultado-sem-mes">
          <b>Sem operações encerradas em {rotPeriodo}</b>O documento em uso não tem operações com data neste mês.
        </div>
      )
    } else {
      const n = inteiroCentavos(mes.resultadoLiquido)
      corpo = (
        <>
          <div className="performance__hero">
            <div>
              <div className="n" data-testid="performance-resultado-total">
                {!ocultos ? (
                  <>
                    {n.sinal}
                    <span className="moeda">R$</span>
                    {n.inteiro}
                    <span className="cent">,{n.centavos}</span>
                  </>
                ) : (
                  mascarar('')
                )}
              </div>
              <div className="l">
                <b>
                  {mes.quantidadeTotalOperacoes} {mes.quantidadeTotalOperacoes === 1 ? 'operação encerrada' : 'operações encerradas'}
                </b>{' '}
                em {rotPeriodo}
              </div>
            </div>
            <div>
              {barrasMes(
                [...carga.resultado.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([competencia, r]) => ({ competencia, valor: r.resultadoLiquido })),
                periodoEfetivo,
                true
              )}
            </div>
          </div>
          <button type="button" className="performance__lk" onClick={() => onNavigate('patrimonio', { periodo: periodoDe(periodoEfetivo!) })}>
            Ver operações →
          </button>
        </>
      )
    }
    return (
      <section className={classe} id="s3" data-testid="performance-s3">
        {marg(3, 'Resultado realizado', sub)}
        <div>{corpo}</div>
      </section>
    )
  }

  const sec4 = () => {
    if (!onFonte.proventos) return fora('s4', 4, 'Proventos', 'Recebidos no mês')
    const classe = 'performance__sec'
    const sub = rotPeriodo ? `Recebidos em ${rotPeriodo}` : 'Período não identificado'
    let corpo: ReactNode
    const p = carga.proventos
    const mes = periodoEfetivo && p.estado === 'ok' ? p.meses.get(periodoEfetivo) : undefined
    if (p.estado === 'identidade-bloqueada') {
      corpo = (
        <div className="performance__vazio" data-testid="performance-proventos-bloqueado">
          <b>Leitura suspensa</b>A identidade das contas está bloqueada. <Selo tipo="lacuna">Isso não indica ausência de proventos.</Selo>
        </div>
      )
    } else if (p.estado === 'falha') {
      corpo = (
        <div className="performance__vazio">
          <b>Não foi possível carregar</b>Os proventos não estão disponíveis agora.
        </div>
      )
    } else if (p.estado === 'ausente' || p.meses.size === 0) {
      corpo = (
        <div className="performance__vazio" data-testid="performance-proventos-ausente">
          <b>Sem extrato da Conta Corrente BTG</b><Selo tipo="lacuna">Isso não indica proventos zero.</Selo>
        </div>
      )
    } else if (!mes) {
      corpo = (
        <div className="performance__vazio" data-testid="performance-proventos-sem-mes">
          <b>Sem proventos identificados em {rotPeriodo}</b>Não há créditos neste mês com a cobertura disponível.
        </div>
      )
    } else {
      const n = inteiroCentavos(mes.totalRecebido)
      corpo = (
        <>
          <div className="performance__hero">
            <div>
              <div className="n" data-testid="performance-proventos-total">
                {!ocultos ? (
                  <>
                    <span className="moeda">R$</span>
                    {n.inteiro}
                    <span className="cent">,{n.centavos}</span>
                  </>
                ) : (
                  mascarar('')
                )}
              </div>
              <div className="l">
                {mes.quantidade} {mes.quantidade === 1 ? 'crédito' : 'créditos'} · pela data do crédito
              </div>
            </div>
            <div>{barrasMes([...p.meses.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([competencia, m]) => ({ competencia, valor: m.totalRecebido })), periodoEfetivo, false)}</div>
          </div>
          <div className="performance__grupos">
            {mes.porGrupo.map((g) => (
              <div className="r" key={g.grupo}>
                <span>{ROTULO_GRUPO_RECEBIDO[g.grupo]}</span>
                <span>{mascarar(formatarMoedaExibicao(g.total))}</span>
              </div>
            ))}
          </div>
          <button type="button" className="performance__lk" onClick={() => onNavigate('patrimonio', { periodo: periodoDe(periodoEfetivo!) })}>
            Ver proventos do mês →
          </button>
        </>
      )
    }
    return (
      <section className={classe} id="s4" data-testid="performance-s4">
        {marg(4, 'Proventos', sub)}
        <AvisoSuspensaoBtg cobertura={mes?.coberturaBtg ?? carga.coberturaBtg} />
        <div>{corpo}</div>
      </section>
    )
  }

  /* ---------- índice e universo ---------- */

  const a = (t: string) => <i className="a">{t}</i>
  const linha1 = onFonte.informado || xpVisivel ? (
    <>
      {fundosVisiveis.length} {fundosVisiveis.length === 1 ? 'fundo' : 'fundos'}
      {lacunas.map((t) => <span key={t}> · {a(t)}</span>)}
      {divergentes > 0 && <> · {a(`${divergentes} ${divergentes === 1 ? 'divergente' : 'divergentes'}`)}</>}
    </>
  ) : (
    'fora do recorte'
  )
  const ativosNoPeriodo = ativos !== null && ativos.linhas.length > 0
  const linha2 = !onFonte.ativos ? 'fora do recorte' : ativosNoPeriodo ? `${ativos!.linhas.length} ativos${rotPeriodo && !ativos!.semMesResolvido ? ` · ${rotPeriodo}` : ''}` : a('sem mês')
  const resMes = periodoEfetivo ? carga.resultado?.get(periodoEfetivo) : undefined
  const linha3 = !onFonte.resultado ? 'fora do recorte' : resMes ? `${resMes.quantidadeTotalOperacoes} operações · ${rotPeriodo}` : a('sem operações no mês')
  const provMes = periodoEfetivo && carga.proventos.estado === 'ok' ? carga.proventos.meses.get(periodoEfetivo) : undefined
  const linha4 = !onFonte.proventos ? 'fora do recorte' : provMes ? `${provMes.quantidade} créditos · ${rotPeriodo}` : a('sem créditos no mês')

  const cl = (rotulo: string, ativo: boolean, abrir: Gaveta, remover: () => void, testid: string) => (
    <span className="performance__cl-grupo">
      <button type="button" className={`performance__cl${ativo ? ' performance__cl--on' : ''}`} onClick={() => setGaveta(gaveta === abrir ? null : abrir)} aria-expanded={gaveta === abrir} data-testid={testid}>
        {rotulo}
      </button>
      {ativo && (
        <button type="button" className="performance__x" onClick={remover} aria-label={`remover ${rotulo}`}>
          ×
        </button>
      )}
    </span>
  )

  const opcao = (texto: string, sel: boolean, aoClicar: () => void, extra = '') => (
    <button key={texto} type="button" className={`${sel ? 'sel' : ''} ${extra}`} aria-pressed={sel} onClick={aoClicar}>
      {texto}
    </button>
  )

  return (
    <div className="performance" data-testid="performance">
      {ctx && (
        <FaixaPatrimonio>
          <SemanticaDoMes tipo="rentabilidade" />
        </FaixaPatrimonio>
      )}
      <AvisoSuspensaoBtg cobertura={carga.coberturaBtg} />
      <nav className="performance__idx" aria-label="As quatro leituras">
        <a href="#s1">
          <b>Informado</b>
          <span>retorno publicado pela fonte</span>
          <em data-testid="performance-idx-1">{linha1}</em>
        </a>
        <a href="#s2">
          <b>Acumulado</b>
          <span>ganho desde o custo</span>
          <em data-testid="performance-idx-2">{linha2}</em>
        </a>
        {!ctx && (
          <>
            <a href="#s3">
              <b>Realizado</b>
              <span>operações encerradas</span>
              <em data-testid="performance-idx-3">{linha3}</em>
            </a>
            <a href="#s4">
              <b>Recebido</b>
              <span>proventos creditados</span>
              <em data-testid="performance-idx-4">{linha4}</em>
            </a>
          </>
        )}
      </nav>

      <div className="performance__uni" data-testid="performance-universo">
        <span className="lead">Mostrando</span>
        {cl(fonte ?? 'todas as fontes', fonte !== null, 'fonte', () => setFonte(null), 'performance-filtro-fonte')}
        <i>·</i>
        {ctx ? (
          <span className="performance__cl-grupo">
            <span className="performance__cl" data-testid="performance-periodo-grupo" title="O mês é o da barra de abas">{rotPeriodo ?? 'sem período'}</span>
          </span>
        ) : (
          cl(rotPeriodo ?? 'sem período', periodo !== null && periodo !== maisRecente, 'periodo', () => setPeriodo(null), 'performance-filtro-periodo')
        )}
        <i>·</i>
        {cl(TEXTO_JANELA[janela].replace(/^(no|em) /, ''), janela !== 'ano', 'janela', () => setJanela('ano'), 'performance-filtro-janela')}
        <i>·</i>
        <span className="performance__sem-titular" data-testid="performance-sem-titular" title={contasSemTitular > 0 ? 'Estas contas não têm titular comprovado nem vinculado por decisão humana' : 'O titular de cada conta foi identificado pela Capa do extrato ou declarado por você'}>
          {contasSemTitular > 0 ? `${contasSemTitular} ${contasSemTitular === 1 ? 'conta sem titular comprovado' : 'contas sem titular comprovado'}` : 'titulares identificados'}
        </span>
        <span className="performance__uni-n">
          <span>
            <b>{fundosVisiveis.length}</b> {fundosVisiveis.length === 1 ? 'fundo' : 'fundos'}
          </span>
          {lacunas.map((t) => <span key={t} className="a">{t}</span>)}
          {divergentes > 0 && <span className="a">{divergentes} {divergentes === 1 ? 'divergente' : 'divergentes'}</span>}
          {semDocumento > 0 && <span className="a">{semDocumento} sem documento</span>}
          {filtrosAtivos && (
            <button type="button" className="performance__limpar" onClick={limpar} data-testid="performance-limpar">
              Limpar seleção
            </button>
          )}
        </span>
      </div>
      {gaveta && (
        <div className="performance__gav" data-testid="performance-gaveta">
          {gaveta === 'fonte' && (
            <>
              <b className="rot">Fonte</b>
              {opcao('Todas', fonte === null, () => { setFonte(null); setGaveta(null); setFundoSel(null) })}
              {FONTES.map((f) => opcao(f, fonte === f, () => { setFonte(f); setGaveta(null); setFundoSel(null) }))}
            </>
          )}
          {gaveta === 'periodo' && (
            <>
              <b className="rot">Período</b>
              {competencias.length === 0 && <span>Nenhum período com dados.</span>}
              {competencias.map((c) => opcao(rotuloCompetencia(c), periodoEfetivo === c, () => { setPeriodo(c); setGaveta(null); setFundoSel(null) }))}
            </>
          )}
          {gaveta === 'janela' && (
            <>
              <b className="rot">Janela</b>
              {JANELAS.map((j) => opcao(ROTULO_JANELA[j], janela === j, () => { setJanela(j); setGaveta(null) }))}
            </>
          )}
        </div>
      )}

      {sec1()}
      {sec2()}
      {!ctx && sec3()}
      {!ctx && sec4()}
      {ctx ? (
        <p className="performance__rodape" data-testid="performance-rodape-grupo">
          As leituras medem coisas diferentes e não se somam. Resultado realizado e proventos recebidos ficam em{' '}
          <button type="button" className="botao-link" data-testid="performance-ir-proventos" onClick={() => onNavigate('patrimonio-proventos', periodoEfetivo ? { periodo: periodoDe(periodoEfetivo) } : undefined)}>
            Proventos e resultado →
          </button>
        </p>
      ) : (
        <p className="performance__rodape">As quatro leituras medem coisas diferentes e não se somam.</p>
      )}
      <MinhaRentabilidade />
    </div>
  )
}
