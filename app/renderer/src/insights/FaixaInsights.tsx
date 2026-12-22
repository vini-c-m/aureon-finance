import { useEffect, useRef, useState } from 'react'
import CountUp from '../animacoes/CountUp'
import { Marquee } from '../animacoes/Marquee'
import { TickerVertical, type TickerVerticalItem } from '../animacoes/TickerVertical'
import { CartaoInsight } from './CartaoInsight'
import { formatarPorTipo } from './calculos'
import { useMovimento } from './movimento'
import type { DestinoInsight, InsightVisual, SelecaoInsights } from './tipos'
import './insights.css'

/*
 * Faixa de destaques (Aureon Insights). SÓ APRESENTAÇÃO: a seleção, os números (já calculados e formatados), o recorte (mês, titular), o mascaramento
 * ("Ocultar valores") e o destino do clique chegam prontos de cada tela — nada aqui calcula ou interpreta dado financeiro.
 *  - `marquee` (Home "Em movimento" e Despesas "Destaques do mês"): Marquee VERTICAL da Magic UI (`animacoes/Marquee.tsx`), rolagem contínua com pausa
 *    ao passar o cursor ou focar; os cartões são os mesmos de antes (`CartaoInsight`).
 *  - `ticker` (Patrimônio "Destaques do patrimônio"): Ticker Vertical da Hyperblur (`animacoes/TickerVertical.tsx`), letreiro de CARTÕES (
 *    contexto, título, valor, apoio e nota) com o do meio em destaque, pausa no cursor/foco; clique no cartão (ou Enter no item focado) abre o dado.
 * Comum: com `prefers-reduced-motion` nada se move (lista estática na mesma altura); a pausa escolhida pela pessoa (lembrada, compartilhada pelas três
 * faixas) e a aba escondida param o movimento; com poucos destaques (que cabem no espaço) não há movimento.
 */
export type EstiloFaixa = 'marquee' | 'ticker'
/** Cartões visíveis de uma vez na faixa marquee (a altura é a mesma da lista anterior). */
export const CARTOES_VISIVEIS = 3
/** Altura mínima do cartão do letreiro do Patrimônio; a real é medida (a do cartão mais alto). */
const ALTURA_CARTAO = 104
/** Segundos por cartão no marquee (≈ 28 s para 4 cartões, a referência pedida). */
const SEGUNDOS_POR_CARTAO = 7
const VERDE_AUREON = '#4ad496'

export function FaixaInsights({
  titulo,
  escopo,
  selecao,
  chave,
  aoAbrir,
  testId,
  estilo
}: {
  titulo: string
  escopo: string
  selecao: SelecaoInsights
  /** Muda quando muda o recorte (mês, visão, titular): a faixa recomeça e os números animam do valor anterior para o novo. */
  chave: string
  aoAbrir: (d: DestinoInsight) => void
  testId: string
  estilo: EstiloFaixa
}) {
  const { itens, indisponiveis, suspenso } = selecao
  const ultimos = useRef(new Map<string, number>())
  const anteriores = useRef(new Map<string, number>())
  const chaveAnterior = useRef(chave)
  if (chaveAnterior.current !== chave) {
    anteriores.current = new Map(ultimos.current)
    chaveAnterior.current = chave
  }
  useEffect(() => {
    for (const it of itens) if (it.numero?.valor !== undefined) ultimos.current.set(it.id, it.numero.valor)
  }, [itens])

  if (itens.length === 0) {
    return suspenso ? (
      <p className="ins__aviso" data-testid={`${testId}-suspenso`} role="status">
        {suspenso}
      </p>
    ) : null
  }
  return <Miolo key={chave} titulo={titulo} escopo={escopo} itens={itens} indisponiveis={indisponiveis} suspenso={suspenso} aoAbrir={aoAbrir} testId={testId} anteriores={anteriores.current} estilo={estilo} />
}

