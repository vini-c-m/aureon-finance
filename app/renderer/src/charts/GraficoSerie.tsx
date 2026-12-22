import { useId, useMemo, useRef, type KeyboardEvent as TeclaReact, type ReactNode } from 'react'
import { Area, CartesianGrid, ComposedChart, Line, Tooltip, XAxis, YAxis } from 'recharts'
import { useLargura } from './graficos'

/**
 * Gráfico de área/linha das séries temporais, no padrão do "Area Chart Interactive" do shadcn/ui sobre o Recharts: gradiente
 * translúcido sob a linha, linha suave, tooltip em cartão e entrada animada curta.
 *
 * É só uma REPRESENTAÇÃO: recebe séries já calculadas e NÃO calcula nada financeiro.
 *  - `null` = dado ausente: a linha NÃO atravessa o buraco e nada é interpolado nem tratado como zero (`connectNulls` fica desligado);
 *    um ponto isolado continua visível (cada ponto é um marcador).
 *  - Curva `monotone` (monotonicidade preservada): a suavização nunca cria máximo/mínimo que os dados não tenham.
 *  - O eixo Y vai do domínio informado (padrão: 0 ao máximo), com os valores exatos (formatados por quem usa) — o gradiente não distorce a leitura.
 *  - Sem perspectiva 3D. Os marcadores interativos continuam sendo botões focáveis (teclado) e carregam o rótulo acessível.
 */
export interface CategoriaSerie {
  chave: string
  rotulo: string
  /** Segunda linha sob o rótulo do eixo X (estado do período: "sem documento", "divergente"…). */
  nota?: string
  /** Período em destaque (selecionado): rótulo em negrito. */
  ativa?: boolean
}
export interface SerieGrafico {
  chave: string
  nome: string
  cor: string
  valores: Array<number | null>
  /** Cor do preenchimento em gradiente (padrão: `cor`). */
  corArea?: string
  /** Linha tracejada sem preenchimento (referência, ex.: benchmark). */
  referencia?: boolean
}
export interface FocoSerie { serie: string; indice: number }

interface Props {
  categorias: CategoriaSerie[]
  series: SerieGrafico[]
  altura?: number
  /** Largura fixa (px); sem ela o gráfico acompanha a largura do contêiner. */
  largura?: number
  /** Formata um valor do eixo Y; `null` esconde o eixo (valores ocultos / série sem eixo). */
  formatarY: ((v: number) => string) | null
  /** Domínio do eixo Y. */
  dominio: [number, number]
  ticksY?: number[]
  grade?: boolean
  /** Folga (px) nas duas pontas do eixo X: rótulos de ponto e marcadores das pontas não são cortados. */
  folgaX?: number
  /** Marcadores focáveis com hover/teclado (padrão). Falso = marcadores apenas visuais. */
  interativo?: boolean
  foco?: FocoSerie | null
  aoFocar?: (f: FocoSerie | null) => void
  /** Conteúdo do tooltip de uma categoria (mês); já mascarado por quem usa. Sem ele, não há tooltip. */
  tooltip?: (indice: number) => ReactNode
  rotuloPonto?: (serie: SerieGrafico, indice: number) => string
  idPonto?: (serie: SerieGrafico, indice: number) => string
  /** Texto desenhado acima do marcador (ex.: o percentual do mês); `null` = sem texto. */
  textoPonto?: (serie: SerieGrafico, indice: number) => string | null
  /** Marcador de destaque (ex.: mês selecionado): maior e na cor indicada. */
  destaque?: (serie: SerieGrafico, indice: number) => string | null
  /** Clique/Enter/Espaço num marcador (ex.: escolher o mês). Só quem usa decide o efeito; o gráfico não calcula nada. */
  aoSelecionar?: (serie: SerieGrafico, indice: number) => void
  rotuloGrafico: string
  testId?: string
  /** Movimento reduzido: sem animação de entrada (a entrada é uma revelação CSS curta; os marcadores existem desde o primeiro quadro). */
  reduzido?: boolean
}

interface PontoProps { cx?: number; cy?: number; index?: number }
interface TickProps { x?: number; y?: number; index?: number; payload?: { value: string } }

