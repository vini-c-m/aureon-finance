import { ValorContagemMoeda } from '../animacoes/ValorContagem'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SerieMensal } from './SerieMensal'
import { estadoMensal, motivosMensais, useLeitorMensal } from './leituras-mensais'
import { escolherMesInicialCompleto } from './mes-padrao'
import type { FinanceiroMensalIpc, MovimentacaoIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { ROTULO_TIPO_ECONOMICO } from '../classificacao/ClassificacaoEditor'
import { DonutComposicao, PALETA_COMPOSICAO, type ItemDonut } from '../charts/DonutComposicao'
import type { NavegacaoPayload } from '../experiences'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { paraCentavos } from '../charts/tema'
import { useValoresOcultos } from '../privacidade'
import { SalarioIdentificado } from './SalarioIdentificado'
import { VigenciaSantander } from './VigenciaSantander'
import { AvisoEscopoFaturas } from './AvisoEscopoFaturas'
import { AvisosDoMes } from './AvisosDoMes'
import { AvisosDespesas } from './AvisosDespesas'
import { ReceitasIdentificadas } from './ReceitasIdentificadas'
import { ReceitasManuais } from './ReceitasManuais'
import { MovimentacoesManuais } from './MovimentacoesManuais'
import { CartaoSemDetalhe, GastosPorEstabelecimento } from './OndeGastei'
import { QualidadeDoMes } from './QualidadeDoMes'
import { AjudaConceitos } from '../AjudaConceitos'
import { useDespesas } from '../despesas/DespesasContexto'
import { FaixaDespesas } from '../despesas/FaixaDespesas'
import { DetalheCategoria } from '../despesas/DetalheCategoria'
import { estaClassificada } from '../movimentacoes/classificacao-lista'
import { InsightsDespesas } from '../insights/InsightsDespesas'
import { ListaMudancas } from '../insights/ListaMudancas'
import { focarAlvo } from '../insights/destino'
import { textoParcial } from './texto-parcial'
import { GradeDespesas } from '../painel/PainelDespesas'

function IconeSeta({ direcao }: { direcao: 'esquerda' | 'direita' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={direcao === 'esquerda' ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} />
    </svg>
  )
}

/**
 * Calendário puro (nunca regra financeira) — mesmo papel de `MESES_ABREVIADOS`
 * em `format.ts`, só para o seletor navegar entre meses. Direção econômica
 * (Entradas/Saídas/Resultado) nunca é calculada aqui: cada troca de mês
 * dispara uma nova chamada a `window.aureon.financeiro.resumoMensal`, que é
 * a ÚNICA fonte desses números (contrato canônico no backend).
 */
function mesAnteriorLocal(p: PeriodoIpc): PeriodoIpc {
  return p.mes === 1 ? { ano: p.ano - 1, mes: 12 } : { ano: p.ano, mes: p.mes - 1 }
}
function mesSeguinteLocal(p: PeriodoIpc): PeriodoIpc {
  return p.mes === 12 ? { ano: p.ano + 1, mes: 1 } : { ano: p.ano, mes: p.mes + 1 }
}
function chavePeriodo(p: PeriodoIpc): number {
  return p.ano * 12 + p.mes
}

type Estado = 'carregando' | 'vazio' | 'dados' | 'erro'

/**
 * Financeiro mensal (Fase 2 — "seletor mensal + Financeiro mensal").
 * Nenhum cálculo de direção/fluxo financeiro acontece aqui — todo número
 * exibido vem pronto de `window.aureon.financeiro.resumoMensal` (contrato
 * canônico, `app/domain/fluxo-financeiro.ts`). Esta tela só decide QUAL mês
 * pedir e como apresentar o que voltou.
 */
export function Financeiro({ onNavigate }: { onNavigate: (id: 'movimentacoes' | 'pendencias', payload?: NavegacaoPayload) => void }) {
  const [estado, setEstado] = useState<Estado>('carregando')
  const [mesesDisponiveis, setMesesDisponiveis] = useState<PeriodoIpc[]>([])
  // Falha ao ler a decisão C6 ao montar o seletor de meses: pode haver mês cuja ÚNICA evidência é C6 e que por
  // isso não aparece em `mesesDisponiveis` (nunca inventado). Aviso GLOBAL, independente do mês selecionado.
  const [c6MesesIndeterminados, setC6MesesIndeterminados] = useState(false)
  // Compras documentais sem competência mensal (fora de todos os meses): só consultada quando NENHUM mês existe.
  const [comprasSemCompetencia, setComprasSemCompetencia] = useState(0)
  const ctx = useDespesas()
  const [periodoLocal, setPeriodoLocal] = useState<PeriodoIpc | null>(null)
  const periodo = ctx ? ctx.mes : periodoLocal
  const setPeriodo = ctx ? ctx.setMes : setPeriodoLocal
  const [resumoRecebido, setResumo] = useState<FinanceiroMensalIpc | null>(null)
  // Nunca exibe números do mês anterior sob o novo mês enquanto o IPC está em voo.
  const resumo = resumoRecebido && periodo && resumoRecebido.periodo.ano === periodo.ano && resumoRecebido.periodo.mes === periodo.mes ? resumoRecebido : null
  const [carregandoMes, setCarregandoMes] = useState(false)
  // Ação em receitas manuais (cadastro, decisão…): relê os meses e o resumo do mês — nunca presume o desfecho.
  const [recargaLocal, setRecarga] = useState(0)
  // Dentro de Despesas, a versão do grupo (decisão na gaveta, mudança na lista) também descarta as leituras mensais — KPIs, pizza, série e destaques
  // nunca ficam com o estado anterior à decisão enquanto a faixa e as listas já mostram o novo.
  const recarga = recargaLocal + (ctx?.versao ?? 0)
  const lerMensal = useLeitorMensal(recarga)
  const { mascarar } = useValoresOcultos()

  useEffect(() => {
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon.financeiro.mesesDisponiveis())
      .then(({ periodos: meses, c6MesesIndeterminados: c6Indeterminado }) => {
        if (cancelado) return
        setMesesDisponiveis(meses)
        setC6MesesIndeterminados(c6Indeterminado)
        if (meses.length === 0) {
          // Nenhum mês (ex.: a única receita manual foi cancelada): sai do mês anterior; leituras em voo são descartadas.
          setPeriodo(null)
          setResumo(null)
          setEstado('vazio')
          Promise.resolve()
            .then(() => window.aureon.financeiro.comprasSemCompetencia())
            .then((n) => {
              if (!cancelado) setComprasSemCompetencia(n)
            })
            .catch(() => {
              // Sem a contagem, a tela mantém o estado vazio comum; nunca inventa um número.
            })
          return
        }
        // Só escolhe o mês na primeira vez (ou se o mês atual sumiu); uma releitura nunca move o usuário de mês.
        // Sem mês escolhido, abre no último mês COMPLETO (mesma escolha de Despesas); sem leitura segura, o mais recente.
        const recente = meses[meses.length - 1]!
        // Usa o MESMO leitor com cache da tela — o mês escolhido é mostrado a partir da mesma leitura que o escolheu (sem reler e sem retrato diferente).
        return (typeof window.aureon?.financeiro?.resumoMensal === 'function' ? escolherMesInicialCompleto([...meses].sort((a, b) => a.ano * 12 + a.mes - (b.ano * 12 + b.mes)), lerMensal) : Promise.resolve(null)).then((escolha) => {
          if (cancelado) return
          setPeriodo((atual) => (atual && meses.some((m) => m.ano === atual.ano && m.mes === atual.mes) ? atual : (escolha?.periodo ?? recente)))
        })
      })
      .catch(() => {
        if (!cancelado) setEstado('erro')
      })
    return () => {
      cancelado = true
    }
  }, [recarga])

  useEffect(() => {
    if (!periodo) return
    let cancelado = false
    setCarregandoMes(true)
    Promise.resolve()
      .then(() => lerMensal(periodo))
      .then((resultado) => {
        if (cancelado) return
        setResumo(resultado)
        setEstado('dados')
        setCarregandoMes(false)
      })
      .catch(() => {
        if (!cancelado) {
          setEstado('erro')
          setCarregandoMes(false)
        }
      })
    return () => {
      cancelado = true
    }
  }, [periodo, lerMensal])

  const primeiroDisponivel = mesesDisponiveis[0] ?? null
  const ultimoDisponivel = mesesDisponiveis[mesesDisponiveis.length - 1] ?? null

  const podeVoltar = periodo !== null && primeiroDisponivel !== null && chavePeriodo(periodo) > chavePeriodo(primeiroDisponivel)
  const podeAvancar = periodo !== null && ultimoDisponivel !== null && chavePeriodo(periodo) < chavePeriodo(ultimoDisponivel)

  const distribuicaoCategorias = resumo?.despesasPorCategoria ?? []
  const totalCategorizadoCentavosExibicao = useMemo(
    () => distribuicaoCategorias.reduce((soma, c) => soma + paraCentavos(c.valor), 0),
    [distribuicaoCategorias]
  )

  // ===== Despesas (auditoria UX 2026-11): pizza que filtra NO LUGAR, detalhe da categoria e retorno do Movimentações =====
  const categoriaFixada = ctx ? ctx.categoriaFixada : null
  const setCategoriaFixada = ctx?.setCategoriaFixada
  const chaveMes = periodo ? `${periodo.ano}-${periodo.mes}:${ctx?.versao ?? 0}` : ''
  const [linhasMes, setLinhasMes] = useState<{ chave: string; linhas: MovimentacaoIpc[] } | 'erro' | null>(null)
  const [avisoCategoria, setAvisoCategoria] = useState<string | null>(null)
  const restaurouRolagem = useRef(false)
  const [abertos, setAbertos] = useState<Record<string, boolean>>({})
  const alternarAberto = (id: string) => (aberto: boolean) => setAbertos((a) => (a[id] === aberto ? a : { ...a, [id]: aberto }))
  useEffect(() => {
    if (!ctx || !periodo || typeof window.aureon?.movimentacoes?.listar !== 'function') return
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon.movimentacoes.listar(periodo))
      .then((linhas) => { if (!cancelado) setLinhasMes({ chave: chaveMes, linhas }) })
      .catch(() => { if (!cancelado) setLinhasMes('erro') })
    return () => { cancelado = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaveMes, ctx !== null])
  const linhasDoMes = linhasMes !== null && linhasMes !== 'erro' && linhasMes.chave === chaveMes ? linhasMes.linhas : null
  const aClassificar = linhasDoMes ? linhasDoMes.filter((m) => !estaClassificada(m)).length : null
  useEffect(() => {
    if (!setCategoriaFixada || !resumo || !categoriaFixada) return
    if (!resumo.despesasPorCategoria.some((c) => c.categoria === categoriaFixada)) {
      setAvisoCategoria(`A categoria ${categoriaFixada} não tem despesas em ${formatarMesAno(resumo.periodo)}; ela foi solta.`)
      setCategoriaFixada(null)
    }
  }, [resumo, categoriaFixada, setCategoriaFixada])
  useEffect(() => {
    if (!categoriaFixada) return
    setAvisoCategoria(null)
  }, [categoriaFixada])
  useEffect(() => {
    if (!setCategoriaFixada || !categoriaFixada) return
    const aoTeclar = (e: KeyboardEvent) => { if (e.key === 'Escape' && !ctx?.gaveta) setCategoriaFixada(null) }
    document.addEventListener('keydown', aoTeclar)
    return () => document.removeEventListener('keydown', aoTeclar)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoriaFixada, ctx?.gaveta, setCategoriaFixada])
  const retorno = ctx?.retorno ?? null
  const limparRetorno = ctx?.setRetorno
  useEffect(() => {
    if (!retorno || !resumo || restaurouRolagem.current) return
    // As seções abaixo ainda estão montando: tenta de novo até a página ter altura para a rolagem de antes (ou desiste depois de ~2 s).
    const alvo = retorno.rolagem
    let tentativas = 0
    const t = setInterval(() => {
      const corpo = document.querySelector('.app-content__corpo')
      if (corpo) corpo.scrollTop = alvo
      tentativas++
      if (!corpo || Math.abs(corpo.scrollTop - alvo) <= 2 || tentativas >= 20) {
        clearInterval(t)
        restaurouRolagem.current = true
        limparRetorno?.(null)
      }
    }, 100)
    return () => clearInterval(t)
  }, [retorno, resumo, limparRetorno])

  if (estado === 'carregando') {
    return <p data-testid="financeiro-carregando">Carregando Financeiro…</p>
  }
  if (estado === 'erro') {
    return <p data-testid="financeiro-erro">Não foi possível carregar o Financeiro.</p>
  }
  if (estado === 'vazio' || !periodo) {
    return (
      <>
      <div className="estado-vazio" data-testid="financeiro-vazio">
        {c6MesesIndeterminados ? (
          <p className="estado-vazio__titulo" data-testid="financeiro-meses-c6-indeterminados">
            Não foi possível ler a escolha de mês da fatura C6. Pode haver meses com fatura C6 que não
            aparecem aqui — isso NÃO significa ausência de movimentações, e sim que a leitura falhou.
          </p>
        ) : comprasSemCompetencia > 0 ? (
          <>
            <p className="estado-vazio__titulo" data-testid="financeiro-vazio-compras-sem-competencia">
              Existem {comprasSemCompetencia} {comprasSemCompetencia === 1 ? 'compra documental' : 'compras documentais'} sem mês definido, fora de qualquer mês.
            </p>
            <p className="estado-vazio__texto">
              O documento traz dia e mês, sem ano, e o ano não é presumido; por isso nenhum mês aparece aqui. Isso não significa ausência de movimentações.
            </p>
          </>
        ) : (
          <>
            <p className="estado-vazio__titulo">Nenhum mês com movimentações organizadas ainda.</p>
            <p className="estado-vazio__texto">Adicione um extrato ou fatura para ver Entradas, Saídas e Resultado por mês aqui.</p>
          </>
        )}
      </div>
      <AvisoEscopoFaturas testId="financeiro-escopo-faturas" />
      <MovimentacoesManuais periodo={mesCorrente()} mascarar={mascarar} onAlterado={() => setRecarga((n) => n + 1)} />
      <ReceitasManuais periodo={mesCorrente()} mascarar={mascarar} onAlterado={() => setRecarga((n) => n + 1)} />
      </>
    )
  }

  // Filtro de vigência ativo e Santander do mês fora dos totais: sem NENHUMA outra movimentação nos totais, os
  // valores seriam 0,00 por ausência de vigência — nunca apresentados como zero, e sim como indeterminados.
  const totaisIndeterminados = resumo !== null && resumo.vigenciaSantander.totaisSantanderIndeterminados && resumo.movimentacoesNosTotais === 0
  const totaisParciais = resumo !== null && resumo.vigenciaSantander.totaisSantanderIndeterminados && resumo.movimentacoesNosTotais > 0
  const comValores = resumo !== null && resumo.temCobertura && !totaisIndeterminados
  const estadoDoMes = resumo ? estadoMensal(resumo) : null
  const motivos = resumo && estadoDoMes === 'Parcial' ? motivosMensais(resumo) : []

  // Despesas por categoria: um único gráfico (donut) + legenda. O percentual é a razão de cada categoria sobre o total
  // CATEGORIZADO EXIBIDO (apresentação do gráfico; o contrato entrega só categoria, quantidade e valor).
  const itensCategorias: ItemDonut[] = distribuicaoCategorias.map((c, i) => ({
    chave: c.categoria,
    rotulo: c.categoria,
    valor: c.valor,
    percentual: totalCategorizadoCentavosExibicao > 0 ? (paraCentavos(c.valor) / totalCategorizadoCentavosExibicao) * 100 : null,
    cor: PALETA_COMPOSICAO[i % PALETA_COMPOSICAO.length]!,
    arco: paraCentavos(c.valor) > 0,
    detalhe: `${c.quantidade} ${c.quantidade === 1 ? 'mov.' : 'movs.'}`
  }))

  const verMovimentacoes =
    resumo && resumo.temCobertura ? (
      <button type="button" className="botao-link financeiro__ver-movimentacoes" data-testid="financeiro-ver-movimentacoes" onClick={() => onNavigate('movimentacoes', { periodo })}>
        Ver movimentações de {formatarMesAno(periodo)} →
      </button>
    ) : null

  const qualidade =resumo && (
        <QualidadeDoMes testId="financeiro-qualidade">
      {/* Os mesmos avisos que Movimentações monta para o mesmo mês */}
      <AvisosDoMes resumo={resumo} prefixo="financeiro" mascarar={mascarar} onResolverCartoes={() => onNavigate('movimentacoes')} onAbrirPendencias={() => onNavigate('pendencias')} onRetomado={() => setRecarga((n) => n + 1)} />
      <VigenciaSantander vigencia={resumo.vigenciaSantander} testId="financeiro-vigencia" />
      <AvisoEscopoFaturas testId="financeiro-escopo-faturas" />
      {resumo.competenciaC6Indeterminada && (
        <p className="home__nota" data-testid="financeiro-competencia-c6-indeterminada">
          Não foi possível ler a escolha de mês da fatura C6 neste mês. Os totais mostrados são PARCIAIS (do que outras
          instituições confirmaram) — não significam ausência de compras C6.
        </p>
      )}
        </QualidadeDoMes>
      )

  const comPainel = ctx !== null && resumo !== null && !carregandoMes
  const numeros = (
      <section className="modulo fin-mes" data-testid="financeiro-modulo-mes">
        <div className="fin-mes__topo">
          {!ctx && (
          <nav className="financeiro__seletor-mes" aria-label="Selecionar mês" data-testid="financeiro-seletor-mes">
            <button
              type="button"
              aria-label="Mês anterior"
              data-testid="financeiro-mes-anterior"
              disabled={!podeVoltar}
              onClick={() => podeVoltar && setPeriodo(mesAnteriorLocal(periodo))}
            >
              <IconeSeta direcao="esquerda" />
            </button>
            <span className="financeiro__mes-atual" data-testid="financeiro-mes-atual" aria-live="polite">
              {formatarMesAno(periodo)}
            </span>
            <button
              type="button"
              aria-label="Próximo mês"
              data-testid="financeiro-mes-seguinte"
              disabled={!podeAvancar}
              onClick={() => podeAvancar && setPeriodo(mesSeguinteLocal(periodo))}
            >
              <IconeSeta direcao="direita" />
            </button>
          </nav>
          )}
          <div className="fin-mes__lado">
            {estadoDoMes !== null && estadoDoMes !== 'Disponível' && (
              <span className={`fin-mes__estado fin-mes__estado--${estadoDoMes === 'Parcial' ? 'parcial' : 'sem'}`} data-testid="financeiro-estado-mes">
                {estadoDoMes === 'Parcial' ? 'Parcial — não é valor confirmado' : estadoDoMes === 'Indeterminado' ? 'Indeterminado — não é zero' : 'Sem cobertura — não é zero'}
              </span>
            )}
            {!ctx && verMovimentacoes}
          </div>
        </div>
        {motivos.length > 0 && (
          <p className="modulo__nota fin-mes__motivos" data-testid="financeiro-estado-motivos">
            Parcial porque: {motivos.join('; ')}.
          </p>
        )}

        {carregandoMes && (
          <p className="modulo__nota" data-testid="financeiro-carregando-mes">
            Atualizando {formatarMesAno(periodo)}…
          </p>
        )}

        {comValores && resumo && (
          <>
            {totaisParciais && (
              <p className="modulo__nota" data-testid="financeiro-totais-parciais">
                Valores parciais: não incluem o Santander deste mês, cujo extrato em uso ainda não está definido.
              </p>
            )}
            <div className={`fin-mes__valores${ctx ? ' fin-mes__valores--ctx' : ''}`} data-testid="financeiro-resumo">
              <div className="fin-mes__valor fin-mes__valor--entradas">
                <span className="fin-mes__rotulo">Entradas observadas</span>
                <span className="fin-mes__numero fin-mes__numero--entrada" data-testid="financeiro-entradas">
                  <ValorContagemMoeda decimal={resumo.fluxo.entradasValor} texto={mascarar(formatarMoedaExibicao(resumo.fluxo.entradasValor))} animar={!totaisParciais && !carregandoMes} />
                </span>
                <span className="fin-mes__aux">{resumo.fluxo.entradasQuantidade} {resumo.fluxo.entradasQuantidade === 1 ? 'movimentação' : 'movimentações'}</span>
                {resumo.fluxo.estornos && resumo.fluxo.estornos.quantidade > 0 && (
                  <span className="fin-mes__aux" data-testid="financeiro-entradas-estornos">inclui {mascarar(formatarMoedaExibicao(resumo.fluxo.estornos.valor))} de estornos e devoluções</span>
                )}
              </div>
              <div className="fin-mes__valor fin-mes__valor--saidas">
                <span className="fin-mes__rotulo">Saídas observadas</span>
                <span className="fin-mes__numero" data-testid="financeiro-saidas">
                  <ValorContagemMoeda decimal={resumo.fluxo.saidasValor} texto={mascarar(formatarMoedaExibicao(resumo.fluxo.saidasValor))} animar={!totaisParciais && !carregandoMes} />
                </span>
                <span className="fin-mes__aux">{resumo.fluxo.saidasQuantidade} {resumo.fluxo.saidasQuantidade === 1 ? 'movimentação' : 'movimentações'}</span>
              </div>
              {!ctx && resumo.entradasSemFinalidade && resumo.entradasSemFinalidade.quantidade > 0 && (
                <div className="fin-mes__valor" data-testid="financeiro-entradas-sem-finalidade">
                  <span className="fin-mes__rotulo">Entradas sem finalidade identificada</span>
                  <span className="fin-mes__numero fin-mes__numero--sec">{mascarar(formatarMoedaExibicao(resumo.entradasSemFinalidade.valor))}</span>
                  <span className="fin-mes__aux">{resumo.entradasSemFinalidade.quantidade} PIX/TED, já incluídos nas entradas</span>
                </div>
              )}
              {!ctx && resumo.saidasSemFinalidade && resumo.saidasSemFinalidade.quantidade > 0 && (
                <div className="fin-mes__valor" data-testid="financeiro-saidas-sem-finalidade">
                  <span className="fin-mes__rotulo">Saídas sem finalidade identificada</span>
                  <span className="fin-mes__numero fin-mes__numero--sec">{mascarar(formatarMoedaExibicao(resumo.saidasSemFinalidade.valor))}</span>
                  <span className="fin-mes__aux">{resumo.saidasSemFinalidade.quantidade} PIX/TED, já incluídos nas saídas</span>
                </div>
              )}
              <div className="fin-mes__valor fin-mes__valor--resultado" data-insight-alvo="despesas-resultado">
                <span className="fin-mes__rotulo">Resultado do mês</span>
                <span className="fin-mes__numero fin-mes__numero--sec" data-testid="financeiro-resultado">
                  <ValorContagemMoeda decimal={resumo.fluxo.resultadoValor} texto={mascarar(formatarMoedaExibicao(resumo.fluxo.resultadoValor))} animar={!totaisParciais && !carregandoMes} />
                </span>
                <span className="fin-mes__aux">Entradas − Saídas</span>
                {ctx && aClassificar !== null && aClassificar > 0 && (
                  <button type="button" className="botao-link fin-mes__a-classificar" data-testid="financeiro-ver-a-classificar" onClick={() => { ctx.pedirSub('a-classificar'); ctx.navegar('movimentacoes', { periodo }) }}>
                    {aClassificar} a classificar →
                  </button>
                )}
              </div>
            </div>

            {ctx && (
              <div className="fin-mes__sem-final-linha">
                {resumo.entradasSemFinalidade && resumo.entradasSemFinalidade.quantidade > 0 && (
                <div className="fin-mes__valor" data-testid="financeiro-entradas-sem-finalidade">
                  <span className="fin-mes__rotulo">Entradas sem finalidade identificada</span>
                  <span className="fin-mes__numero fin-mes__numero--sec">{mascarar(formatarMoedaExibicao(resumo.entradasSemFinalidade.valor))}</span>
                  <span className="fin-mes__aux">{resumo.entradasSemFinalidade.quantidade} PIX/TED, já incluídos nas entradas</span>
                </div>
              )}
                {resumo.saidasSemFinalidade && resumo.saidasSemFinalidade.quantidade > 0 && (
                <div className="fin-mes__valor" data-testid="financeiro-saidas-sem-finalidade">
                  <span className="fin-mes__rotulo">Saídas sem finalidade identificada</span>
                  <span className="fin-mes__numero fin-mes__numero--sec">{mascarar(formatarMoedaExibicao(resumo.saidasSemFinalidade.valor))}</span>
                  <span className="fin-mes__aux">{resumo.saidasSemFinalidade.quantidade} PIX/TED, já incluídos nas saídas</span>
                </div>
              )}
              </div>
            )}


            <Recolhivel ativo={ctx !== null} aberto={abertos['semantica'] ?? false} aoAlternar={alternarAberto('semantica')} titulo="O que entra em Entradas, Saídas e Resultado" nota="como ler estes números" testId="financeiro-semantica-recolhivel">
              <p className="modulo__nota" data-testid="financeiro-semantica-fluxo">
                Entradas e Saídas observadas são o movimento das contas importadas, depois de retirar transferências entre suas contas, pagamentos de fatura e
                movimentações de investimento já reconhecidos. Créditos e débitos de terceiros entram sem prova de que sejam receita ou despesa — por isso este
                Resultado é o fluxo de caixa observado, não é lucro nem resultado econômico do mês.
              </p>
            </Recolhivel>
            {resumo.fluxo.brutoExtrato && (
              <details className="fin-bruto" data-testid="financeiro-fluxo-bruto">
                <summary>Fluxo bancário bruto do mês (antes das exclusões)</summary>
                <p className="modulo__nota">
                  Tudo o que passou pelos extratos importados: créditos {mascarar(formatarMoedaExibicao(resumo.fluxo.brutoExtrato.creditosValor))} (
                  {resumo.fluxo.brutoExtrato.creditosQuantidade} {resumo.fluxo.brutoExtrato.creditosQuantidade === 1 ? 'movimentação' : 'movimentações'}) · débitos{' '}
                  {mascarar(formatarMoedaExibicao(resumo.fluxo.brutoExtrato.debitosValor))} ({resumo.fluxo.brutoExtrato.debitosQuantidade}{' '}
                  {resumo.fluxo.brutoExtrato.debitosQuantidade === 1 ? 'movimentação' : 'movimentações'}). Inclui transferências entre suas contas, pagamentos de
                  fatura e resgates, que não são receita nem despesa. Serve para conferir com o extrato impresso.
                </p>
              </details>
            )}

            <SalarioIdentificado salario={resumo.fluxo.salarioIdentificado} mascarar={mascarar} testId="financeiro-salario" mostrarAusencia />

            {resumo.fluxo.ambiguosQuantidade > 0 && (
              <p className="modulo__nota" data-testid="financeiro-ambiguos">
                {resumo.fluxo.ambiguosQuantidade} {resumo.fluxo.ambiguosQuantidade === 1 ? 'movimentação' : 'movimentações'} (
                {mascarar(formatarMoedaExibicao(resumo.fluxo.ambiguosValor))}) ainda sem direção financeira confirmada — não
                entram em Entradas, Saídas ou Resultado.
              </p>
            )}

            <div className="fin-mes__comparativo" data-testid="financeiro-comparativo">
              {resumo.comparativo.disponivel ? (
                <>
                <p className="modulo__nota">
                  <b>Variação sobre o mês anterior</b> · Entradas{' '}
                  <span className="fin-mes__delta">{mascarar(formatarMoedaExibicao(resumo.comparativo.entradasDeltaValor))}</span> · Saídas{' '}
                  <span className="fin-mes__delta">{mascarar(formatarMoedaExibicao(resumo.comparativo.saidasDeltaValor))}</span> · Resultado{' '}
                  <span className="fin-mes__delta">{mascarar(formatarMoedaExibicao(resumo.comparativo.resultadoDeltaValor))}</span>
                  {resumo.comparativo.parcial && (
                    <span className="fin-mes__parcial" data-testid="financeiro-comparativo-parcial">
                      {' '}· <b>Parcial:</b> neste mês ou no anterior, {textoParcial(resumo.comparativo.parcial.motivos)}.
                    </span>
                  )}
                </p>
                {comValores && resumo.comparativo.categorias && resumo.comparativo.categorias.length > 0 && (
                  <Recolhivel ativo={ctx !== null} aberto={abertos['mudou'] ?? false} aoAlternar={alternarAberto('mudou')} titulo="O que mudou por categoria" nota="comparado ao mês anterior" testId="financeiro-mudou-recolhivel" alvo="despesas-mudancas">
                  <ListaMudancas
                    rotulo="O que mudou por categoria"
                    testId="financeiro-comparativo-categorias"
                    chave={`${periodo.ano}-${periodo.mes}`}
                    itens={resumo.comparativo.categorias.map((c) => ({
                      chave: c.categoria,
                      nome: c.categoria,
                      sentido: c.sentido,
                      detalhe: `${mascarar(formatarMoedaExibicao(c.anterior))} → ${mascarar(formatarMoedaExibicao(c.atual))}`,
                      valor: (
                        <>
                          <b>{c.sentido === 'mais' ? 'gastou mais' : 'gastou menos'}</b> {mascarar(formatarMoedaExibicao(c.variacao))}
                        </>
                      ),
                      testId: `financeiro-comparativo-categoria-${c.categoria}`,
                      // Dentro de Despesas, clicar na linha fixa a categoria na pizza (o mesmo clique da pizza).
                      aoAbrir: ctx
                        ? () => {
                            ctx.setCategoriaFixada(c.categoria)
                            focarAlvo('despesas-categorias')
                          }
                        : undefined
                    }))}
                  />
                  </Recolhivel>
                )}
                </>
              ) : (
                <p className="modulo__nota" data-testid="financeiro-comparativo-indisponivel">
                  <b>Variação indisponível.</b>{' '}
                  {resumo.comparativo.motivo === 'periodo_anterior_sem_cobertura'
                    ? `Sem movimentações organizadas para ${formatarMesAno(resumo.comparativo.periodoAnterior)} — não há base para comparar.`
                    : resumo.comparativo.motivo === 'promocao_incompleta'
                      ? 'Indisponível enquanto o processamento estiver pendente ou não verificado.'
                      : resumo.comparativo.motivo === 'vigencia_em_conflito'
                        ? 'Indisponível enquanto os extratos Santander deste mês estiverem em conflito.'
                        : resumo.comparativo.motivo === 'vigencia_nao_confirmada'
                          ? 'Indisponível enquanto a versão em uso dos extratos Santander deste mês ou do mês anterior não estiver definida.'
                          : resumo.comparativo.motivo === 'competencia_itau_nao_confirmada'
                            ? 'Indisponível enquanto o mês das compras Itaú deste mês ou do mês anterior não puder ser verificado.'
                            : resumo.comparativo.motivo === 'competencia_c6_nao_confirmada'
                              ? 'Indisponível enquanto a escolha de mês da fatura C6 deste mês ou do mês anterior não puder ser lida.'
                              : 'Sem cobertura suficiente deste mês para comparar.'}
                </p>
              )}
            </div>
          </>
        )}

        {resumo && !resumo.temCobertura && (
          <div className="estado-vazio" data-testid="financeiro-sem-cobertura">
            <p className="estado-vazio__titulo">Sem movimentações organizadas para {formatarMesAno(periodo)}.</p>
            <p className="estado-vazio__texto">
              Isso não significa Entradas ou Saídas iguais a zero — significa que nenhuma movimentação de extrato ou fatura foi
              organizada para este mês. As receitas identificadas (proventos recebidos) são mostradas abaixo, com a situação de cada fonte.
            </p>
            {resumo.despesasIdentificadas.cobertura.comprasFaturaItauSemCompetencia > 0 && (
              <p className="estado-vazio__texto" data-testid="financeiro-sem-cobertura-compras-fora-do-mes">
                Existem compras documentais sem mês definido, fora de qualquer mês — veja o aviso de leitura abaixo.
              </p>
            )}
          </div>
        )}

        {resumo && resumo.temCobertura && totaisIndeterminados && (
          <div className="estado-vazio" data-testid="financeiro-totais-indeterminados">
            <p className="estado-vazio__titulo">Entradas, Saídas, Resultado e Salário de {formatarMesAno(periodo)} estão indeterminados.</p>
            <p className="estado-vazio__texto">
              {resumo.vigenciaSantander.estado === 'indeterminada'
                ? 'Não foi possível ler ou verificar os dados deste mês. Isso não significa valores iguais a zero nem ausência de movimentações: nenhum valor é apresentado até a leitura funcionar.'
                : 'Este mês tem movimentações do Santander, mas o Aureon ainda não sabe qual extrato vale. Isso não significa valores iguais a zero: nenhum valor é apresentado até a versão em uso ser definida.'}
            </p>
          </div>
        )}
      </section>
  )
  const categoria = comValores && resumo && distribuicaoCategorias.length > 0 && (
          <section className="modulo" data-testid="financeiro-despesas-categoria" data-insight-alvo="despesas-categorias">
            <div className="modulo__cab">
              <h2>Despesas por categoria</h2>
              <span className="modulo__leg">saídas confirmadas com categoria identificada</span>
            </div>
            <DonutComposicao modo3d
              itens={itensCategorias}
              centroPadrao={{
                rotulo: 'Total categorizado',
                valor: (totalCategorizadoCentavosExibicao / 100).toFixed(2),
                detalhe: `${itensCategorias.length} ${itensCategorias.length === 1 ? 'categoria' : 'categorias'}`
              }}
              mascarar={mascarar}
              fixa={ctx ? ctx.categoriaFixada : null}
              aoAlternar={(categoria) => (ctx ? ctx.setCategoriaFixada(ctx.categoriaFixada === categoria ? null : categoria) : onNavigate('movimentacoes', { periodo, categoria }))}
              testIds={{ legenda: 'financeiro-categorias-legenda', centro: 'financeiro-categorias-centro', item: (i) => `financeiro-categoria-${i.rotulo}` }}
            />
            {ctx && avisoCategoria && <p className="modulo__nota" role="status" data-testid="despesas-categoria-solta">{avisoCategoria}</p>}
            {ctx && categoriaFixada && distribuicaoCategorias.some((c) => c.categoria === categoriaFixada) ? (
              <DetalheCategoria
                categoria={categoriaFixada}
                mesRotulo={formatarMesAno(periodo).toLowerCase()}
                quantidade={distribuicaoCategorias.find((c) => c.categoria === categoriaFixada)!.quantidade}
                valorFormatado={mascarar(formatarMoedaExibicao(distribuicaoCategorias.find((c) => c.categoria === categoriaFixada)!.valor))}
                percentual={(() => {
                  const p = itensCategorias.find((i) => i.chave === categoriaFixada)?.percentual
                  return p == null ? null : `${p.toFixed(1).replace('.', ',')}%`
                })()}
                linhas={linhasDoMes}
                carregando={linhasMes === null || (linhasMes !== 'erro' && linhasMes.chave !== chaveMes)}
                erro={linhasMes === 'erro'}
                mascarar={mascarar}
                onSoltar={() => ctx.setCategoriaFixada(null)}
                onVer={() => {
                  const corpo = document.querySelector('.app-content__corpo')
                  ctx.setRetorno({ categoria: categoriaFixada, rolagem: corpo ? corpo.scrollTop : 0 })
                  ctx.navegar('movimentacoes', { periodo, categoria: categoriaFixada })
                }}
              />
            ) : (
              <p className="modulo__nota">
                {ctx ? 'Clique numa categoria para ver o detalhe.' : 'Clique numa categoria para ver as movimentações do mês.'} Percentual = parte do total categorizado.
              </p>
            )}
          </section>
        )
  const serie = <SerieMensal meses={mesesDisponiveis} selecionado={periodo} selecionar={setPeriodo} ler={lerMensal} mascarar={mascarar} />
  const estabelecimentos = comValores && resumo?.gastosPorEstabelecimento && <GastosPorEstabelecimento gastos={resumo.gastosPorEstabelecimento} mascarar={mascarar} />
  const cartaoSemDetalhe = comValores && resumo && <CartaoSemDetalhe dados={resumo.cartaoSemDetalhamento} mascarar={mascarar} />
  const avisos = resumo && <AvisosDespesas despesas={resumo.despesasIdentificadas} coberturaItauFatura={resumo.coberturaItauFatura} />
  const receitas = resumo && (
        <Recolhivel ativo={ctx !== null} aberto={abertos['ident'] ?? false} aoAlternar={alternarAberto('ident')} titulo="Receitas identificadas" nota="parcial · abrir" testId="financeiro-identificadas-recolhivel">
          <section className="fin-ident" data-testid="financeiro-identificadas">
            <ReceitasIdentificadas receitas={resumo.receitasIdentificadas} mascarar={mascarar} />
          </section>
        </Recolhivel>
      )
  const outras = comValores && resumo && resumo.outrasMovimentacoes.length > 0 && (
        <Recolhivel ativo={ctx !== null} aberto={abertos['outras'] ?? false} aoAlternar={alternarAberto('outras')} titulo="Outras movimentações financeiras do mês" nota="não é consumo" testId="financeiro-outras-recolhivel">
        <section className="modulo fin-outras" data-testid="financeiro-outras-movimentacoes">
          <div className="modulo__cab">
            <h2>Outras movimentações financeiras do mês</h2>
            <span className="modulo__leg">não é consumo</span>
          </div>
          <p className="modulo__nota">Não são despesa nem receita. Ficam fora de Entradas, Saídas e Resultado.</p>
          {resumo.outrasMovimentacoes.some((item) => item.tipoEconomico === 'AporteInvestimento') && (
            <p className="modulo__nota" data-testid="financeiro-nota-aporte">
              Aportes em investimentos saem da conta, mas não são despesa de consumo. Não aumentam o patrimônio por si: ele continua baseado nas posições comprovadas por documento.
            </p>
          )}
          <ul className="fin-lista">
            {resumo.outrasMovimentacoes.map((item) => (
              <li key={item.tipoEconomico} data-testid={`financeiro-outra-movimentacao-${item.tipoEconomico}`}>
                <span>{ROTULO_TIPO_ECONOMICO[item.tipoEconomico] ?? item.tipoEconomico}</span>
                <span>
                  {mascarar(formatarMoedaExibicao(item.valor))} • {item.quantidade} {item.quantidade === 1 ? 'mov.' : 'movs.'}
                </span>
              </li>
            ))}
          </ul>
        </section>
        </Recolhivel>
      )
  const manuais = <ReceitasManuais periodo={periodo} mascarar={mascarar} onAlterado={() => setRecarga((n) => n + 1)} />

  if (!ctx) return (
    <div className="financeiro">
      {c6MesesIndeterminados && (
        <p className="home__nota" data-testid="financeiro-meses-c6-indeterminados">
          Não foi possível ler a escolha de mês da fatura C6 ao montar o seletor de meses abaixo. Pode
          haver mês com fatura C6 que não aparece nele — nunca significa ausência confirmada de movimentações.
        </p>
      )}
      {numeros}
      <AjudaConceitos testId="financeiro-ajuda-conceitos" />
      {qualidade}
      <div>{categoria}{serie}</div>
      {estabelecimentos}
      {cartaoSemDetalhe}
      {avisos}
      {receitas}
      {outras}
      <MovimentacoesManuais periodo={periodo} mascarar={mascarar} onAlterado={() => setRecarga((n) => n + 1)} />
      {manuais}
    </div>
  )
  const cartoes = {
    'financeiro-modulo-mes': numeros,
    'financeiro-despesas-categoria': categoria,
    'financeiro-serie-mensal': serie,
    'insights-despesas': comPainel && resumo ? <InsightsDespesas resumo={resumo} meses={mesesDisponiveis} ler={lerMensal} /> : null,
    'financeiro-estabelecimentos': estabelecimentos,
    'financeiro-cartao-sem-detalhe': cartaoSemDetalhe,
    'financeiro-identificadas-recolhivel': receitas,
    'financeiro-outras-recolhivel': outras,
    'receitas-manuais': manuais,
  }
  return (
    <div className="financeiro">
      {ctx && (
        <FaixaDespesas>
          {qualidade}
          {verMovimentacoes}
        </FaixaDespesas>
      )}
      {c6MesesIndeterminados && (
        <p className="home__nota" data-testid="financeiro-meses-c6-indeterminados">
          Não foi possível ler a escolha de mês da fatura C6 ao montar o seletor de meses abaixo. Pode
          haver mês com fatura C6 que não aparece nele — nunca significa ausência confirmada de movimentações.
        </p>
      )}
      {avisos}
      {resumo
        ? <GradeDespesas resumo={resumo} meses={mesesDisponiveis} ler={lerMensal} cartoes={cartoes} complementosVisiveis={comPainel} />
        : <>{numeros}{categoria}{serie}{estabelecimentos}{cartaoSemDetalhe}{receitas}{outras}{manuais}</>}
    </div>
  )
}

/** Revelação progressiva do Resumo: com o contexto de Despesas o bloco fica recolhido por padrão (mesmo conteúdo, mesmos testids); sem contexto aparece como sempre apareceu. */
function Recolhivel({ ativo, aberto, aoAlternar, titulo, nota, testId, alvo, children }: { ativo: boolean; aberto: boolean; aoAlternar: (aberto: boolean) => void; titulo: string; nota: string; testId: string; alvo?: string; children: ReactNode }) {
  if (!ativo) return <>{children}</>
  return (
    <details className="rec" data-testid={testId} data-insight-alvo={alvo} open={aberto} onToggle={(e) => aoAlternar((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        {titulo} <span>{nota}</span>
      </summary>
      <div className="rec__corpo">{children}</div>
    </details>
  )
}

function mesCorrente(): PeriodoIpc {
  const agora = new Date()
  return { ano: agora.getFullYear(), mes: agora.getMonth() + 1 }
}