function Miolo({
  titulo,
  escopo,
  itens,
  indisponiveis,
  suspenso,
  aoAbrir,
  testId,
  anteriores,
  estilo
}: {
  titulo: string
  escopo: string
  itens: InsightVisual[]
  indisponiveis: string[]
  suspenso: string | null
  aoAbrir: (d: DestinoInsight) => void
  testId: string
  anteriores: Map<string, number>
  estilo: EstiloFaixa
}) {
  const n = itens.length
  // Movimento só quando os destaques não cabem no espaço (com poucos, a faixa fica parada e sem controles de movimento).
  const anda = estilo === 'marquee' ? n > CARTOES_VISIVEIS : n >= 3
  const { reduzido, pausado, alternarPausa } = useMovimento()
  const [oculta, setOculta] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden')
  useEffect(() => {
    const aoMudar = () => setOculta(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', aoMudar)
    return () => document.removeEventListener('visibilitychange', aoMudar)
  }, [])
  const parado = pausado || oculta

  const abrir = (it: InsightVisual) => (it.destino ? () => aoAbrir(it.destino!) : undefined)
  const cartao = (it: InsightVisual, copia: number) =>
    copia === 0 ? (
      <CartaoInsight key={it.id} insight={it} de={anteriores.get(it.id)} aoAbrir={abrir(it)} />
    ) : (
      <CartaoInsight key={it.id} insight={it} visivel={false} copia aoAbrir={abrir(it)} />
    )

  let corpo
  if (estilo === 'marquee') {
    corpo =
      anda && !reduzido ? (
        <Marquee
          vertical
          pauseOnHover
          repeat={2}
          pausado={parado}
          className="ins-marquee"
          style={{ ['--duration' as string]: `${n * SEGUNDOS_POR_CARTAO}s`, ['--gap' as string]: '8px' }}
          data-testid={`${testId}-lista`}
          data-movimento={parado ? 'parado' : 'rolando'}
        >
          {(copia) => itens.map((it) => cartao(it, copia))}
        </Marquee>
      ) : (
        <div
          className={`ins-lista${reduzido && anda ? ' ins-lista--rolavel' : ''}`}
          style={{ ['--ins-k' as string]: Math.min(CARTOES_VISIVEIS, n) }}
          data-testid={`${testId}-lista`}
          {...(reduzido && anda ? { tabIndex: 0, role: 'region', 'aria-label': `${titulo}: lista rolável` } : {})}
        >
          {itens.map((it) => (
            <div className="ins-lista__item" key={it.id}>
              {cartao(it, 0)}
            </div>
          ))}
        </div>
      )
  } else {
    const linhas: TickerVerticalItem[] = itens.map((it) => {
      const de = anteriores.get(it.id)
      const num = it.numero
      const contar = !!num && num.valor !== undefined && !num.mascarado && num.tipo !== 'texto' && de !== undefined && de !== num.valor
      return {
        id: it.id,
        testId: `insight-${it.id}`,
        tag: it.rotulo,
        text: it.ressalva ? `${it.frase} · ${it.ressalva}` : it.frase,
        contexto: escopo,
        apoio: it.cartao?.apoio ?? [it.frase],
        nota: it.cartao ? it.cartao.nota : it.ressalva,
        meta: num?.texto,
        metaAcessivel: contar ? <CountUp para={num!.valor!} de={de} texto={num!.texto} formatador={(v) => formatarPorTipo(v, num!.tipo)} /> : undefined,
        ...(it.tom === 'atencao' ? { tom: 'atencao' as const } : {}),
        ...(it.destino ? { aoAbrir: () => aoAbrir(it.destino!) } : {})
      }
    })
    corpo = (
      <TickerVertical
        items={linhas}
        rows={3}
        rowHeight={ALTURA_CARTAO}
        cartoes
        accent={VERDE_AUREON}
        pausado={parado || !anda}
        reduzido={reduzido || !anda}
        rotuloAcessivel={titulo}
        alturaMaxima={3 * ALTURA_CARTAO}
        className="ins-ticker"
        data-testid={`${testId}-lista`}
        data-movimento={!anda || reduzido ? 'estatico' : parado ? 'parado' : 'rolando'}
      />
    )
  }

  const rodape =
    estilo === 'ticker' && indisponiveis.length > 0 ? (
      <details className="ins__indisp" data-testid={`${testId}-indisponiveis`}>
        <summary>
          {indisponiveis.length} {indisponiveis.length === 1 ? 'destaque indisponível' : 'destaques indisponíveis'} neste período
        </summary>
        <ul>
          {indisponiveis.map((t) => <li key={t}>{t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1).replace(/\.$/, '')}.</li>)}
        </ul>
      </details>
    ) : indisponiveis.length > 0 ? (
      <span data-testid={`${testId}-indisponiveis`}>
        {indisponiveis.length} {indisponiveis.length === 1 ? 'destaque indisponível' : 'destaques indisponíveis'} neste recorte: {indisponiveis.map((t) => t.replace(/\.$/, '')).join('; ')}.
      </span>
    ) : (
      <span />
    )

  return (
    <section className={`ins ins--${estilo}${reduzido ? ' ins--reduzido' : ''}`} aria-label={titulo} data-testid={testId}>
      <div className="ins__cab">
        <div className="ins__tit">
          <h3>{titulo}</h3>
          {/* no letreiro de Patrimônio o contexto está em cada cartão */}
          {estilo !== 'ticker' && <span className="ins__esc">{escopo}</span>}
        </div>
        {anda && (
          <div className="ins__ctl">
            {!reduzido && (
              <button type="button" data-testid={`${testId}-pausa`} aria-pressed={pausado} aria-label={pausado ? 'Retomar o movimento dos destaques' : 'Pausar o movimento dos destaques'} onClick={alternarPausa}>
                {pausado ? '▶' : '❚❚'}
              </button>
            )}
            <span className="ins__cont" data-testid={`${testId}-contador`}>
              {n} destaques
            </span>
          </div>
        )}
      </div>
      {corpo}
      {suspenso && (
        <p className="ins__aviso" data-testid={`${testId}-suspenso`} role="status">
          {suspenso}
        </p>
      )}
      <div className="ins__rodape">
        {rodape}
        <span>{estilo === 'ticker' ? 'Clique em um destaque para ver o dado' : 'Números já calculados pelo Aureon · clique para ver o dado'}</span>
      </div>
    </section>
  )
}
