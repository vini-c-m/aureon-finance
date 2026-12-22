import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import { contagem } from './pluralizar'
import { useEffect, useRef, useState } from 'react'
import { EVENTO_PENDENCIAS_MUDARAM } from '../home/useDecisoesPendentes'
import type {
  AtivoRendaIpc,
  PeriodoIpc,
  PeriodosRendasRecebidasIpc,
  RendaRecebidaIpc,
  RendasRecebidasMensalIpc,
  TotalPorNaturezaRendasIpc
} from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMesAno, formatarMoedaExibicao, humanizarGrupoRenda, humanizarNaturezaRenda } from '../format'
import { useValoresOcultos } from '../privacidade'
import { VerDetalhes } from './VerDetalhes'
import { usePatrimonio } from './PatrimonioContexto'

/**
 * Medidor de contas com o mês inteiro coberto: um segmento por conta conhecida, cheio quando o extrato cobre o mês todo.
 * Só desenha as contagens do contrato; acima de 12 contas não desenha (o texto ao lado continua dizendo a contagem).
 */
function MedidorContas({ completas, conhecidas }: { completas: number; conhecidas: number }) {
  if (conhecidas <= 0 || conhecidas > 12 || completas < 0 || completas > conhecidas) return null
  return (
    <span className="pr-medidor" aria-hidden="true">
      {Array.from({ length: conhecidas }, (_, i) => (
        <span key={i} className={i < completas ? 'pr-medidor__seg pr-medidor__seg--cheio' : 'pr-medidor__seg'} />
      ))}
    </span>
  )
}

/**
 * Meus Proventos — subseção de
 * Investimentos e Patrimônio. Consome EXCLUSIVAMENTE
 * `window.aureon.rendasRecebidas` (Conta Corrente BTG, data do crédito): nunca
 * `patrimonio.listarReceitas`, nunca Valores em Trânsito, nunca ledger manual.
 *
 * Nenhum cálculo financeiro aqui: totais, grupos, ativos e períodos chegam
 * prontos do backend (texto decimal exato). O renderer só apresenta, seleciona
 * (mês entre os `periodosDisponiveis`; ativo por igualdade de identificação) e
 * escolhe copy. Visão sempre consolidada — sem titular, sem conta, sem
 * identificador interno.
 *
 * Estados distintos: carregando, erro técnico, identidade de conta bloqueada,
 * sem extrato/cobertura (ausente, com motivo), sem créditos identificados,
 * zero legítimo (cobertura completa) e dados (com cobertura parcial e
 * processamento desatualizado sinalizados, nunca escondidos).
 */

type Estado = 'carregando' | 'erro' | 'pronto'

const chavePeriodo = (p: PeriodoIpc) => `${p.ano}-${p.mes}`

function chaveAtivo(ativo: AtivoRendaIpc): string {
  return ativo.tipo === 'ticker' ? `ticker:${ativo.ticker}` : `texto:${ativo.identificacao}`
}
function rotuloAtivo(ativo: AtivoRendaIpc): string {
  return ativo.tipo === 'ticker' ? ativo.ticker : ativo.identificacao
}

function juntarRotulos(rotulos: string[]): string {
  if (rotulos.length <= 1) return rotulos.join('')
  return `${rotulos.slice(0, -1).join(', ')} e ${rotulos[rotulos.length - 1]}`
}

function Naturezas({ itens, mascarar, prefixo }: { itens: TotalPorNaturezaRendasIpc[]; mascarar: (v: string) => string; prefixo: string }) {
  return (
    <ul className="distribuicao-categorias" data-testid={`${prefixo}-naturezas`}>
      {itens.map((n) => (
        <li key={n.natureza} data-testid={`${prefixo}-natureza-${n.natureza}`}>
          <div className="distribuicao-categorias__cabecalho">
            <span>
              {humanizarNaturezaRenda(n.natureza)} <span className="patrimonio__nota-compacta">({n.quantidade})</span>
            </span>
            <span>{mascarar(formatarMoedaExibicao(n.total))}</span>
          </div>
        </li>
      ))}
    </ul>
  )
}

