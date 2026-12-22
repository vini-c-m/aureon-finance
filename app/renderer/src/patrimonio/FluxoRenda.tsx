import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { FiltroTitularFluxoRendaIpc, FluxoRendaIpc, LancamentoFluxoRendaIpc, MesFluxoRendaIpc, TipoFluxoRendaIpc } from '../../../application/ipc-contract'
import { AvisoSuspensaoBtg } from '../AvisoSuspensaoBtg'
import { movimentoReduzido } from '../charts/graficos'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { Explicacao } from '../comunicacao/Explicacao'
import { AmostraTraco, FluxoRendaGrafico, MESES_CURTOS, TIPOS_FLUXO_VISUAL } from './FluxoRendaGrafico'

/**
 * Fluxo de Renda. Só apresenta o DTO de `fluxoRenda:obter`: total, acumulado, variação, composição e estados vêm prontos do backend
 * este componente não soma, não acumula e não interpreta regra financeira. Mês sem documentação nunca é zero; renda identificada (mês parcial)
 * nunca é tratada como total comprovado; Resultado Realizado, "a receber" e D3/D4 ficam fora da curva, em leituras separadas.
 */
type Dados = Extract<FluxoRendaIpc, { estado: 'disponivel' }>
type Estado = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: FluxoRendaIpc }
const TODOS: TipoFluxoRendaIpc[] = ['Dividendos', 'RendimentosFii', 'RendimentosAcoes', 'AluguelAcoes']
/**
 * Régua dos 12 meses do acumulado: cada mês com o estado do contrato. Só é desenhada com os 12 meses e com as contagens batendo com o
 * `acumulado` do contrato — nunca se preenche um mês por suposição.
 */
function ReguaFluxo({ meses, acumulado }: { meses: ReadonlyArray<MesFluxoRendaIpc>; acumulado: { mesesComDado: number; mesesParciais: number; mesesSemDocumentacao: number } }) {
  const ordenados = [...meses].sort((a, b) => a.mes - b.mes)
  if (ordenados.length !== 12 || ordenados.some((m, i) => m.mes !== i + 1)) return null
  const n = (e: MesFluxoRendaIpc['estado']) => ordenados.filter((m) => m.estado === e).length
  if (n('sem-documentacao') !== acumulado.mesesSemDocumentacao || n('parcial') !== acumulado.mesesParciais || 12 - n('sem-documentacao') !== acumulado.mesesComDado) return null
  return (
    <div className="fluxo-regua-bloco">
      <ol className="fluxo-regua" aria-label="Cobertura do acumulado, mês a mês" data-testid="fluxo-acumulado-regua">
        {ordenados.map((m) => (
          <li key={m.mes} className={`fluxo-regua__mes fluxo-regua__mes--${m.estado}`} aria-label={`${MESES_EXTENSO[m.mes - 1]}: ${ESTADO_ROTULO[m.estado]}`}>
            <span className="fluxo-regua__rot" aria-hidden="true">{MESES_CURTOS[m.mes - 1]}</span>
            <span className="fluxo-regua__marca" aria-hidden="true">{MARCA_ESTADO[m.estado]}</span>
          </li>
        ))}
      </ol>
      <p className="fluxo-regua__chave" aria-hidden="true">{MARCA_ESTADO.completo} coberto · {MARCA_ESTADO.parcial} parcial · {MARCA_ESTADO['sem-documentacao']} sem documento</p>
    </div>
  )
}

const MESES_EXTENSO = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

const MARCA_ESTADO: Record<MesFluxoRendaIpc['estado'], string> = { completo: '●', parcial: '◐', 'sem-documentacao': '–' }
const ESTADO_ROTULO: Record<MesFluxoRendaIpc['estado'], string> = { completo: 'mês coberto', parcial: 'parcial', 'sem-documentacao': 'sem documentação' }
const chaveFiltro = (f: FiltroTitularFluxoRendaIpc): string => (f.tipo === 'titular' ? `t:${f.nome}` : f.tipo)
const pct = (p: number): string => `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(1).replace('.', ',')}%`

