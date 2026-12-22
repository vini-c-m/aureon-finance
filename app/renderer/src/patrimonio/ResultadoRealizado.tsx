import { useEffect, useState } from 'react'
import { contagem } from './pluralizar'
import type { OperacaoResultadoRealizadoIpc, PeriodoIpc, ResultadoRealizadoMensalIpc } from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMesAno, formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { VerDetalhes } from './VerDetalhes'
import { usePatrimonio } from './PatrimonioContexto'

/** Só formatação visual (vírgula pt-BR) do `percentualResultado` já declarado pela fonte — nunca recalcula o número. */
function formatarPercentualExibicao(percentual: number): string {
  return percentual.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/**
 * Resultado Realizado mensal (
 *  Item 2). NUNCA "Minha Rentabilidade" — nome reservado
 *  para quando existir rentabilidade
 * verdadeira da carteira; enquanto só esta capacidade existir, todo texto
 * desta tela usa "Resultado Realizado" e deixa explícito que não é
 * rentabilidade percentual. Consolidado-only: a fonte (Operações
 * Finalizadas) nunca prova titularidade por operação — nenhum seletor
 * titulares A e B aqui.
 *
 * Todo número exibido vem PRONTO da aplicação (`obterResultadoRealizadoMensal`)
 * — este componente nunca soma, subtrai ou reinterpreta sinal. `perdasRealizadas`
 * chega como magnitude positiva; a UI só decide o RÓTULO ("Perdas realizadas"),
 * nunca antepõe um sinal.
 */

type Estado = 'carregando' | 'sem-vigente' | 'dados' | 'erro'

function chavePeriodo(p: PeriodoIpc): number {
  return p.ano * 12 + p.mes
}

function IconeSetaMes({ direcao }: { direcao: 'esquerda' | 'direita' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={direcao === 'esquerda' ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} />
    </svg>
  )
}

/**
 * Classificação puramente de APRESENTAÇÃO a partir do sinal já resolvido pelo backend
 * (`resultadoLiquido` é uma string decimal exata, `formatarDinheiro`) — nunca recalcula o
 * valor, só inspeciona o primeiro caractere para escolher uma classe CSS, mesmo princípio já
 * usado por `formatarMoedaExibicao`.
 */
function classeSinal(valorDecimal: string): 'resultado-realizado__valor--ganho' | 'resultado-realizado__valor--prejuizo' | 'resultado-realizado__valor--neutro' {
  if (valorDecimal.startsWith('-')) return 'resultado-realizado__valor--prejuizo'
  if (Number(valorDecimal) === 0) return 'resultado-realizado__valor--neutro'
  return 'resultado-realizado__valor--ganho'
}

function LinhaOperacao({ operacao }: { operacao: OperacaoResultadoRealizadoIpc }) {
  const [expandida, setExpandida] = useState(false)
  const { mascarar } = useValoresOcultos()
  return (
    <li className="patrimonio__linha resultado-realizado__linha" data-testid={`resultado-realizado-operacao-${operacao.id}`}>
      <div className="patrimonio__linha-principal">
        <span className="patrimonio__linha-nome">
          {formatarDataExibicao(operacao.data)} <strong>{operacao.ativo}</strong>
        </span>
        <span className="patrimonio__linha-meta">
          {operacao.operacao}
          <span aria-hidden="true"> • </span>
          {operacao.tipo}
          <span aria-hidden="true"> • </span>
          {operacao.corretora}
        </span>
      </div>
      <span className={`patrimonio__linha-valor ${classeSinal(operacao.resultado)}`} data-testid={`resultado-realizado-operacao-${operacao.id}-resultado`}>
        {mascarar(formatarMoedaExibicao(operacao.resultado))}
        <span className="resultado-realizado__percentual" data-testid={`resultado-realizado-operacao-${operacao.id}-percentual`}>
          {' '}
          ({formatarPercentualExibicao(operacao.percentualResultado)}%)
        </span>
      </span>
      <button
        type="button"
        className="botao-link resultado-realizado__expandir"
        data-testid={`resultado-realizado-operacao-${operacao.id}-expandir`}
        onClick={() => setExpandida((atual) => !atual)}
      >
        {expandida ? 'Ocultar detalhe' : 'Detalhe'}
      </button>
      {expandida && (
        <dl className="resultado-realizado__detalhe" data-testid={`resultado-realizado-operacao-${operacao.id}-detalhe`}>
          <dt>Ativo</dt>
          <dd>{operacao.ativo}</dd>
          <dt>Operação</dt>
          <dd>{operacao.operacao}</dd>
          <dt>Tipo</dt>
          <dd>{operacao.tipo}</dd>
          <dt>Corretora</dt>
          <dd>{operacao.corretora}</dd>
        </dl>
      )}
    </li>
  )
}

/** `periodoControlado`: dentro do grupo Patrimônio o mês vem da barra de abas e o seletor próprio some. Sem ele, a tela mantém o seletor que sempre teve. */
export function ResultadoRealizado({ periodoControlado }: { periodoControlado?: PeriodoIpc | null } = {}) {
  const ctxPatrimonio = usePatrimonio()
  const [estado, setEstado] = useState<Estado>('carregando')
  const [periodosDisponiveis, setPeriodosDisponiveis] = useState<PeriodoIpc[]>([])
  const [periodoLocal, setPeriodo] = useState<PeriodoIpc | null>(null)
  const periodo = periodoControlado !== undefined ? periodoControlado : periodoLocal
  const [mensal, setMensal] = useState<ResultadoRealizadoMensalIpc | null>(null)
  const [carregandoMes, setCarregandoMes] = useState(false)
  const [mostrarTodasOperacoes, setMostrarTodasOperacoes] = useState(false)
  const { mascarar } = useValoresOcultos()

  useEffect(() => {
    let cancelado = false
    setEstado('carregando')
    Promise.resolve()
      .then(() => window.aureon.resultadoRealizado.periodosDisponiveis())
      .then((resultado) => {
        if (cancelado) return
        if (!resultado.vigente) {
          setEstado('sem-vigente')
          return
        }
        setPeriodosDisponiveis(resultado.periodos)
        if (resultado.periodos.length === 0) {
          // Nunca deveria ocorrer (recusa snapshot vigente sem nenhuma operação) — defensivo.
          setEstado('sem-vigente')
          return
        }
        setPeriodo(resultado.periodos[resultado.periodos.length - 1]!)
      })
      .catch(() => {
        if (!cancelado) setEstado('erro')
      })
    return () => {
      cancelado = true
    }
  }, [])

  useEffect(() => {
    if (!periodo) return
    let cancelado = false
    setCarregandoMes(true)
    Promise.resolve()
      .then(() => window.aureon.resultadoRealizado.mensal(periodo))
      .then((resultado) => {
        if (cancelado) return
        if (!resultado.vigente) {
          // O vigente pode ter deixado de existir entre as duas chamadas (raro, single-user
          // desktop) — nunca mostra dado obsoleto, volta ao estado explícito de indisponibilidade.
          setEstado('sem-vigente')
          setCarregandoMes(false)
          return
        }
        setMensal(resultado)
        setEstado('dados')
        setCarregandoMes(false)
        setMostrarTodasOperacoes(false)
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
  }, [periodo])

  const primeiroDisponivel = periodosDisponiveis[0] ?? null
  const ultimoDisponivel = periodosDisponiveis[periodosDisponiveis.length - 1] ?? null
  const podeVoltar = periodo !== null && primeiroDisponivel !== null && chavePeriodo(periodo) > chavePeriodo(primeiroDisponivel)
  const podeAvancar = periodo !== null && ultimoDisponivel !== null && chavePeriodo(periodo) < chavePeriodo(ultimoDisponivel)

  function irParaMesAnterior() {
    if (!podeVoltar || !periodo) return
    const indiceAtual = periodosDisponiveis.findIndex((p) => chavePeriodo(p) === chavePeriodo(periodo))
    if (indiceAtual > 0) setPeriodo(periodosDisponiveis[indiceAtual - 1]!)
  }
  function irParaMesSeguinte() {
    if (!podeAvancar || !periodo) return
    const indiceAtual = periodosDisponiveis.findIndex((p) => chavePeriodo(p) === chavePeriodo(periodo))
    if (indiceAtual >= 0 && indiceAtual < periodosDisponiveis.length - 1) setPeriodo(periodosDisponiveis[indiceAtual + 1]!)
  }

  const notaConceito = (
    <p className="patrimonio__nota-compacta resultado-realizado__nota-conceito" data-testid="resultado-realizado-nota-conceito">
      Ganho ou perda de compras e vendas já encerradas. <b>Não é rentabilidade nem proventos.</b>{' '}
      {mensal && mensal.vigente && mensal.titularDeclarado ? (
        <span className="pr-chip" data-testid="resultado-realizado-titular">Titular: {mensal.titularDeclarado} (informado por você).</span>
      ) : (
        <span className="pr-chip" data-testid="resultado-realizado-titular">
          Consolidado: a fonte não identifica o titular.{' '}
          {ctxPatrimonio ? (
            <button type="button" className="botao-link" data-testid="resultado-realizado-informar-titular" onClick={() => ctxPatrimonio.abrirGaveta('fontes')}>
              Informar titular →
            </button>
          ) : (
            <>Você pode informar o titular em “Titularidade das fontes”.</>
          )}
        </span>
      )}
    </p>
  )

  if (estado === 'carregando') {
    return (
      <section className="card resultado-realizado" data-testid="resultado-realizado">
        <h2>Resultado Realizado</h2>
        <p data-testid="resultado-realizado-carregando">Carregando Resultado Realizado…</p>
      </section>
    )
  }

  if (estado === 'erro') {
    return (
      <section className="card resultado-realizado" data-testid="resultado-realizado">
        <h2>Resultado Realizado</h2>
        <p className="estado-vazio__texto" data-testid="resultado-realizado-erro">
          Não foi possível carregar o Resultado Realizado agora. Tente novamente mais tarde.
        </p>
      </section>
    )
  }

  if (estado === 'sem-vigente') {
    return (
      <section className="card resultado-realizado" data-testid="resultado-realizado">
        <h2>Resultado Realizado</h2>
        {notaConceito}
        <div className="estado-vazio" data-testid="resultado-realizado-sem-vigente">
          <p className="estado-vazio__titulo">Resultado Realizado indisponível.</p>
          <p className="estado-vazio__texto">
            Importe o documento “Operações Finalizadas” para ver o resultado mês a mês.
          </p>
        </div>
      </section>
    )
  }

  if (!periodo || !mensal || !mensal.vigente) return null // guarda de tipo — nunca alcançado nos estados acima

  const semOperacoesNoMes = mensal.quantidadeTotalOperacoes === 0

  const LIMITE_OPERACOES_COMPACTO = 10
  const operacoesTruncadas = !mostrarTodasOperacoes && mensal.operacoes.length > LIMITE_OPERACOES_COMPACTO
  const operacoesParaMostrar = operacoesTruncadas ? mensal.operacoes.slice(0, LIMITE_OPERACOES_COMPACTO) : mensal.operacoes

  return (
    <section className="card resultado-realizado" data-testid="resultado-realizado">
      <div className="resumo-carteira__cabecalho">
        <h2>Resultado Realizado</h2>
        {periodoControlado === undefined && (
        <nav className="financeiro__seletor-mes" aria-label="Selecionar mês" data-testid="resultado-realizado-seletor-mes">
          <button type="button" aria-label="Mês anterior" data-testid="resultado-realizado-mes-anterior" disabled={!podeVoltar} onClick={irParaMesAnterior}>
            <IconeSetaMes direcao="esquerda" />
          </button>
          <span className="financeiro__mes-atual" data-testid="resultado-realizado-mes-atual" aria-live="polite">
            {formatarMesAno(periodo)}
          </span>
          <button type="button" aria-label="Próximo mês" data-testid="resultado-realizado-mes-seguinte" disabled={!podeAvancar} onClick={irParaMesSeguinte}>
            <IconeSetaMes direcao="direita" />
          </button>
        </nav>
        )}
      </div>

      {notaConceito}

      {carregandoMes && (
        <p className="home__nota" data-testid="resultado-realizado-carregando-mes">
          Atualizando {formatarMesAno(periodo)}…
        </p>
      )}

      {semOperacoesNoMes ? (
        <div className="estado-vazio" data-testid="resultado-realizado-mes-sem-operacoes">
          <p className="estado-vazio__titulo">
            Nenhuma operação em {formatarMesAno(periodo)}. <span className="pr-zero-confirmado">R$ 0,00 é o resultado real</span>
          </p>
          <p className="estado-vazio__texto">
            A versão em uso de Operações Finalizadas existe, mas não tem nenhuma operação registrada neste mês: não é ausência de dado.
          </p>
        </div>
      ) : (
        <>
          <div className="resultado-realizado__resumo" data-testid="resultado-realizado-resumo">
            <div className="resultado-realizado__resumo-item resultado-realizado__resumo-item--destaque">
              <span className="resultado-realizado__resumo-rotulo">Resultado líquido realizado</span>
              <span className={`card__numero ${classeSinal(mensal.resultadoLiquido)}`} data-testid="resultado-realizado-liquido">
                {mascarar(formatarMoedaExibicao(mensal.resultadoLiquido))}
              </span>
            </div>
            <div className="resultado-realizado__resumo-item">
              <span className="resultado-realizado__resumo-rotulo">Ganhos realizados</span>
              <span className="card__numero card__numero--compacto resultado-realizado__valor--ganho" data-testid="resultado-realizado-ganhos">
                {mascarar(formatarMoedaExibicao(mensal.ganhosRealizados))}
              </span>
              <span className="patrimonio__nota-compacta">{contagem(mensal.quantidadeOperacoesGanho, 'operação', 'operações')}</span>
            </div>
            <div className="resultado-realizado__resumo-item">
              <span className="resultado-realizado__resumo-rotulo">Perdas realizadas</span>
              <span className="card__numero card__numero--compacto resultado-realizado__valor--prejuizo" data-testid="resultado-realizado-perdas">
                {mascarar(formatarMoedaExibicao(mensal.perdasRealizadas))}
              </span>
              <span className="patrimonio__nota-compacta">{contagem(mensal.quantidadeOperacoesPerda, 'operação', 'operações')}</span>
            </div>
            <div className="resultado-realizado__resumo-item">
              <span className="resultado-realizado__resumo-rotulo">Operações no mês</span>
              <span className="card__numero card__numero--compacto" data-testid="resultado-realizado-total-operacoes">
                {mensal.quantidadeTotalOperacoes}
              </span>
              {mensal.quantidadeOperacoesZero > 0 && (
                <span className="patrimonio__nota-compacta">{mensal.quantidadeOperacoesZero} com resultado zero</span>
              )}
            </div>
          </div>

          <VerDetalhes testId="resultado-realizado-detalhes">
            <table className="ver-detalhes__tabela" data-testid="resultado-realizado-detalhes-tabela">
              <caption className="patrimonio__nota-compacta">Por tipo declarado na fonte, em {formatarMesAno(periodo)} (nunca a categoria patrimonial)</caption>
              <thead>
                <tr>
                  <th scope="col">Tipo</th>
                  <th scope="col">Operações</th>
                  <th scope="col">Resultado líquido</th>
                </tr>
              </thead>
              <tbody>
                {mensal.distribuicaoPorTipo.map((d) => (
                  <tr key={d.tipo}>
                    <td>{d.tipo}</td>
                    <td>{d.quantidadeOperacoes}</td>
                    <td className={classeSinal(d.resultadoLiquido)}>{mascarar(formatarMoedaExibicao(d.resultadoLiquido))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </VerDetalhes>

          <div className="pr-secundario">
          {mensal.distribuicaoPorTipo.length > 1 && (
            <div className="resultado-realizado__distribuicao" data-testid="resultado-realizado-distribuicao-tipo">
              <p className="patrimonio__nota-compacta">Por tipo declarado na fonte (nunca a categoria patrimonial):</p>
              <ul className="distribuicao-categorias">
                {mensal.distribuicaoPorTipo.map((d) => (
                  <li key={d.tipo} data-testid={`resultado-realizado-tipo-${d.tipo}`}>
                    <div className="distribuicao-categorias__cabecalho">
                      <span>
                        {d.tipo} <span className="patrimonio__nota-compacta">({d.quantidadeOperacoes})</span>
                      </span>
                      <span className={classeSinal(d.resultadoLiquido)}>{mascarar(formatarMoedaExibicao(d.resultadoLiquido))}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="patrimonio__secao-cabecalho">
            <h3>Operações do mês</h3>
          </div>
          <ul className="patrimonio__lista-compacta" data-testid="resultado-realizado-operacoes-lista">
            {operacoesParaMostrar.map((operacao) => (
              <LinhaOperacao key={operacao.id} operacao={operacao} />
            ))}
          </ul>
          {operacoesTruncadas && (
            <button
              type="button"
              className="botao-link patrimonio__ver-todas"
              data-testid="resultado-realizado-ver-todas-operacoes"
              onClick={() => setMostrarTodasOperacoes(true)}
            >
              Ver todas as {mensal.operacoes.length} operações →
            </button>
          )}
          </div>
        </>
      )}
    </section>
  )
}