export function GraficoSerie({ categorias, series, altura = 232, largura: larguraFixa, formatarY, dominio, ticksY, grade = true, folgaX = 0, interativo = true, foco = null, aoFocar, tooltip, rotuloPonto, idPonto, textoPonto, destaque, aoSelecionar, rotuloGrafico, testId, reduzido = false }: Props) {
  const contenedor = useRef<HTMLDivElement>(null)
  const medida = useLargura(contenedor, 640)
  const largura = larguraFixa ?? medida
  const uid = useId().replace(/:/g, '')
  const dados = useMemo(() => categorias.map((c, i) => ({ rotulo: c.rotulo, ...Object.fromEntries(series.map((s) => [s.chave, s.valores[i] ?? null])) })), [categorias, series])
  const [lo, hi] = dominio
  const ticks = ticksY ?? (formatarY ? (lo === 0 && hi > 0 ? [0, hi / 2, hi] : [lo, hi]) : undefined)
  const temNota = categorias.some((c) => c.nota)

  const ponto = (s: SerieGrafico) => ({ cx, cy, index }: PontoProps) => {
    const i = index ?? -1
    const v = s.valores[i]
    if (v === null || v === undefined || cx === undefined || cy === undefined) return <g key={`${s.chave}-${i}`} />
    const ativo = foco?.serie === s.chave && foco.indice === i
    const marca = destaque?.(s, i) ?? null
    const cor = marca ?? s.cor
    const texto = textoPonto?.(s, i) ?? null
    return (
      <g key={`${s.chave}-${i}`}>
        {(ativo || marca) && <circle cx={cx} cy={cy} r={ativo ? 11 : 9} fill={cor} fillOpacity={0.18} pointerEvents="none" />}
        {texto !== null && (
          <text x={cx} y={cy - 10} textAnchor="middle" fill={marca ? "var(--cor-texto-principal)" : "var(--cor-texto-secundario)"} fontSize={15} pointerEvents="none">
            {texto}
          </text>
        )}
        {interativo ? (
          <circle
            cx={cx}
            cy={cy}
            r={ativo ? 6 : marca ? 5 : 4}
            fill={cor}
            stroke="var(--cor-superficie, #fff)"
            strokeWidth="2"
            tabIndex={0}
            role="button"
            className="serie__ponto"
            data-testid={idPonto?.(s, i)}
            aria-label={rotuloPonto?.(s, i)}
            onMouseEnter={() => aoFocar?.({ serie: s.chave, indice: i })}
            onMouseLeave={() => aoFocar?.(null)}
            onFocus={() => aoFocar?.({ serie: s.chave, indice: i })}
            onBlur={() => aoFocar?.(null)}
            {...(aoSelecionar
              ? {
                  onClick: () => aoSelecionar(s, i),
                  onKeyDown: (e: TeclaReact) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      aoSelecionar(s, i)
                    }
                  },
                  style: { cursor: 'pointer' }
                }
              : {})}
          />
        ) : (
          <circle cx={cx} cy={cy} r={marca ? 4.6 : 3.4} fill={cor} stroke="var(--cor-superficie, #0d1511)" strokeWidth="1.5" pointerEvents="none" />
        )}
      </g>
    )
  }

  const tick = ({ x = 0, y = 0, index = 0, payload }: TickProps) => {
    const c = categorias[index]
    return (
      <g transform={`translate(${x},${y})`}>
        <text y={12} textAnchor="middle" fill={c?.ativa ? "var(--cor-texto-principal)" : "var(--cor-texto-auxiliar)"} fontWeight={c?.ativa ? 600 : 400} fontSize={14.5}>
          {payload?.value}
        </text>
        {c?.nota && (
          <text y={31} textAnchor="middle" fill="#f5b942" fontSize={14}>
            {c.nota}
          </text>
        )}
      </g>
    )
  }

  return (
    <div className={`serie${reduzido ? '' : ' serie--entrada'}`} ref={contenedor} data-testid={testId} role={interativo ? 'group' : 'img'} aria-label={rotuloGrafico}>
      <ComposedChart width={largura} height={altura} data={dados} margin={{ top: 18, right: 16, bottom: temNota ? 16 : 4, left: formatarY ? 4 : 8 }}>
        <defs>
          {series.filter((s) => !s.referencia).map((s) => (
            <linearGradient key={s.chave} id={`${uid}-${s.chave}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.corArea ?? s.cor} stopOpacity={0.42} />
              <stop offset="70%" stopColor={s.corArea ?? s.cor} stopOpacity={0.1} />
              <stop offset="100%" stopColor={s.corArea ?? s.cor} stopOpacity={0.01} />
            </linearGradient>
          ))}
        </defs>
        {grade && <CartesianGrid vertical={false} stroke="var(--cor-neutro-grafico-secundario)" strokeOpacity={0.1} />}
        <XAxis dataKey="rotulo" padding={{ left: folgaX, right: folgaX }} tickLine={false} axisLine={false} tickMargin={8} interval={temNota ? 0 : 'preserveStartEnd'} minTickGap={18} tick={tick} {...(temNota ? { height: 50 } : {})} />
        <YAxis
          hide={formatarY === null}
          domain={[lo, hi > lo ? hi : lo + 1]}
          ticks={ticks}
          tickFormatter={(v: number) => (formatarY ? formatarY(v).replace(/\s/g, ' ') : '')}
          tickLine={false}
          axisLine={false}
          width={formatarY ? 126 : 0}
          tick={{ fill: 'var(--cor-texto-auxiliar)', fontSize: 14 }}
        />
        {tooltip && (
          <Tooltip
            cursor={{ stroke: '#4ad496', strokeOpacity: 0.5, strokeDasharray: '3 3', fill: 'rgba(74,212,150,0.06)' }}
            isAnimationActive={false}
            // No último ponto o tooltip fica DENTRO da área (vira para a esquerda), acima dos cartões vizinhos, e nunca captura o ponteiro
            // com o teclado, o ponto em foco também abre o tooltip.
            allowEscapeViewBox={{ x: false, y: true }}
            wrapperStyle={{ zIndex: 20, pointerEvents: 'none' }}
            {...(foco ? { defaultIndex: foco.indice, active: true } : {})}
            content={(p) => {
              const i = dados.findIndex((d) => d.rotulo === p.label)
              return p.active && i >= 0 ? <div className="serie-tip">{tooltip(i)}</div> : null
            }}
          />
        )}
        {series.map((s) =>
          s.referencia ? (
            <Line key={s.chave} dataKey={s.chave} type="monotone" stroke={s.cor} strokeWidth={1.5} strokeDasharray="4 3" connectNulls={false} isAnimationActive={false} dot={ponto(s)} activeDot={false} />
          ) : (
            <Area
              key={s.chave}
              dataKey={s.chave}
              type="monotone"
              stroke={s.cor}
              strokeWidth={2.2}
              fill={`url(#${uid}-${s.chave})`}
              connectNulls={false}
              baseValue={lo}
              isAnimationActive={false}
              dot={ponto(s)}
              activeDot={false}
              style={{ filter: `drop-shadow(0 0 5px ${s.cor}66)` }}
              className={`serie__area serie__area--${s.chave}`}
            />
          )
        )}
      </ComposedChart>
    </div>
  )
}