export function FluxoRenda({ recarga = 0 }: { recarga?: number } = {}) {
  const { mascarar } = useValoresOcultos()
  const reduzido = movimentoReduzido()
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const [ano, setAno] = useState<number | null>(null)
  const [titular, setTitular] = useState<FiltroTitularFluxoRendaIpc>({ tipo: 'consolidado' })
  const [tipos, setTipos] = useState<TipoFluxoRendaIpc[]>(TODOS)
  const [selecionado, setSelecionado] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)

  useEffect(() => {
    let cancelado = false
    Promise.resolve()
      .then(() => window.aureon.fluxoRenda.obter({ ano, titular, tipos }))
      .then((dados) => !cancelado && setEstado({ tipo: 'pronto', dados }))
      .catch(() => !cancelado && setEstado({ tipo: 'erro' }))
    return () => {
      cancelado = true
    }
  }, [ano, titular, tipos, recarga])

  const dados: Dados | null = estado.tipo === 'pronto' && estado.dados.estado === 'disponivel' ? estado.dados : null
  const dinheiro = (v: string) => mascarar(formatarMoedaExibicao(v))

  const ultimoComDado = useMemo(() => {
    if (!dados) return null
    for (let i = 11; i >= 0; i--) if (dados.meses[i]!.estado !== 'sem-documentacao') return i
    return null
  }, [dados])

  const cab = (
    <div className="resultado-realizado__cab">
      <h2>Fluxo de Renda</h2>
    </div>
  )
  const moldura = (corpo: React.ReactNode) => (
    <div className="patrimonio fluxo-renda" data-testid="fluxo-renda">
      <section className="card fluxo-renda__cartao">{cab}{corpo}</section>
    </div>
  )

  if (estado.tipo === 'carregando') return moldura(<p data-testid="fluxo-carregando">Carregando o fluxo de renda…</p>)
  if (estado.tipo === 'erro')
    return moldura(
      <p className="estado-vazio__texto" role="status" data-testid="fluxo-erro">
        Não foi possível carregar o fluxo de renda. Isso não significa que não tenha havido renda.
      </p>
    )
  if (estado.dados.estado === 'identidade-bloqueada')
    return moldura(
      <p className="estado-vazio__texto" role="status" data-testid="fluxo-bloqueado">
        A identidade da conta do extrato está bloqueada; o fluxo de renda não é exibido até resolver essa pendência.
      </p>
    )
  if (estado.dados.estado === 'sem-extrato')
    return moldura(
      <>
        <AvisoSuspensaoBtg cobertura={estado.dados.coberturaBtg} />
        <p className="estado-vazio__texto" data-testid="fluxo-sem-extrato">
          Nenhum extrato em uso da Conta Corrente BTG cobre período algum. Sem ele não há como afirmar renda recebida — nem zero. Importe os extratos em Documentos.
        </p>
      </>
    )
  if (!dados) return null

  const foco = hover ?? selecionado ?? ultimoComDado
  const mFoco = foco !== null ? dados.meses[foco]! : null
  const comp = dados.composicao
  const filtroAtual = chaveFiltro(dados.filtroTitular)
  const alternarTipo = (t: TipoFluxoRendaIpc) => {
    setTipos((atual) => (atual.includes(t) ? (atual.length > 1 ? atual.filter((x) => x !== t) : atual) : [...atual, t]))
  }
  const rotuloMes = (m: MesFluxoRendaIpc) => `${MESES_CURTOS[m.mes - 1]}/${dados.ano}`

  const tooltip = (i: number) => {
    const m = dados.meses[i]!
    return (
      <>
        <div className="fluxo-tip__cab">
          <b>{rotuloMes(m)}</b>
          <span>{ESTADO_ROTULO[m.estado]}</span>
        </div>
        {m.estado === 'sem-documentacao' ? (
          <p className="fluxo-tip__mut">
            Sem extrato que cubra o mês.
            <br />
            Valor desconhecido — <b>não é zero</b>.
          </p>
        ) : (
          <>
            {dados.tiposSelecionados.map((t) => (
              <div className="fluxo-tip__l" key={t}>
                <span>
                  <AmostraTraco tipo={t} /> {TIPOS_FLUXO_VISUAL[t].curto}
                </span>
                <span className={m.valores[t] && m.valores[t]!.centavos < 0 ? 'fluxo-neg' : undefined}>{m.valores[t] ? dinheiro(m.valores[t]!.valor) : '—'}</span>
              </div>
            ))}
            <hr />
            <div className="fluxo-tip__l">
              <b>Total</b>
              <b className={m.total && m.total.centavos < 0 ? 'fluxo-neg' : undefined}>{m.total ? dinheiro(m.total.valor) : '—'}</b>
            </div>
            {m.acumulado && (
              <div className="fluxo-tip__l fluxo-tip__mut">
                <span>
                  Acum. documentado ({m.acumulado.meses} {m.acumulado.meses === 1 ? 'mês' : 'meses'}
                  {m.acumulado.incluiMesParcial ? ', inclui parcial' : ''})
                </span>
                <span>{dinheiro(m.acumulado.valor)}</span>
              </div>
            )}
            <div className="fluxo-tip__l fluxo-tip__mut">
              <span>vs mês anterior</span>
              <span className={m.variacao ? (m.variacao.delta.centavos < 0 ? 'fluxo-neg' : 'fluxo-pos') : undefined}>
                {m.variacao ? `${m.variacao.delta.centavos > 0 ? '+' : ''}${dinheiro(m.variacao.delta.valor)}${m.variacao.percentual !== null ? ` (${mascarar(pct(m.variacao.percentual))})` : ''}` : 'n/d'}
              </span>
            </div>
            {m.estado === 'parcial' && <p className="fluxo-tip__parcial">Parcial: renda identificada, não o total comprovado do mês.</p>}
          </>
        )}
      </>
    )
  }

  const textoMes = (m: MesFluxoRendaIpc): string =>
    m.estado === 'sem-documentacao'
      ? 'sem documentação (lacuna, não é zero)'
      : m.estado === 'parcial'
        ? 'parcial — identificada ≠ total comprovado do mês'
        : 'mês com cobertura completa'

  return (
    <div className="patrimonio fluxo-renda" data-testid="fluxo-renda">
      <h2 className="fluxo-titulo">Fluxo de Renda</h2>
      <p className="patrimonio__nota-compacta" data-testid="fluxo-nota">
        Renda patrimonial <b>efetivamente recebida</b>, por data de crédito em conta. Não é rentabilidade, nem variação do patrimônio, nem entrada bancária.
      </p>
      <AvisoSuspensaoBtg cobertura={dados.coberturaBtg} />

      <div className="fluxo-filtros" role="group" aria-label="Filtros do fluxo de renda">
        <div className="fluxo-filtros__grupo" role="group" aria-label="Ano">
          <span className="fluxo-filtros__rotulo">Ano</span>
          {dados.anosDisponiveis.map((a) => (
            <button key={a} type="button" className="selecao-direta" aria-pressed={a === dados.ano} data-testid={`fluxo-ano-${a}`} onClick={() => { setAno(a); setSelecionado(null) }}>
              {a}
            </button>
          ))}
        </div>
        <div className="fluxo-filtros__grupo" role="group" aria-label="Titular">
          <span className="fluxo-filtros__rotulo">Titular</span>
          <button type="button" className="selecao-direta" aria-pressed={filtroAtual === 'consolidado'} data-testid="fluxo-titular-consolidado" onClick={() => setTitular({ tipo: 'consolidado' })}>
            Todos os titulares
          </button>
          {dados.titulares.map((n) => (
            <button key={n} type="button" className="selecao-direta" aria-pressed={filtroAtual === `t:${n}`} data-testid={`fluxo-titular-${n}`} onClick={() => setTitular({ tipo: 'titular', nome: n })}>
              {n}
            </button>
          ))}
          {dados.temNaoAtribuido && (
            <button type="button" className="selecao-direta" aria-pressed={filtroAtual === 'nao-atribuido'} data-testid="fluxo-titular-nao-atribuido" onClick={() => setTitular({ tipo: 'nao-atribuido' })}>
              Não atribuído
            </button>
          )}
        </div>
      </div>

      <section className="card fluxo-renda__cartao" aria-label="Renda recebida por mês">
        <div className="fluxo-renda__topo">
          <div>
            <span className="fluxo-rotulo" data-testid="fluxo-hero-rotulo">
              {mFoco === null || mFoco.estado === 'completo' ? 'Renda recebida (comprovada) — mês' : mFoco.estado === 'parcial' ? 'Renda identificada (parcial) — mês' : 'Sem documentação — mês'}
            </span>
            <div className={`fluxo-hero${mFoco?.total && mFoco.total.centavos < 0 ? ' fluxo-neg' : ''}`} data-testid="fluxo-hero">
              {mFoco?.total ? dinheiro(mFoco.total.valor) : '—'}
            </div>
            <div className="fluxo-sub" data-testid="fluxo-hero-sub">
              {mFoco ? `${MESES_EXTENSO[mFoco.mes - 1]}/${dados.ano} · ${textoMes(mFoco)}` : 'Nenhum mês com documento neste recorte.'}
            </div>
          </div>
          <div className="fluxo-series" role="group" aria-label="Tipos de renda no gráfico">
            {TODOS.map((t) => (
              <button key={t} type="button" className="fluxo-chip" aria-pressed={dados.tiposSelecionados.includes(t)} data-testid={`fluxo-tipo-${t}`} onClick={() => alternarTipo(t)}>
                <AmostraTraco tipo={t} />
                {TIPOS_FLUXO_VISUAL[t].rotulo}
              </button>
            ))}
          </div>
        </div>

        <FluxoRendaGrafico
          meses={dados.meses}
          tipos={dados.tiposSelecionados}
          selecionado={selecionado}
          foco={hover}
          aoFocar={setHover}
          aoSelecionar={setSelecionado}
          mascarar={mascarar}
          reduzido={reduzido}
          tooltip={tooltip}
          rotuloAcessivel={(i) => {
            const m = dados.meses[i]!
            return `${MESES_EXTENSO[m.mes - 1]} de ${dados.ano}: ${m.estado === 'sem-documentacao' ? 'sem documentação, valor desconhecido' : `${m.estado === 'parcial' ? 'renda identificada parcial' : 'renda recebida'} ${m.total ? mascarar(formatarMoedaExibicao(m.total.valor)) : ''}`}`
          }}
          chaveEntrada={`${dados.ano}|${chaveFiltro(dados.filtroTitular)}|${dados.tiposSelecionados.join(',')}`}
        />

        {/* A legenda mostra a própria marca do gráfico ao lado de um nome curto; a leitura completa fica no "i". */}
        <div className="fluxo-leg" data-testid="fluxo-legenda">
          <span className="fluxo-leg__item">
            <svg width="30" height="10" viewBox="0 0 30 10" aria-hidden="true"><line x1="2" x2="28" y1="5" y2="5" stroke="#4ad496" strokeWidth="3.5" strokeLinecap="round" /></svg>
            Total dos tipos marcados
          </span>
          <span className="fluxo-leg__item">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" fill="none" stroke="#f5b942" strokeWidth="1.6" strokeDasharray="2.4 2" /></svg>
            <span>Mês <b>parcial</b>: renda identificada, não total comprovado</span>
          </span>
          <span className="fluxo-leg__item">
            <span className="fluxo-leg__lacuna" aria-hidden="true" />
            <span><b>Sem documentação</b>: lacuna, <b>não é zero</b></span>
          </span>
          <span className="fluxo-leg__item">
            <svg width="30" height="10" viewBox="0 0 30 10" aria-hidden="true"><line x1="2" x2="28" y1="5" y2="5" stroke="rgba(242,233,220,0.55)" strokeWidth="1.4" strokeDasharray="1.5 3" /></svg>
            R$ 0 (abaixo, negativo)
          </span>
          <Explicacao rotulo="Como ler o gráfico do fluxo de renda">
            <p>Cada tipo tem forma e traço próprios (círculo, losango, triângulo), não só cor; a linha do total é sólida, grossa e com brilho.</p>
            <p>Mês parcial: ponto vazio com anel tracejado, fundo pontilhado e rótulo. Sem documentação: lacuna hachurada e curva interrompida.</p>
            <p>Valores abaixo da linha pontilhada de R$ 0 são negativos (vermelho).</p>
          </Explicacao>
        </div>
      </section>

      <div className="fluxo-indicadores">
        <section className="card fluxo-ind" aria-label="Acumulado documentado" data-testid="fluxo-acumulado">
          <span className="fluxo-rotulo" data-testid="fluxo-acumulado-rotulo">
            {dados.acumulado.totalDoAno ? 'Total do ano (12/12 meses completos)' : 'Acumulado documentado (parcial)'}
          </span>
          <div className="fluxo-num" data-testid="fluxo-acumulado-valor">
            {dados.acumulado.mesesComDado === 0 ? '—' : dinheiro(dados.acumulado.total)}
          </div>
          <ReguaFluxo meses={dados.meses} acumulado={dados.acumulado} />
          <p className="fluxo-sub" data-testid="fluxo-acumulado-nota">
            {dados.acumulado.mesesComDado === 0
              ? 'Nenhum mês documentado: nada a somar.'
              : dados.acumulado.totalDoAno
                ? 'Todos os 12 meses com cobertura completa.'
                : `Soma só dos ${dados.acumulado.mesesComDado} meses com documento${dados.acumulado.mesesParciais ? ` (${dados.acumulado.mesesParciais} parcial${dados.acumulado.mesesParciais > 1 ? 'is' : ''})` : ''}; ${dados.acumulado.mesesSemDocumentacao} sem documento ficam fora da soma e não valem zero. Não é o total do ano.`}
          </p>
        </section>

        <section className="card fluxo-ind" aria-label="Variação mensal" data-testid="fluxo-variacao">
          <span className="fluxo-rotulo">Variação mensal</span>
          <div className="fluxo-num" data-testid="fluxo-variacao-valor">
            {mFoco?.variacao ? (
              <span className={mFoco.variacao.delta.centavos < 0 ? 'fluxo-neg' : 'fluxo-pos'}>
                {mFoco.variacao.delta.centavos > 0 ? '+' : ''}
                {dinheiro(mFoco.variacao.delta.valor)}
              </span>
            ) : (
              'n/d'
            )}
          </div>
          <p className="fluxo-sub" data-testid="fluxo-variacao-nota">
            {mFoco?.variacao
              ? `${mFoco.variacao.percentual !== null ? `${mascarar(pct(mFoco.variacao.percentual))} sobre o mês anterior` : 'mês anterior ≤ 0: sem percentual'}${mFoco.variacao.envolveMesParcial ? ' · envolve mês parcial' : ''}`
              : 'Sem mês anterior com dado: nenhuma variação afirmada.'}
          </p>
        </section>

        <section className="card fluxo-ind fluxo-ind--larga" aria-label="Composição da renda" data-testid="fluxo-composicao">
          <span className="fluxo-rotulo">Composição da renda recebida (meses com dado)</span>
          <div className="fluxo-comp" role="img" aria-label="Participação por tipo de renda">
            {comp.filter((c) => c.participacao !== null).map((c) => (
              <span key={c.tipo} style={{ width: `${c.participacao}%`, background: TIPOS_FLUXO_VISUAL[c.tipo].cor }} />
            ))}
          </div>
          <div className="fluxo-sub">
            {comp.length > 0 && comp.some((c) => c.participacao !== null) ? (
              <>
                {comp.map((c) => (
                  <span key={c.tipo} className="fluxo-comp__item" data-testid={`fluxo-composicao-${c.tipo}`}>
                    <AmostraTraco tipo={c.tipo} /> {TIPOS_FLUXO_VISUAL[c.tipo].curto} <b>{mascarar(c.participacao !== null ? `${c.participacao}%` : Number(c.total) < 0 ? 'negativo' : '0%')}</b>
                  </span>
                ))}
                <br />
                Sobre a soma dos tipos positivos; aluguel negativo não entra na base.
              </>
            ) : (
              'Não comprovável sem meses com dado.'
            )}
          </div>
        </section>
      </div>

      <div className="fluxo-baixo">
        <section className="card fluxo-detalhe" aria-label="Detalhamento documental" data-testid="fluxo-detalhe">
          <div className="fluxo-detalhe__cab">
            <h3>{selecionado !== null ? `Detalhamento — ${rotuloMes(dados.meses[selecionado]!)}` : 'Detalhamento documental'}</h3>
            <span className="fluxo-sub">fonte de cada lançamento</span>
          </div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={selecionado ?? 'nenhum'} initial={reduzido ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: reduzido ? 0 : 0.18 }}>
              {selecionado === null ? (
                <p className="fluxo-sub" data-testid="fluxo-detalhe-vazio">
                  Clique em um mês do gráfico (ou Enter com o foco no gráfico) para ver os lançamentos e as fontes.
                </p>
              ) : (
                <Detalhe mes={dados.meses[selecionado]!} dinheiro={dinheiro} />
              )}
            </motion.div>
          </AnimatePresence>
        </section>

        <section className="card fluxo-fora" aria-label="Fora da curva de renda" data-testid="fluxo-fora">
          <h3>Fora da curva de renda</h3>
          <div className="fluxo-nota fluxo-nota--info" data-testid="fluxo-resultado-realizado">
            <span className="fluxo-tag fluxo-tag--info">Resultado realizado</span> Lucro ou prejuízo de operações encerradas. <b>Nunca somado à renda recebida.</b>{' '}
            <Explicacao rotulo="Sobre o resultado realizado" testId="fluxo-resultado-explicacao">
              <p>Lucro ou prejuízo de operações encerradas, com o tipo que o próprio documento informa. O Aureon ainda não separa esse resultado em "Opções" e "Ações Brasil": falta definir com você quais tipos de operação entram em cada um. Nunca somado à renda recebida.</p>
            </Explicacao>
            {dados.resultadoRealizadoPorTitular ? (
              <p className="fluxo-sub" data-testid="fluxo-resultado-por-titular">
                Não exibido por titular: a fonte (Operações Finalizadas) não prova titular. Volte a Todos os titulares para ver.
              </p>
            ) : !dados.resultadoRealizado.vigente ? (
              <p className="fluxo-sub" data-testid="fluxo-resultado-ausente">
                Nenhum documento de Operações Finalizadas em uso.
              </p>
            ) : dados.resultadoRealizado.quantidadeOperacoes === 0 ? (
              <p className="fluxo-sub">Nenhuma operação encerrada em {dados.ano}.</p>
            ) : (
              <p className="fluxo-sub" data-testid="fluxo-resultado-valor">
                Resultado líquido em {dados.ano} (pela data da operação):{' '}
                <b className={Number(dados.resultadoRealizado.resultadoLiquido) < 0 ? 'fluxo-neg' : undefined}>{dinheiro(dados.resultadoRealizado.resultadoLiquido)}</b> em {dados.resultadoRealizado.quantidadeOperacoes} operações (ganhos{' '}
                <span className="valor-inteiro">{dinheiro(dados.resultadoRealizado.ganhosRealizados)}</span>, perdas <span className="valor-inteiro">{dinheiro(dados.resultadoRealizado.perdasRealizadas)}</span>).
              </p>
            )}
          </div>
          <div className="fluxo-nota fluxo-nota--atencao" data-testid="fluxo-a-receber">
            <span className="fluxo-tag fluxo-tag--atencao">A receber</span>{' '}
            {dados.aReceber ? (
              <>
                Valores em Trânsito: <b>{dinheiro(dados.aReceber.total)}</b> em {dados.aReceber.quantidade} {dados.aReceber.quantidade === 1 ? 'provento' : 'proventos'} — provisório, fora de qualquer total recebido.
              </>
            ) : (
              'Nenhum provento provisionado sem data de pagamento neste recorte. Valores em Trânsito nunca entram no total recebido.'
            )}
          </div>
          {/* Três regras, uma por linha; a que muda a leitura (forma de FII fora dos totais) em âmbar. */}
          <div className="fluxo-nota fluxo-nota--lista" data-testid="fluxo-d3">
            <span className="fluxo-tag">Ações emprestadas</span>
            <ul>
              <li>Os créditos "RENDIMENTOS - ALUGUEL" de ações emprestadas entram em "Rendimentos de ações", junto com os "RENDIMENTOS" de ações à vista.</li>
              <li>Dividendos e JCP recebidos via aluguel já entram em Dividendos.</li>
              <li className="fluxo-nota__atencao">
                Só a forma de FII ("RENDIMENTOS - ALUGUEL s/ FII") ainda não tem grupo de renda definido: fica fora dos totais e sem valor aqui — isso não significa zero.
              </li>
            </ul>
          </div>
        </section>
      </div>
    </div>
  )
}