function LinhaLancamento({ renda, indice, mascarar }: { renda: RendaRecebidaIpc; indice: number; mascarar: (v: string) => string }) {
  return (
    <li className="patrimonio__linha" data-testid={`meus-proventos-lancamento-${indice}`}>
      <div className="patrimonio__linha-principal">
        <span className="patrimonio__linha-nome">
          {formatarDataExibicao(renda.dataCredito)} <strong>{rotuloAtivo(renda.ativo)}</strong>
        </span>
        <span className="patrimonio__linha-meta">{humanizarNaturezaRenda(renda.natureza)}</span>
      </div>
      <span className="patrimonio__linha-valor">{mascarar(formatarMoedaExibicao(renda.valor))}</span>
    </li>
  )
}

/** `periodoControlado`: dentro do grupo Patrimônio o mês vem da barra de abas e o seletor próprio some. Sem ele, a tela mantém o seletor que sempre teve. */
export function MeusProventos({ periodoControlado, recarga = 0 }: { periodoControlado?: PeriodoIpc | null; recarga?: number } = {}) {
  const ctxPatrimonio = usePatrimonio()
  const [estado, setEstado] = useState<Estado>('carregando')
  const [periodos, setPeriodos] = useState<PeriodosRendasRecebidasIpc | null>(null)
  const [periodoLocal, setPeriodo] = useState<PeriodoIpc | null>(null)
  const periodo = periodoControlado !== undefined ? periodoControlado : periodoLocal
  const [mensal, setMensal] = useState<RendasRecebidasMensalIpc | null>(null)
  const [carregandoMes, setCarregandoMes] = useState(false)
  const [ativoSelecionado, setAtivoSelecionado] = useState<string | null>(null)
  const [mostrarTodos, setMostrarTodos] = useState(false)
  const { mascarar } = useValoresOcultos()
  // `recarga` sobe quando uma decisão confirmada muda o que esta leitura mostra (ex.: provento qualificado). A releitura é silenciosa: não volta a "carregando" nem move o usuário de mês.
  const jaLeuPeriodos = useRef(false)
  const periodoJaLido = useRef<string | null>(null)

  useEffect(() => {
    let cancelado = false
    if (!jaLeuPeriodos.current) setEstado('carregando')
    Promise.resolve()
      .then(() => window.aureon.rendasRecebidas.periodosDisponiveis())
      .then((resultado) => {
        if (cancelado) return
        setPeriodos(resultado)
        if (resultado.estado === 'disponivel' && resultado.periodos.length > 0) {
          const ultimo = resultado.periodos[resultado.periodos.length - 1]!
          setPeriodo((atual) => (jaLeuPeriodos.current && atual ? atual : ultimo))
        }
        jaLeuPeriodos.current = true
        setEstado('pronto')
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
    const chavePeriodo = `${periodo.ano}-${periodo.mes}`
    const silencioso = periodoJaLido.current === chavePeriodo
    if (!silencioso) setCarregandoMes(true)
    Promise.resolve()
      .then(() => window.aureon.rendasRecebidas.mensal(periodo))
      .then((resultado) => {
        if (cancelado) return
        setMensal(resultado)
        periodoJaLido.current = chavePeriodo
        if (!silencioso) {
          setAtivoSelecionado(null)
          setMostrarTodos(false)
        }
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
  }, [periodo, recarga])

  // "nenhum crédito" só pode ser afirmado se não houver crédito aguardando qualificação. Leitura própria (só leitura): número, 'erro' (indisponível) ou null (a API não existe neste ambiente).
  const [aguardandoQualificacao, setAguardandoQualificacao] = useState<number | 'erro' | null>(null)
  const [avisosPendencias, setAvisosPendencias] = useState(0)
  useEffect(() => {
    const ouvir = () => setAvisosPendencias((n) => n + 1)
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, ouvir)
    return () => window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, ouvir)
  }, [])
  useEffect(() => {
    let cancelado = false
    const api = window.aureon?.rendasRecebidas
    if (!api?.pendenciasQualificacao) return
    Promise.resolve()
      .then(() => api.pendenciasQualificacao())
      .then((r) => { if (!cancelado) setAguardandoQualificacao(r.estado === 'ok' ? r.pendentes.length : 'erro') })
      .catch(() => { if (!cancelado) setAguardandoQualificacao('erro') })
    return () => { cancelado = true }
  }, [recarga, avisosPendencias])

  const cabecalho = <h2>Meus Proventos</h2>

  if (estado === 'carregando') {
    return (
      <section className="card meus-proventos" data-testid="meus-proventos">
        {cabecalho}
        <AvisoSuspensaoBtg cobertura={mensal?.coberturaBtg ?? periodos?.coberturaBtg} />
        <p data-testid="meus-proventos-carregando">Carregando Meus Proventos…</p>
      </section>
    )
  }

  if (estado === 'erro' || !periodos) {
    return (
      <section className="card meus-proventos" data-testid="meus-proventos">
        {cabecalho}
        <AvisoSuspensaoBtg cobertura={periodos?.coberturaBtg} />
        <p className="estado-vazio__texto" data-testid="meus-proventos-erro">
          Não foi possível carregar Meus Proventos agora. Tente novamente mais tarde.
        </p>
      </section>
    )
  }

  const blocoIdentidadeBloqueada = (
    <div className="estado-vazio" data-testid="meus-proventos-identidade-bloqueada">
      <p className="estado-vazio__titulo">Não foi possível exibir seus proventos.</p>
      <p className="estado-vazio__texto">
        A identificação segura das contas dos extratos está indisponível neste computador. Por segurança, nenhum valor é
        mostrado e novos extratos de conta não são importados até que isso seja resolvido — isto não significa que você
        não recebeu proventos.
      </p>
    </div>
  )

  if (periodos.estado === 'identidade-bloqueada') {
    return (
      <section className="card meus-proventos" data-testid="meus-proventos">
        {cabecalho}
        <AvisoSuspensaoBtg cobertura={periodos?.coberturaBtg} />
        {blocoIdentidadeBloqueada}
      </section>
    )
  }

  if (periodos.estado === 'ausente') {
    return (
      <section className="card meus-proventos" data-testid="meus-proventos">
        {cabecalho}
        <AvisoSuspensaoBtg cobertura={periodos?.coberturaBtg} />
        <div className="estado-vazio" data-testid="meus-proventos-ausente">
          <p className="estado-vazio__titulo">{periodos.coberturaBtg ? 'Nenhum extrato disponível para esta leitura parcial.' : 'Nenhum extrato da conta importado.'}</p>
          <p className="estado-vazio__texto">
            Importe o extrato mensal da Conta Corrente BTG para ver os proventos recebidos, mês a mês.
          </p>
        </div>
      </section>
    )
  }

  if (periodos.periodos.length === 0 && periodos.conflitoVigencia) {
    return (
      <section className="card meus-proventos" data-testid="meus-proventos">
        {cabecalho}
        <AvisoSuspensaoBtg cobertura={periodos?.coberturaBtg} />
        <div className="estado-vazio" data-testid="meus-proventos-conflito-sem-vigente" role="alert">
          <p className="estado-vazio__titulo">Proventos incompletos: há extrato(s) BTG em conflito de versão.</p>
          <p className="estado-vazio__texto">
            Recebemos versões do extrato BTG que não batem entre si e nenhuma foi usada. Os proventos que elas contêm ficam de fora até você escolher
            qual usar, em Pendências. Isto não significa que não houve proventos.
          </p>
        </div>
      </section>
    )
  }

  if (periodos.periodos.length === 0) {
    return (
      <section className="card meus-proventos" data-testid="meus-proventos">
        {cabecalho}
        <AvisoSuspensaoBtg cobertura={periodos?.coberturaBtg} />
        {typeof aguardandoQualificacao === 'number' && aguardandoQualificacao > 0 ? (
          <div className="estado-vazio" data-testid="meus-proventos-sem-creditos" data-estado="aguardando-qualificacao">
            <p className="estado-vazio__titulo">Nenhum provento confirmado ainda.</p>
            <p className="estado-vazio__texto" data-testid="meus-proventos-aguardando-qualificacao">
              {aguardandoQualificacao === 1 ? 'Há 1 crédito de JCP identificado nos extratos' : `Há ${aguardandoQualificacao} créditos de JCP identificados nos extratos`}, aguardando a sua qualificação (à vista ou aluguel).
              {aguardandoQualificacao === 1 ? ' Ele' : ' Eles'} só passa{aguardandoQualificacao === 1 ? '' : 'm'} a contar em Meus Proventos depois da sua decisão, em «Proventos a qualificar».
            </p>
          </div>
        ) : aguardandoQualificacao === 'erro' ? (
          <div className="estado-vazio" data-testid="meus-proventos-sem-creditos" data-estado="indisponivel">
            <p className="estado-vazio__titulo">Nenhum provento confirmado nos extratos importados.</p>
            <p className="estado-vazio__texto" data-testid="meus-proventos-qualificacao-indisponivel">
              Não foi possível conferir agora se há créditos aguardando qualificação. Isso não significa que não haja.
            </p>
          </div>
        ) : (
          <div className="estado-vazio" data-testid="meus-proventos-sem-creditos" data-estado="nenhum-credito">
            <p className="estado-vazio__titulo">Nenhum provento identificado nos extratos importados.</p>
            <p className="estado-vazio__texto">
              Os extratos importados não trazem créditos de dividendos, JCP, rendimentos de FIIs ou rendimentos de ações.
            </p>
          </div>
        )}
      </section>
    )
  }

  const seletor = periodoControlado !== undefined ? null : (
    <label className="meus-proventos__seletor">
      <span className="patrimonio__nota-compacta">Mês do crédito</span>
      <select
        data-testid="meus-proventos-seletor-periodo"
        value={periodo ? chavePeriodo(periodo) : ''}
        onChange={(e) => {
          const escolhido = periodos.periodos.find((p) => chavePeriodo(p) === e.target.value)
          if (escolhido) setPeriodo(escolhido)
        }}
      >
        {periodos.periodos.map((p) => (
          <option key={chavePeriodo(p)} value={chavePeriodo(p)}>
            {formatarMesAno(p)}
          </option>
        ))}
      </select>
    </label>
  )

  const avisoDesatualizadoLista =
    periodos.processamentoDesatualizado && (!mensal || mensal.estado !== 'disponivel') ? (
      <p className="meus-proventos__aviso" data-testid="meus-proventos-aviso-desatualizado">
        Existem documentos que precisam ser atualizados: foram lidos por uma versão anterior do aplicativo. Reapresente-os em
        Adicionar documentos.
      </p>
    ) : null

  let corpo: React.ReactNode
  if (!mensal || carregandoMes) {
    corpo = (
      <p className="home__nota" data-testid="meus-proventos-carregando-mes">
        {periodo ? `Atualizando ${formatarMesAno(periodo)}…` : 'Carregando…'}
      </p>
    )
  } else if (mensal.estado === 'identidade-bloqueada') {
    corpo = blocoIdentidadeBloqueada
  } else if (mensal.estado === 'ausente') {
    const texto =
      mensal.motivo === 'sem-renda-com-cobertura-parcial'
        ? `Nenhum provento foi identificado em ${formatarMesAno(mensal.periodo)}, mas os extratos importados não cobrem o mês inteiro — por isso não é possível afirmar que não houve proventos.`
        : mensal.motivo === 'conflito-de-vigencia'
          ? `Recebemos versões do extrato BTG de ${formatarMesAno(mensal.periodo)} que não batem (em conflito de versão). Os proventos deste mês ficam incompletos até você escolher qual usar, em Pendências. Isto não significa que não houve proventos.`
          : mensal.motivo === 'periodo-fora-da-cobertura'
          ? `Os extratos importados não cobrem ${formatarMesAno(mensal.periodo)}.`
          : 'Nenhum extrato da conta foi importado ainda.'
    corpo = (
      <div className="estado-vazio" data-testid="meus-proventos-ausente-mes">
        <p className="estado-vazio__titulo">Sem dados suficientes para {formatarMesAno(mensal.periodo)}.</p>
        <p className="estado-vazio__texto" data-testid="meus-proventos-ausente-motivo">
          {texto}
        </p>
      </div>
    )
  } else {
    const grupos = juntarRotulos(mensal.gruposContemplados.map((g) => (g === 'Dividendos' ? 'Dividendos (inclui JCP)' : humanizarGrupoRenda(g))))
    const ativoAtual = ativoSelecionado ? mensal.porAtivo.find((a) => chaveAtivo(a.ativo) === ativoSelecionado) ?? null : null
    const lancamentosBase = ativoAtual ? mensal.rendas.filter((r) => chaveAtivo(r.ativo) === ativoSelecionado) : mensal.rendas
    const LIMITE = 10
    const truncado = !mostrarTodos && lancamentosBase.length > LIMITE
    const lancamentos = truncado ? lancamentosBase.slice(0, LIMITE) : lancamentosBase

    corpo = (
      <>
        <div className="pr-escopo" data-testid="meus-proventos-aviso-escopo">
          <span className="pr-escopo__curto">Recebido na conta · data do crédito · extratos BTG · consolidado</span>
          <details className="pr-como">
            <summary>Como ler</summary>
            <p>
              Proventos efetivamente recebidos na conta (data do crédito), a partir dos extratos da Conta Corrente BTG. Este total
              contempla: {grupos}. Outros tipos de renda (como aluguel de ações) ainda não estão incluídos. Visão consolidada.
            </p>
          </details>
        </div>

        {mensal.processamentoDesatualizado && (
          <p className="meus-proventos__aviso" data-testid="meus-proventos-aviso-desatualizado">
            Existem documentos que precisam ser atualizados: foram lidos por uma versão anterior do aplicativo. Os valores
            abaixo continuam sendo mostrados; reapresente esses documentos em Adicionar documentos para atualizá-los.
          </p>
        )}

        {mensal.cobertura.conflitoVigencia && (
          <div className="meus-proventos__aviso pr-alerta" data-testid="meus-proventos-conflito-vigencia" role="alert">
            <p>
              <b>Conflito de versão no extrato BTG de {formatarMesAno(mensal.periodo)}: este mês NÃO está completo.</b> As versões não batem e ainda não foram
              escolhidas; os proventos delas não estão somados.
            </p>
            <p className="pr-alerta__acao">
              Escolha qual usar em{' '}
              {ctxPatrimonio ? (
                <button type="button" className="botao-link" data-testid="meus-proventos-conflito-abrir-pendencias" onClick={() => ctxPatrimonio.navegar('pendencias')}>
                  Pendências →
                </button>
              ) : (
                'Pendências.'
              )}
            </p>
          </div>
        )}

        {mensal.cobertura.estado === 'parcial' && (
          <p className="meus-proventos__aviso pr-cobertura" data-testid="meus-proventos-cobertura-parcial">
            <MedidorContas completas={mensal.cobertura.contasComCoberturaCompleta} conhecidas={mensal.cobertura.contasConhecidas} />
            <span>
              Cobertura parcial: {mensal.cobertura.contasComCoberturaCompleta} de {mensal.cobertura.contasConhecidas} contas têm extrato cobrindo {formatarMesAno(mensal.periodo)} inteiro.{' '}
              <b>O total pode estar incompleto.</b>
            </span>
          </p>
        )}

        {mensal.quantidade === 0 ? (
          <div className="estado-vazio" data-testid="meus-proventos-zero-legitimo">
            <p className="estado-vazio__titulo">Nenhum provento recebido em {formatarMesAno(mensal.periodo)}.</p>
            <p className="estado-vazio__texto">
              Os extratos importados cobrem o mês inteiro; {mascarar(formatarMoedaExibicao(mensal.totalRecebido))} é o resultado real do
              período.
            </p>
          </div>
        ) : (
          <>
            <div className="resultado-realizado__resumo" data-testid="meus-proventos-resumo">
              <div className="resultado-realizado__resumo-item resultado-realizado__resumo-item--destaque">
                <span className="resultado-realizado__resumo-rotulo">
                  Total recebido<span className="pr-rotulo-sub"> — {grupos}</span>
                </span>
                <span className="card__numero" data-testid="meus-proventos-total">
                  {mascarar(formatarMoedaExibicao(mensal.totalRecebido))}
                </span>
              </div>
              {mensal.porGrupo.map((g) => (
                <div className="resultado-realizado__resumo-item" key={g.grupo} data-testid={`meus-proventos-grupo-${g.grupo}`}>
                  <span className="resultado-realizado__resumo-rotulo">{humanizarGrupoRenda(g.grupo)}</span>
                  <span className="card__numero card__numero--compacto" data-testid={`meus-proventos-grupo-${g.grupo}-total`}>
                    {mascarar(formatarMoedaExibicao(g.total))}
                  </span>
                  <span className="patrimonio__nota-compacta">{contagem(g.quantidade, 'lançamento', 'lançamentos')}</span>
                  <Naturezas itens={g.porNatureza} mascarar={mascarar} prefixo={`meus-proventos-grupo-${g.grupo}`} />
                </div>
              ))}
              <div className="resultado-realizado__resumo-item">
                <span className="resultado-realizado__resumo-rotulo">Lançamentos no mês</span>
                <span className="card__numero card__numero--compacto" data-testid="meus-proventos-quantidade">
                  {mensal.quantidade}
                </span>
              </div>
            </div>

            <VerDetalhes testId="meus-proventos-detalhes">
              <table className="ver-detalhes__tabela" data-testid="meus-proventos-detalhes-tabela">
                <caption className="patrimonio__nota-compacta">
                  Recebido em {formatarMesAno(mensal.periodo)} por tipo de renda · cobertura dos extratos: {mensal.cobertura.contasComCoberturaCompleta} de{' '}
                  {mensal.cobertura.contasConhecidas} contas com o mês inteiro
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Tipo</th>
                    <th scope="col">Lançamentos</th>
                    <th scope="col">Total recebido</th>
                  </tr>
                </thead>
                <tbody>
                  {mensal.porGrupo.map((g) => (
                    <tr key={g.grupo}>
                      <td>{humanizarGrupoRenda(g.grupo)}</td>
                      <td>{g.quantidade}</td>
                      <td>{mascarar(formatarMoedaExibicao(g.total))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </VerDetalhes>

            <div className="pr-secundario">
            <div className="patrimonio__secao-cabecalho">
              <h3>Por ativo</h3>
            </div>
            <ul className="patrimonio__lista-compacta" data-testid="meus-proventos-ativos-lista">
              {mensal.porAtivo.map((a) => {
                const chave = chaveAtivo(a.ativo)
                // O CSS trunca com reticências quando a coluna é estreita; o `title` revela o texto completo (o detalhe também o mostra).
                const metaTexto = `${a.ativo.tipo === 'sem-ticker' ? 'Sem ticker informado pela fonte • ' : ''}${contagem(a.quantidade, 'lançamento', 'lançamentos')}`
                return (
                  <li className="patrimonio__linha" key={chave} data-testid={`meus-proventos-ativo-${chave}`}>
                    <div className="patrimonio__linha-principal">
                      <span className="patrimonio__linha-nome" title={rotuloAtivo(a.ativo)}>{rotuloAtivo(a.ativo)}</span>
                      <span className="patrimonio__linha-meta" title={metaTexto}>{metaTexto}</span>
                    </div>
                    <span className="patrimonio__linha-valor">{mascarar(formatarMoedaExibicao(a.total))}</span>
                    <button
                      type="button"
                      className="botao-link"
                      data-testid={`meus-proventos-ativo-${chave}-selecionar`}
                      aria-pressed={ativoSelecionado === chave}
                      onClick={() => {
                        setAtivoSelecionado(ativoSelecionado === chave ? null : chave)
                        setMostrarTodos(false)
                      }}
                    >
                      {ativoSelecionado === chave ? 'Ver todos os ativos' : 'Ver detalhe'}
                    </button>
                  </li>
                )
              })}
            </ul>

            {ativoAtual && (
              <div className="meus-proventos__ativo-selecionado" data-testid="meus-proventos-ativo-selecionado">
                <p>
                  <strong>{rotuloAtivo(ativoAtual.ativo)}</strong> recebeu{' '}
                  <span data-testid="meus-proventos-ativo-selecionado-total">{mascarar(formatarMoedaExibicao(ativoAtual.total))}</span> em{' '}
                  {formatarMesAno(mensal.periodo)}.
                </p>
                <Naturezas itens={ativoAtual.porNatureza} mascarar={mascarar} prefixo="meus-proventos-ativo-selecionado" />
              </div>
            )}

            <div className="patrimonio__secao-cabecalho">
              <h3>Lançamentos{ativoAtual ? ` de ${rotuloAtivo(ativoAtual.ativo)}` : ''}</h3>
            </div>
            <ul className="patrimonio__lista-compacta" data-testid="meus-proventos-lancamentos-lista">
              {lancamentos.map((r, i) => (
                <LinhaLancamento key={`${r.dataCredito}-${i}`} renda={r} indice={i} mascarar={mascarar} />
              ))}
            </ul>
            {truncado && (
              <button type="button" className="botao-link patrimonio__ver-todas" data-testid="meus-proventos-ver-todos" onClick={() => setMostrarTodos(true)}>
                Ver todos os {lancamentosBase.length} lançamentos →
              </button>
            )}
            </div>
          </>
        )}
      </>
    )
  }

  return (
    <section className="card meus-proventos" data-testid="meus-proventos">
      <div className="resumo-carteira__cabecalho">
        {cabecalho}
        {seletor}
      </div>
      {avisoDesatualizadoLista}
      <AvisoSuspensaoBtg cobertura={mensal?.coberturaBtg ?? periodos.coberturaBtg} />
      {corpo}
    </section>
  )
}
