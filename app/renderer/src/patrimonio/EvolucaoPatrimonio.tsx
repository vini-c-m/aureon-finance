import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { EvolucaoPatrimonialIpc, SerieEvolucaoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'
import { GraficoSerie, type CategoriaSerie, type FocoSerie, type SerieGrafico } from '../charts/GraficoSerie'
import { movimentoReduzido } from '../charts/graficos'
import { VerDetalhes } from './VerDetalhes'
import { Selo } from '../comunicacao/Selo'
import { Explicacao } from '../comunicacao/Explicacao'
import { ROTULO_TODOS_OS_TITULARES } from './rotulos'

/**
 * Evolução do patrimônio. Só DESENHA o que o backend entregou: séries por fonte (nunca somadas), meses sem posição
 * viram lacuna (a linha não cruza o buraco), nada é interpolado e a variação é do SALDO — não é rentabilidade. Com valores ocultos
 * nenhum número entra no DOM. Falha de leitura nunca vira "sem evolução".
 */
type Estado = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: EvolucaoPatrimonialIpc }

const COR_FONTE: Record<SerieEvolucaoIpc['fonte'], string> = { Ativos: '#009966', XP: '#5b8def', BTG: '#e0a43a' }
const NOME_FONTE: Record<SerieEvolucaoIpc['fonte'], string> = { Ativos: 'Ativos (consolidado informado)', XP: 'XP', BTG: 'BTG' }
/** Com um titular selecionado a série dos Ativos é a DELE; "consolidado" só descreve a série sem titular. */
const NOME_FONTE_DO_TITULAR: Record<SerieEvolucaoIpc['fonte'], string> = { ...NOME_FONTE, Ativos: 'Ativos (informado)' }
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

const indice = (p: { ano: number; mes: number }) => p.ano * 12 + p.mes - 1
const rotulo = (p: { ano: number; mes: number }) => `${MESES[p.mes - 1]}/${p.ano}`
const pct = (n: number) => `${n.toFixed(2).replace('.', ',')}%`

/**
 * `recarga` é o contador da tela de Patrimônio: muda quando o usuário declara a competência de um documento (o que move posições para um
 * mês). Sem ele a série ficava presa nos dados da montagem até o usuário trocar de tela. Só relê; nenhum cálculo muda aqui.
 * `titular`: o titular selecionado na tela (`null` = consolidado). A série é a DELE, calculada no processo principal — a mesma
 * leitura que já alimenta o KPI e os destaques da aba; aqui nada é recortado nem recalculado.
 */
interface PropsEvolucao {
  recarga?: number
  titular?: string | null
  mesSelecionado?: { ano: number; mes: number } | null
  aoSelecionarMes?: (mes: { ano: number; mes: number }) => void
}

export function useEvolucaoPatrimonio(recarga: number, titular: string | null, habilitado = true): Estado {
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' })
  const titularLido = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (!habilitado) return
    let cancelado = false
    // trocar de titular nunca deixa a série do outro na tela enquanto a nova carrega (uma releitura do MESMO recorte mantém a série atual, sem piscar)
    if (titularLido.current !== titular) setEstado({ tipo: 'carregando' })
    titularLido.current = titular
    Promise.resolve()
      .then(() => window.aureon.patrimonio.evolucao(titular !== null ? { titular } : undefined))
      .then((dados) => !cancelado && setEstado({ tipo: 'pronto', dados }))
      .catch(() => !cancelado && setEstado({ tipo: 'erro' }))
    return () => {
      cancelado = true
    }
  }, [habilitado, recarga, titular])

  return titularLido.current === titular ? estado : { tipo: 'carregando' }
}

