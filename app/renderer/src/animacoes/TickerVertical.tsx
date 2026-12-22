import { useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import './ticker-vertical.css'

/*
 * Ticker Vertical — Hyperblur (https://hyperblur.dev/effects/ticker-vertical), registro oficial `https://hyperblur.dev/r/ticker-vertical.json` obtido em
 * 2026-11-18. MIT License, Copyright (c) 2026 Hyperblur.
 *
 * Mantido do original: props `items` ({ text, meta?, tag? }), `rows` = 5 (mín. 3), `rowHeight` = 34 (mín. 20), `speed` = 24 px/s, `columns` 1|2, `accent`;
 * a unidade repetida até preencher `rows + 1` linhas e duplicada para o laço sem emenda (keyframe de 0 a -50%); duração = linhas × altura ÷ velocidade;
 * faixa de destaque na linha do MEIO (uma segunda lista, recortada pela faixa, desenhada por cima com o realce); máscara que esmaece as bordas; pausa
 * com cursor ou foco; lista acessível separada (as colunas animadas são `aria-hidden`); `prefers-reduced-motion` para o movimento. O CSS foi movido do
 * `<style>` embutido para `ticker-vertical.css` (CSP do app: estilo só de arquivo), com o prefixo `hb-zz5` preservado.
 * Adaptações `Aureon:` (marcadas também no CSS):
 *  1. item com `aoAbrir` (clique abre o dado de origem; a faixa de destaque deixa o clique passar) e `id`/`testId`/`tom` (atenção);
 *  2. a lista acessível é de BOTÕES e, ao receber foco do teclado, aparece no lugar do letreiro (estática, rolável) — quem navega por Tab vê e aciona
 *     o que está focado; com `prefers-reduced-motion` ela é a única exibida;
 *  3. o contêiner não é focável (no original, tabIndex 0): o foco vai direto aos botões da lista acessível, e um clique numa linha não a abre;
 *  4. pausa explícita por prop `pausado` (preferência guardada, aba escondida);
 *  6. `alturaMaxima` (opcional): o texto da linha QUEBRA em vez de ser cortado com reticências (regra do app: nenhum texto cortado). A altura da linha
 *     passa a ser a da linha mais alta medida na largura atual (continua uniforme, então a faixa do meio e o laço seguem iguais) e o número de linhas
 *     visíveis se ajusta (ímpar, para haver linha do meio) para o letreiro caber nessa altura. Sem ela, o comportamento é o do original;
 *  7. na faixa do meio, só a cor muda (o original também aumenta o peso): com o mesmo peso, a linha que atravessa a borda coincide letra a letra;
 *  8. `cartoes`: cada item é um CARTÃO com moldura própria (contexto, título, valor, apoio, nota), todos da mesma altura (a do mais alto). O laço, a velocidade
 *     a máscara e as pausas são os mesmos; a faixa do meio deixa de ser uma caixa fixa (que cortava o texto que passava) e vira um foco: a segunda lista, com o
 *     cartão realçado, acende o cartão INTEIRO quando ele chega ao centro e o apaga ao sair (opacidade em CSS, na mesma duração e fase da rolagem). Assim nenhum texto atravessa a moldura: a moldura anda com ele.
 *  5. cores/tipografia do tema Aureon via variáveis (`ticker-vertical.css`); a lógica do original não muda.
 */
export interface TickerVerticalItem {
  text: string
  meta?: string
  tag?: string
  /** Aureon */
  id?: string
  testId?: string
  tom?: 'atencao'
  aoAbrir?: () => void
  /** Aureon (adaptação 8, só em `cartoes`): linha pequena do topo, informações curtas e observação discreta. */
  contexto?: string
  apoio?: readonly string[]
  nota?: string
  /** Aureon: conteúdo do valor no item acessível (ex.: número com contagem); padrão = `meta`. */
  metaAcessivel?: ReactNode
}

export interface TickerVerticalProps extends HTMLAttributes<HTMLDivElement> {
  items: TickerVerticalItem[]
  rows?: number
  rowHeight?: number
  speed?: number
  columns?: 1 | 2
  accent?: string
  /** Aureon */
  pausado?: boolean
  reduzido?: boolean
  rotuloAcessivel?: string
  /** Aureon: altura máxima do letreiro (px) — ativa as linhas que quebram texto e a altura de linha medida (adaptação 6). */
  alturaMaxima?: number
  /** Aureon: itens como cartões (adaptação 8). */
  cartoes?: boolean
}

/** Adaptação 8: cartões visíveis de uma vez — o do meio inteiro e parte dos vizinhos. */
const CARTOES_VISIVEIS = 2.3
/** Há keyframes de foco para laços de 3 a 12 cartões (ticker-vertical.css); fora disso usa o extremo. */
const keyframesDeFoco = (n: number) => `hb-zz5-foco-${Math.min(12, Math.max(3, n))}`
/** Fase (0–1) em que a animação de foco do k-ésimo cartão precisa começar para o pico coincidir com a passagem dele pelo centro. */
export const faseDoFoco = (k: number, n: number): number => {
  const f = (0.5 - (k - (CARTOES_VISIVEIS - 1) / 2) / n) % 1
  return f < 0 ? f + 1 : f
}

/** Adaptação 8: miolo do cartão. Só `<span>`: também é usado dentro dos botões da lista acessível. */
function Cartao({ item, meta, numeroTestId }: { item: TickerVerticalItem; meta: ReactNode; numeroTestId?: string | undefined }) {
  return (
    <span className="hb-zz5-c">
      <span className="hb-zz5-c__principal">
        {item.contexto ? <span className="hb-zz5-c__ctx">{item.contexto}</span> : null}
        {item.tag ? <span className="hb-zz5-c__tit">{item.tag}</span> : null}
        {meta ? <span className="hb-zz5-c__val" {...(numeroTestId ? { 'data-testid': numeroTestId } : {})}>{meta}</span> : null}
      </span>
      {(item.apoio && item.apoio.length > 0) || item.nota ? (
        <span className="hb-zz5-c__compl">
          {item.apoio?.map((a, i) => <span key={i} className="hb-zz5-c__apoio">{a}</span>)}
          {item.nota ? <span className="hb-zz5-c__nota">{item.nota}</span> : null}
        </span>
      ) : null}
    </span>
  )
}

function Rows({ list, comIds, cartoes = false, foco = false }: { list: TickerVerticalItem[]; comIds: boolean; cartoes?: boolean; foco?: boolean }) {
  // Aureon: só a PRIMEIRA ocorrência de cada item na lista principal leva o `data-testid` (as repetições do laço não duplicam identificador)
  const vistos = new Set<string>()
  return (
    <>
      {list.map((item, i) => {
        const primeiro = comIds && item.testId !== undefined && !vistos.has(item.testId)
        if (item.testId) vistos.add(item.testId)
        return (
          <li
            key={i}
            className={`hb-zz5-r${cartoes ? ' hb-zz5-r--cartao' : ''}${item.aoAbrir ? ' hb-zz5-r--abre' : ''}${item.tom === 'atencao' ? ' hb-zz5-r--atencao' : ''}`}
            title={item.meta ? `${item.text} — ${item.meta}` : item.text}
            onClick={item.aoAbrir}
            {...(foco ? { style: { ['--hb-zz5-fase' as string]: faseDoFoco(i, list.length).toFixed(4) } as CSSProperties } : {})}
            {...(primeiro ? { 'data-testid': item.testId } : {})}
          >
            {cartoes ? <Cartao item={item} meta={item.meta} numeroTestId={primeiro && item.id ? `insight-numero-${item.id}` : undefined} /> : (
              <>
                {item.tag ? <span className="hb-zz5-tg">{item.tag}</span> : null}
                <span className="hb-zz5-x">{item.text}</span>
                {item.meta ? <span className="hb-zz5-m" {...(primeiro && item.id ? { 'data-testid': `insight-numero-${item.id}` } : {})}>{item.meta}</span> : null}
              </>
            )}
          </li>
        )
      })}
    </>
  )
}

function Column({ unit, reverse, dur, comIds, cartoes }: { unit: TickerVerticalItem[]; reverse: boolean; dur: string; comIds: boolean; cartoes: boolean }) {
  const style = { ['--hb-zz5-dur' as string]: `${dur}s`, ['--hb-zz5-dir' as string]: reverse ? 'reverse' : 'normal', ...(cartoes ? { ['--hb-zz5-foco' as string]: keyframesDeFoco(unit.length) } : {}) } as CSSProperties
  return (
    <div className="hb-zz5-col" style={style} aria-hidden="true">
      <ul className="hb-zz5-list">
        <Rows list={unit} comIds={comIds} cartoes={cartoes} />
        <Rows list={unit} comIds={false} cartoes={cartoes} />
      </ul>
      <div className="hb-zz5-band">
        <ul className="hb-zz5-list">
          <Rows list={unit} comIds={false} cartoes={cartoes} foco={cartoes} />
          <Rows list={unit} comIds={false} cartoes={cartoes} foco={cartoes} />
        </ul>
      </div>
    </div>
  )
}

export function TickerVertical({
  items,
  rows = 5,
  rowHeight = 34,
  speed = 24,
  columns = 1,
  accent = '#2f7bff',
  className = '',
  style,
  pausado = false,
  reduzido = false,
  rotuloAcessivel,
  alturaMaxima,
  cartoes = false,
  ...rest
}: TickerVerticalProps) {
  // Aureon (adaptação 6): mede a linha mais alta (texto quebrando) na largura atual
  const medida = useRef<HTMLDivElement>(null)
  const [medidaRh, setMedidaRh] = useState<number | null>(null)
  useLayoutEffect(() => {
    const caixa = medida.current
    if (!alturaMaxima || !caixa) return undefined
    const medir = () => {
      const alturas = [...caixa.querySelectorAll('li')].map((li) => Math.ceil(li.getBoundingClientRect().height))
      const maior = Math.max(0, ...alturas)
      if (maior > 0) setMedidaRh((atual) => (atual === maior ? atual : maior))
    }
    medir()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(medir)
    ro.observe(caixa)
    return () => ro.disconnect()
  }, [alturaMaxima, items])
  const rh = Math.max(20, rowHeight, medidaRh ?? 0)
  const linhasQueCabem = alturaMaxima ? Math.max(3, Math.floor(alturaMaxima / rh)) : rows
  const count = Math.max(3, Math.round(Math.min(rows, linhasQueCabem % 2 === 0 ? linhasQueCabem - 1 : linhasQueCabem)))
  const n = items.length
  const repeat = n === 0 ? 1 : Math.max(1, Math.ceil((count + 1) / n))
  const unit = Array.from({ length: n * repeat }, (_, i) => items[i % n]!)
  const dur = n === 0 ? '1' : ((unit.length * rh) / Math.max(4, speed)).toFixed(2)
  const shift = Math.floor(n / 2)
  const second = n === 0 ? unit : Array.from({ length: n * repeat }, (_, i) => items[(i + shift) % n]!)
  const cols = columns === 2 ? 2 : 1

  return (
    <div
      role="group"
      {...rest}
      className={`hb-zz5${cartoes ? ' hb-zz5--cartoes' : ''}${pausado ? ' hb-zz5--pausado' : ''}${reduzido ? ' hb-zz5--reduzido' : ''}${alturaMaxima ? ' hb-zz5--quebra' : ''}${className ? ` ${className}` : ''}`}
      style={{
        ['--hb-zz5-accent' as string]: accent,
        ['--hb-zz5-rh' as string]: `${rh}px`,
        ['--hb-zz5-rows' as string]: cartoes ? CARTOES_VISIVEIS : count,
        ['--hb-zz5-half' as string]: `${cartoes ? Math.round(((CARTOES_VISIVEIS - 1) / 2) * rh) : Math.floor(count / 2) * rh}px`,
        ['--hb-zz5-n' as string]: cols,
        ...style
      }}
    >
      {/* Aureon (adaptação 6): linhas invisíveis, na largura real, só para medir a altura do texto quebrado */}
      {alturaMaxima ? (
        <div ref={medida} className="hb-zz5-medida" aria-hidden="true">
          <ul>
            <Rows list={items} comIds={false} cartoes={cartoes} />
          </ul>
        </div>
      ) : null}
      {/* Aureon: lista acessível de botões (no original, texto só para leitor de tela); aparece no lugar do letreiro quando recebe foco */}
      <ul className="hb-zz5-sr" aria-label={rotuloAcessivel}>
        {items.map((item, i) => (
          <li key={i}>
            {item.aoAbrir ? (
              <button type="button" className={`hb-zz5-a${item.tom === 'atencao' ? ' hb-zz5-r--atencao' : ''}`} onClick={item.aoAbrir} {...(item.testId ? { [reduzido ? 'data-testid' : 'data-a11y-testid']: item.testId } : {})}>
                {cartoes ? <Cartao item={item} meta={item.metaAcessivel ?? item.meta} numeroTestId={reduzido && item.id ? `insight-numero-${item.id}` : undefined} /> : (
                  <>
                    {item.tag ? <span className="hb-zz5-tg">{item.tag}</span> : null}
                    <span className="hb-zz5-x">{item.text}</span>
                    {item.meta ? <span className="hb-zz5-m" {...(reduzido && item.id ? { 'data-testid': `insight-numero-${item.id}` } : {})}>{item.metaAcessivel ?? item.meta}</span> : null}
                  </>
                )}
              </button>
            ) : (
              <span className={`hb-zz5-a${item.tom === 'atencao' ? ' hb-zz5-r--atencao' : ''}`} {...(reduzido && item.testId ? { 'data-testid': item.testId } : {})}>
                {cartoes ? <Cartao item={item} meta={item.metaAcessivel ?? item.meta} numeroTestId={reduzido && item.id ? `insight-numero-${item.id}` : undefined} /> : (
                  <>
                    {item.tag ? <span className="hb-zz5-tg">{item.tag}: </span> : null}
                    <span className="hb-zz5-x">{item.text}</span>
                    {item.meta ? <span className="hb-zz5-m" {...(reduzido && item.id ? { 'data-testid': `insight-numero-${item.id}` } : {})}>{item.metaAcessivel ?? item.meta}</span> : null}
                  </>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      {n === 0 || reduzido ? null : (
        <div className="hb-zz5-cols">
          <Column unit={unit} reverse={false} dur={dur} comIds cartoes={cartoes} />
          {cols === 2 ? <Column unit={second} reverse dur={dur} comIds={false} cartoes={cartoes} /> : null}
        </div>
      )}
    </div>
  )
}