function Detalhe({ mes, dinheiro }: { mes: MesFluxoRendaIpc; dinheiro: (v: string) => string }) {
  if (mes.estado === 'sem-documentacao')
    return (
      <p className="fluxo-nota" data-testid="fluxo-detalhe-sem-doc">
        Nenhum extrato em uso cobre este mês. O Aureon não afirma valor (nem zero). Importe o extrato da Conta Corrente BTG das contas que faltam.
      </p>
    )
  const linhas: LancamentoFluxoRendaIpc[] = mes.lancamentos
  return (
    <>
      {mes.estado === 'parcial' && (
        <p className="fluxo-nota" data-testid="fluxo-detalhe-parcial">
          Mês <b>parcial</b>: ao menos uma conta não tem extrato que cubra o mês inteiro. Os valores são só o que está documentado.
        </p>
      )}
      <div className="fluxo-tabela-rolagem">
        <table className="ver-detalhes__tabela" data-testid="fluxo-detalhe-tabela">
          <thead>
            <tr>
              <th scope="col">Crédito</th>
              <th scope="col">Tipo / natureza</th>
              <th scope="col">Ativo</th>
              <th scope="col">Titular</th>
              <th scope="col" className="fluxo-n">Valor</th>
              <th scope="col">Fonte</th>
            </tr>
          </thead>
          <tbody>
            {linhas.length === 0 ? (
              <tr>
                <td colSpan={6} className="fluxo-sub" data-testid="fluxo-detalhe-zero">
                  Mês coberto sem lançamentos: zero legítimo.
                </td>
              </tr>
            ) : (
              linhas.map((l, i) => (
                <tr key={`${l.data}-${l.fonte}-${i}`} data-testid="fluxo-lancamento">
                  <td>{l.data.slice(8, 10)}/{l.data.slice(5, 7)}</td>
                  <td>
                    <AmostraTraco tipo={l.tipo} /> {TIPOS_FLUXO_VISUAL[l.tipo].curto}
                    <br />
                    <span className="fluxo-sub">{l.natureza}</span>
                  </td>
                  <td>{l.ativo ?? <span className="fluxo-sub">agregado</span>}</td>
                  <td>{l.titular}</td>
                  <td className={`fluxo-n${l.valor.centavos < 0 ? ' fluxo-neg' : ''}`}>{dinheiro(l.valor.valor)}</td>
                  <td className="fluxo-sub">{l.fonte}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="fluxo-sub">
        Aluguel Ações é líquido de IR, corretagem, emolumentos e reembolso: descontos maiores que o crédito do mês aparecem <span className="fluxo-neg">negativos</span>. Resultado realizado não entra neste total.
      </p>
    </>
  )
}