export function ResumoAnualPatrimonio({ estado, titular, separado = false }: { estado: Estado; titular: string | null; separado?: boolean }) {
  const { mascarar } = useValoresOcultos()
  if (estado.tipo !== 'pronto' || estado.dados.series.every((s) => s.pontos.length === 0)) return null
  const NOMES = titular !== null ? NOME_FONTE_DO_TITULAR : NOME_FONTE
  const resumoAnual = estado.dados.resumoAnual.some((f) => f.anos.length > 0) ? (
      <div data-testid="resumo-anual">
        <h3>Resumo anual do patrimônio</h3>
        {/* O que muda a leitura (dezembro; não é rentabilidade) fica visível; o porquê vai para o ⓘ. */}
        <p className="modulo__nota" data-testid="resumo-anual-nota">
          Patrimônio no <b>encerramento do ano (dezembro)</b> e crescimento sobre o dezembro anterior, por fonte.{' '}
          <Selo tipo="conceito">variação do saldo, não é rentabilidade</Selo>
          <Explicacao rotulo="Como ler o resumo anual">
            <p>É variação do saldo: inclui aportes, resgates e proventos. Ano sem dezembro não é estimado nem somado a partir dos meses.</p>
          </Explicacao>
        </p>
        {estado.dados.resumoAnual.map((f) => (
          <table key={f.fonte} className="ver-detalhes__tabela resumo-anual-tabela" data-testid={`resumo-anual-${f.fonte}`}>
            <caption className="patrimonio__nota-compacta">{NOMES[f.fonte]}</caption>
            <thead>
              <tr>
                <th scope="col">Ano</th>
                <th scope="col">Patrimônio no encerramento</th>
                <th scope="col">Crescimento (R$)</th>
                <th scope="col">Crescimento (%)</th>
                <th scope="col">Cobertura</th>
              </tr>
            </thead>
            <tbody>
              {f.anos.map((a) => (
                <tr key={a.ano} data-testid={`resumo-anual-${f.fonte}-${a.ano}`}>
                  <td data-rotulo="Ano">{a.ano}</td>
                  <td data-rotulo="Patrimônio no encerramento">{a.patrimonioEncerramento === null ? (a.encerramento === 'ambiguo' ? 'Ambíguo' : 'Sem dezembro') : mascarar(formatarMoedaExibicao(a.patrimonioEncerramento))}</td>
                  {a.crescimento ? (
                    <>
                      <td data-rotulo="Crescimento (R$)">{mascarar(formatarMoedaExibicao(a.crescimento.valor))}</td>
                      <td data-rotulo="Crescimento (%)">{pct(a.crescimento.percentual)}</td>
                    </>
                  ) : (
                    <td colSpan={2} data-rotulo="Crescimento" title={a.semCrescimento?.mensagem}>{a.semCrescimento?.mensagem ?? '—'}</td>
                  )}
                  <td data-rotulo="Cobertura">
                    {a.mesesComPosicao} de 12 meses com posição{a.encerramento === 'sem-dezembro' ? ` · último: ${MESES[a.ultimoMesComPosicao - 1]}/${a.ano} (parcial)` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
  ) : null
  return separado && resumoAnual
    ? <section className="modulo evolucao-anual" aria-label="Resumo anual do patrimônio">{resumoAnual}</section>
    : resumoAnual
}

export function EvolucaoPatrimonio({ recarga = 0, titular = null, ...props }: PropsEvolucao = {}) {
  const estado = useEvolucaoPatrimonio(recarga, titular)
  return <GraficoEvolucao {...props} titular={titular} estado={estado} />
}

export function GraficoEvolucao({ titular = null, mesSelecionado = null, aoSelecionarMes, estado, separado = false }: PropsEvolucao & { estado: Estado; separado?: boolean }) {
  const NOMES = titular !== null ? NOME_FONTE_DO_TITULAR : NOME_FONTE
  const { mascarar } = useValoresOcultos()
  const oculto = mascarar('__sonda__') !== '__sonda__'
  const [fontesOcultas, setFontesOcultas] = useState<Set<string>>(new Set())
  const [ano, setAno] = useState<number | null>(null)
  const [foco, setFoco] = useState<FocoSerie | null>(null)
  const [pontoCategoria, setPontoCategoria] = useState<string>('')

  const dados = estado.tipo === 'pronto' ? estado.dados : null
  const anos = useMemo(() => [...new Set((dados?.series ?? []).flatMap((s) => s.pontos.map((p) => p.ano)))].sort(), [dados])
  const series = useMemo(
    () =>
      (dados?.series ?? [])
        .filter((s) => !fontesOcultas.has(s.fonte))
        .map((s) => ({ ...s, pontos: s.pontos.filter((p) => ano === null || p.ano === ano) })),
    [dados, fontesOcultas, ano]
  )
  const visiveis = series.flatMap((s) => s.pontos)
  const periodosDisponiveis = useMemo(() => {
    const todos = new Map<number, { ano: number; mes: number }>()
    for (const s of dados?.series ?? []) for (const p of s.pontos) if (ano === null || p.ano === ano) todos.set(indice(p), { ano: p.ano, mes: p.mes })
    return [...todos.values()].sort((a, b) => indice(a) - indice(b))
  }, [dados, ano])

  // Sem recorte de titular, "Todos os titulares"; "não é rentabilidade" vira selo visível no cabeçalho.
  const cab = (comoLer?: ReactNode) => (
    <div className="modulo__cab">
      <h2>Evolução do patrimônio{comoLer}</h2>
      <span className="modulo__leg" data-testid="evolucao-recorte">
        {titular !== null ? `${titular} · ` : `${ROTULO_TODOS_OS_TITULARES} · `}por fonte e mês{' '}
        <Selo tipo="conceito">variação de saldo, não rentabilidade</Selo>
      </span>
    </div>
  )
  const cabecalho = cab()

  if (estado.tipo === 'carregando') {
    return (
      <section className="modulo evolucao" aria-label="Evolução do patrimônio" data-testid="evolucao" data-insight-alvo="patrimonio-evolucao">
        {cabecalho}
        <p className="modulo__nota" data-testid="evolucao-carregando">Carregando evolução…</p>
      </section>
    )
  }
  if (estado.tipo === 'erro') {
    return (
      <section className="modulo evolucao" aria-label="Evolução do patrimônio" data-testid="evolucao" data-insight-alvo="patrimonio-evolucao">
        {cabecalho}
        <p className="home__nota" role="status" data-testid="evolucao-erro">
          Não foi possível carregar a evolução. Isso não significa que não haja histórico.
        </p>
      </section>
    )
  }

  const semPontos = estado.dados.series.every((s) => s.pontos.length === 0)
  const semCompetencia = estado.dados.semCompetencia
  const notaSemCompetencia =
    semCompetencia.length > 0 ? (
      <p className="modulo__nota" data-testid="evolucao-sem-competencia">
        {semCompetencia.map((s) => `${s.quantidadePosicoes} ${s.quantidadePosicoes === 1 ? 'posição' : 'posições'} de ${s.fonte}`).join(', ')} sem mês
        declarada — fora de qualquer mês. Declare o mês do documento para que entre na série; o Aureon não atribui mês por suposição.
      </p>
    ) : null

  if (semPontos) {
    return (
      <section className="modulo evolucao" aria-label="Evolução do patrimônio" data-testid="evolucao" data-insight-alvo="patrimonio-evolucao">
        {cabecalho}
        <div className="pat-principal__indisp" data-testid="evolucao-indisponivel">
          <b>Evolução indisponível</b>
          <span>
            Ainda não há posição com mês comprovado (data do documento ou mês declarado por você). A posição atual não é usada para inventar histórico.
          </span>
        </div>
        {notaSemCompetencia}
      </section>
    )
  }

  // Escala: eixo X em meses de calendário contínuos (lacuna visível); eixo Y de zero ao maior total (base honesta). Ausente = null, nunca zero.
  const idxs = periodosDisponiveis.map(indice)
  const minX = idxs[0] ?? 0
  const maxX = idxs[idxs.length - 1] ?? 0
  const valores = visiveis.filter((p) => p.total !== null).map((p) => Number(p.total))
  const maxY = Math.max(1, ...valores)
  const categorias: CategoriaSerie[] = []
  for (let i = minX; i <= maxX; i++) categorias.push({ chave: String(i), rotulo: rotulo({ ano: Math.floor(i / 12), mes: (i % 12) + 1 }) })
  const seriesGrafico: SerieGrafico[] = series.map((s) => ({
    chave: s.fonte,
    nome: NOMES[s.fonte],
    cor: COR_FONTE[s.fonte],
    valores: categorias.map((_, k) => {
      const p = s.pontos.find((q) => indice(q) === minX + k)
      return p && p.total !== null ? Number(p.total) : null
    })
  }))
  const pontoDe = (fonte: SerieEvolucaoIpc['fonte'], i: number) => series.find((s) => s.fonte === fonte)?.pontos.find((p) => indice(p) === minX + i)

  const focoPonto = foco ? pontoDe(foco.serie as SerieEvolucaoIpc['fonte'], foco.indice) : undefined
  const todosPontos = (dados?.series ?? []).flatMap((s) => s.pontos.filter((p) => p.estado === 'ok').map((p) => ({ fonte: s.fonte, ponto: p })))
  const escolhido = todosPontos.find(({ fonte, ponto }) => `${fonte}:${indice(ponto)}` === pontoCategoria) ?? null

  const notaEvolucao = (
    <p className="modulo__nota" data-testid="evolucao-nota">
      Cada linha é uma fonte e as fontes <b>não são somadas</b>. A variação mostra quanto o saldo mudou entre meses seguidos: mistura mercado, aportes,
      resgates e proventos — <b>não é rentabilidade</b>. Mês sem documento aparece como lacuna, nunca como zero.
    </p>
  )
  const periodosTexto = (
    <p className="patrimonio__nota-compacta" data-testid="evolucao-periodos">
      Períodos disponíveis: {periodosDisponiveis.length === 0 ? 'nenhum no filtro' : periodosDisponiveis.map(rotulo).join(' · ')}
    </p>
  )
  const resumoAnual = separado ? null : <ResumoAnualPatrimonio estado={estado} titular={titular} />
  return (
    <>
    <section className="modulo evolucao" aria-label="Evolução do patrimônio" data-testid="evolucao" data-insight-alvo="patrimonio-evolucao">
      {aoSelecionarMes ? (
        cab(
          <Explicacao rotulo="Como ler esta evolução" testId="evolucao-como-ler">
            {notaEvolucao}
          </Explicacao>
        )
      ) : (
        <>
          {cabecalho}
          {notaEvolucao}
        </>
      )}

      <div className="evolucao__filtros">
        <div className="pat-pos__grupo" role="group" aria-label="Fontes da evolução">
          {estado.dados.series.map((s) => (
            <button
              key={s.fonte}
              type="button"
              className="selecao-direta"
              aria-pressed={!fontesOcultas.has(s.fonte)}
              data-testid={`evolucao-fonte-${s.fonte}`}
              onClick={() =>
                setFontesOcultas((atual) => {
                  const novo = new Set(atual)
                  if (novo.has(s.fonte)) novo.delete(s.fonte)
                  else novo.add(s.fonte)
                  return novo
                })
              }
            >
              <span aria-hidden="true" style={{ color: COR_FONTE[s.fonte] }}>● </span>
              {NOMES[s.fonte]}
            </button>
          ))}
        </div>
        {anos.length > 1 && (
          <div className="pat-pos__grupo" role="group" aria-label="Ano da evolução">
            <button type="button" className="selecao-direta" aria-pressed={ano === null} onClick={() => setAno(null)}>
              Todos os anos
            </button>
            {anos.map((a) => (
              <button key={a} type="button" className="selecao-direta" aria-pressed={ano === a} data-testid={`evolucao-ano-${a}`} onClick={() => setAno(a)}>
                {a}
              </button>
            ))}
          </div>
        )}
      </div>

      {!aoSelecionarMes && periodosTexto}

      {visiveis.length === 0 ? (
        <p className="estado-vazio__texto" data-testid="evolucao-filtro-vazio">Nenhum ponto com os filtros escolhidos.</p>
      ) : (
        <div className="evolucao__grafico">
          <GraficoSerie
            testId="evolucao-grafico"
            rotuloGrafico="Evolução do saldo por fonte e mês"
            categorias={categorias}
            series={seriesGrafico}
            dominio={[0, maxY]}
            formatarY={oculto ? null : (v) => formatarMoedaExibicao(v.toFixed(2))}
            foco={foco}
            aoFocar={setFoco}
            destaque={mesSelecionado ? (_s, i) => (minX + i === indice(mesSelecionado) ? '#e8c26a' : null) : undefined}
            aoSelecionar={aoSelecionarMes ? (_s, i) => aoSelecionarMes({ ano: Math.floor((minX + i) / 12), mes: ((minX + i) % 12) + 1 }) : undefined}
            reduzido={movimentoReduzido()}
            idPonto={(s, i) => `evolucao-ponto-${s.chave}-${Math.floor((minX + i) / 12)}-${((minX + i) % 12) + 1}`}
            rotuloPonto={(s, i) => {
              const p = pontoDe(s.chave as SerieEvolucaoIpc['fonte'], i)
              return `${s.nome}, ${categorias[i]!.rotulo}${oculto || !p || p.total === null ? '' : `: ${formatarMoedaExibicao(p.total)}`}`
            }}
            tooltip={(i) => (
              <>
                <b>{categorias[i]!.rotulo}</b>
                {seriesGrafico.map((s) => {
                  const p = pontoDe(s.chave as SerieEvolucaoIpc['fonte'], i)
                  return (
                    <span key={s.chave} className="serie-tip__l">
                      <i className="serie-tip__sq" style={{ background: s.cor }} />
                      {s.nome}{' '}
                      <span className="gf__num">{!p ? 'sem posição no mês' : p.total === null ? 'ambíguo' : mascarar(formatarMoedaExibicao(p.total))}</span>
                    </span>
                  )
                })}
              </>
            )}
          />
          <p className="patrimonio__nota-compacta" role="status" data-testid="evolucao-tooltip">
            {focoPonto
              ? `${NOMES[foco!.serie as SerieEvolucaoIpc['fonte']]} · ${rotulo(focoPonto)}: ${focoPonto.total === null ? 'sem total' : mascarar(formatarMoedaExibicao(focoPonto.total))} · ${focoPonto.quantidadePosicoes} posições`
              : 'Passe o mouse ou foque um ponto para ver o saldo do mês.'}
          </p>
        </div>
      )}

      {aoSelecionarMes && periodosTexto}
      {notaSemCompetencia}

      {!aoSelecionarMes && resumoAnual}

      <VerDetalhes testId="evolucao-detalhes">
        {series.map((s) => (
          <table key={s.fonte} className="ver-detalhes__tabela" data-testid={`evolucao-tabela-${s.fonte}`}>
            <caption className="patrimonio__nota-compacta">{NOMES[s.fonte]}</caption>
            <thead>
              <tr>
                <th scope="col">Mês</th>
                <th scope="col">Saldo</th>
                <th scope="col">Variação do saldo</th>
                <th scope="col">Posições</th>
              </tr>
            </thead>
            <tbody>
              {s.pontos.map((p) => (
                <tr key={indice(p)}>
                  <td>{rotulo(p)}</td>
                  <td>{p.total === null ? 'Ambíguo' : mascarar(formatarMoedaExibicao(p.total))}</td>
                  <td>
                    {p.variacao ? (
                      <>
                        {mascarar(formatarMoedaExibicao(p.variacao.valor))} ({pct(p.variacao.percentual)})
                      </>
                    ) : (
                      <span title={p.semVariacao?.mensagem}>{p.semVariacao?.mensagem ?? '—'}</span>
                    )}
                  </td>
                  <td>{p.quantidadePosicoes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}

        <label className="bem-manual__campo">
          <span>Composição por categoria de</span>
          <select data-testid="evolucao-categoria-seletor" value={pontoCategoria} onChange={(e) => setPontoCategoria(e.target.value)}>
            <option value="">Escolha fonte e mês</option>
            {todosPontos.map(({ fonte, ponto }) => (
              <option key={`${fonte}:${indice(ponto)}`} value={`${fonte}:${indice(ponto)}`}>
                {NOMES[fonte]} · {rotulo(ponto)}
              </option>
            ))}
          </select>
        </label>
        {escolhido && (
          <table className="ver-detalhes__tabela" data-testid="evolucao-categoria-tabela">
            <thead>
              <tr>
                <th scope="col">Categoria</th>
                <th scope="col">Valor</th>
              </tr>
            </thead>
            <tbody>
              {escolhido.ponto.composicaoPorCategoria.map((c, i) => (
                <tr key={i}>
                  <td>{c.categoria === null ? 'Sem classificação identificada' : c.subcategoria ? `${c.categoria} · ${c.subcategoria}` : c.categoria}</td>
                  <td>{mascarar(formatarMoedaExibicao(c.valor))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </VerDetalhes>
    </section>
    {aoSelecionarMes && !separado && <ResumoAnualPatrimonio estado={estado} titular={titular} separado />}
    </>
  )
}
