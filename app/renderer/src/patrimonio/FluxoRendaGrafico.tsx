import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as TeclaReact } from 'react'
import { Area, ComposedChart, CartesianGrid, Line, XAxis, YAxis } from 'recharts'
import { AnimatePresence, motion } from 'motion/react'
import type { MesFluxoRendaIpc, TipoFluxoRendaIpc } from '../../../application/ipc-contract'
import { useLargura } from '../charts/graficos'

/**
 * Gráfico anual do Fluxo de Renda (v2 aprovada). REPRESENTAÇÃO apenas: recebe a série pronta do backend e não soma
 * não acumula e não deriva nada financeiro (os centavos servem só à geometria; todo texto de valor vem formatado do DTO).
 *  - Mês `sem-documentacao` = lacuna: valor `null`, a curva NÃO atravessa (`connectNulls` desligado), nunca vira zero.
 *  - Mês `parcial`: fundo pontilhado, marcador vazio com anel tracejado e rótulo (não depende só de cor).
 *  - Negativo: abaixo da linha R$ 0; preenchimento vermelho abaixo, verde acima (recortes por clipPath, sem alterar a curva).
 *  - Tipos distinguidos por traço E forma de marcador, não só por cor. Curva `monotone`: a suavização não cria picos que os dados não têm.
 */
export const TIPOS_FLUXO_VISUAL: Record<TipoFluxoRendaIpc, { rotulo: string; curto: string; cor: string; traco: string; forma: 'circulo' | 'losango' | 'triangulo' }> = {
  Dividendos: { rotulo: 'Dividendos (inclui JCP)', curto: 'Dividendos', cor: '#7be0b0', traco: '', forma: 'circulo' },
  RendimentosFii: { rotulo: 'Rendimentos FIIs', curto: 'FIIs', cor: '#60a5fa', traco: '8 5', forma: 'losango' },
  RendimentosAcoes: { rotulo: 'Rendimentos de ações', curto: 'Ações', cor: '#c4a8ff', traco: '1 3', forma: 'losango' },
  AluguelAcoes: { rotulo: 'Aluguel Ações (líquido)', curto: 'Aluguel', cor: '#f5b942', traco: '2 5', forma: 'triangulo' }
}
const ORDEM: TipoFluxoRendaIpc[] = ['Dividendos', 'RendimentosFii', 'RendimentosAcoes', 'AluguelAcoes']
export const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const COR_TOTAL = '#4ad496'
const COR_NEG = '#f87171'
const COR_PARCIAL = '#f5b942'

export function AmostraTraco({ tipo }: { tipo: TipoFluxoRendaIpc }) {
  const v = TIPOS_FLUXO_VISUAL[tipo]
  return (
    <svg className="fluxo-amostra" width="30" height="8" viewBox="0 0 30 8" aria-hidden="true">
      <line x1="1" x2="29" y1="4" y2="4" stroke={v.cor} strokeWidth="2.2" strokeLinecap="round" strokeDasharray={v.traco || undefined} />
    </svg>
  )
}

function marcador(forma: 'circulo' | 'losango' | 'triangulo', cx: number, cy: number, r: number, cor: string) {
  const comum = { fill: '#080e0b', stroke: cor, strokeWidth: 1.6 }
  if (forma === 'losango') return <path d={`M${cx} ${cy - r * 1.2} L${cx + r * 1.2} ${cy} L${cx} ${cy + r * 1.2} L${cx - r * 1.2} ${cy} Z`} {...comum} />
  if (forma === 'triangulo') return <path d={`M${cx} ${cy - r * 1.2} L${cx + r * 1.15} ${cy + r} L${cx - r * 1.15} ${cy + r} Z`} {...comum} />
  return <circle cx={cx} cy={cy} r={r} {...comum} />
}

/** Degraus redondos do eixo Y (em centavos); o zero é sempre uma marca quando há negativos. Só geometria. */
function escalaY(valores: number[]): { mn: number; mx: number; ticks: number[] } {
  let mx = 0
  let mn = 0
  for (const v of valores) {
    mx = Math.max(mx, v)
    mn = Math.min(mn, v)
  }
  if (mx === 0 && mn === 0) mx = 100000
  const bruto = (mx - mn) / 5 || 1
  const mag = Math.pow(10, Math.floor(Math.log10(bruto / 100))) * 100
  const passo = ([1, 2, 2.5, 5, 10].map((f) => f * mag).find((v) => v >= bruto) ?? 10 * mag)
  mx = Math.ceil((mx * 1.04) / passo) * passo
  mn = mn < 0 ? Math.floor((mn * 1.04) / passo) * passo : 0
  const ticks: number[] = []
  for (let v = mn; v <= mx + 1e-6; v += passo) ticks.push(Math.round(v))
  return { mn, mx, ticks }
}

interface Props {
  meses: MesFluxoRendaIpc[]
  tipos: TipoFluxoRendaIpc[]
  selecionado: number | null
  foco: number | null
  aoFocar: (indice: number | null) => void
  aoSelecionar: (indice: number | null) => void
  mascarar: (texto: string) => string
  reduzido: boolean
  /** Conteúdo do tooltip do mês (já mascarado por quem usa). */
  tooltip: (indice: number) => React.ReactNode
  rotuloAcessivel: (indice: number) => string
  /** Muda quando filtro/ano/tipos mudam: reinicia a animação de entrada. */
  chaveEntrada: string
}

export function FluxoRendaGrafico({ meses, tipos, selecionado, foco, aoFocar, aoSelecionar, mascarar, reduzido, tooltip, rotuloAcessivel, chaveEntrada }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  // Animação de entrada só quando filtro/ano/tipos mudam (chaveEntrada): depois disso ela é desligada para que redimensionar a janela não a repita
  // (e os marcadores, que o Recharts só desenha ao fim da animação, não sumam durante o redesenho).
  const [animar, setAnimar] = useState(!reduzido)
  useEffect(() => {
    if (reduzido) return undefined
    setAnimar(true)
    const t = window.setTimeout(() => setAnimar(false), 1100)
    return () => window.clearTimeout(t)
  }, [chaveEntrada, reduzido])
  const uid = useId().replace(/:/g, '')
  const W = Math.max(300, useLargura(wrap, 1000))
  const estreito = W < 560
  const H = Math.round(Math.min(560, Math.max(300, W * 0.34)))
  const margem = { top: 28, right: estreito ? 10 : 24, bottom: 4, left: 0 }
  const yLargura = estreito ? 62 : 82
  const xAltura = 52
  const plotEsq = margem.left + yLargura
  const plotLarg = W - plotEsq - margem.right
  const banda = plotLarg / 12
  const plotTop = margem.top
  const plotAlt = H - margem.top - margem.bottom - xAltura

  const selecionadosOrdenados = ORDEM.filter((t) => tipos.includes(t))
  const dados = useMemo(
    () => meses.map((m) => ({ rotulo: MESES_CURTOS[m.mes - 1], total: m.total?.centavos ?? null, ...Object.fromEntries(ORDEM.map((t) => [t, m.valores[t]?.centavos ?? null])) })) as Array<Record<string, number | string | null>>,
    [meses]
  )
  const escala = useMemo(() => {
    const vs: number[] = []
    for (const m of meses) {
      if (m.total) vs.push(m.total.centavos)
      for (const t of selecionadosOrdenados) {
        const v = m.valores[t]
        if (v) vs.push(v.centavos)
      }
    }
    return escalaY(vs)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meses, tipos])
  const y = (v: number) => plotTop + (plotAlt * (escala.mx - v)) / (escala.mx - escala.mn)
  const x = (i: number) => plotEsq + banda * (i + 0.5)
  const y0 = y(0)

  const indiceDe = (clientX: number): number => {
    const r = wrap.current?.getBoundingClientRect()
    if (!r) return 0
    return Math.max(0, Math.min(11, Math.floor((clientX - r.left - plotEsq) / banda)))
  }
  const comDado = meses.map((m, i) => (m.estado !== 'sem-documentacao' ? i : -1)).filter((i) => i >= 0)

  const aoTeclar = (e: TeclaReact<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      aoFocar(Math.max(0, Math.min(11, (foco ?? selecionado ?? (e.key === 'ArrowRight' ? -1 : 12)) + (e.key === 'ArrowRight' ? 1 : -1))))
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      aoFocar(e.key === 'Home' ? 0 : 11)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (foco !== null) aoSelecionar(selecionado === foco ? null : foco)
    } else if (e.key === 'Escape') aoFocar(null)
  }

  const fmtEixo = (v: number) => mascarar((v / 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 }))

  // Cada intervalo contínuo sem documento é identificado uma vez, com os limites; as lacunas continuam hachuradas mês a mês.
  const mesesDoIntervalo = (i: number): number => {
    if (meses[i - 1]?.estado === 'sem-documentacao') return 0
    let fim = i
    while (meses[fim + 1]?.estado === 'sem-documentacao') fim += 1
    return fim - i + 1
  }
  const rotuloLacuna = (i: number): string | null => {
    const n = mesesDoIntervalo(i)
    if (n === 0) return null
    if (n === 1) return banda < 62 ? '∅' : 'sem doc.'
    return n * banda >= 200 ? `sem documento: ${MESES_CURTOS[i]}–${MESES_CURTOS[i + n - 1]}` : 'sem doc.'
  }

  const tick = ({ x: tx = 0, y: ty = 0, index = 0 }: { x?: number; y?: number; index?: number }) => {
    // O estado do mês é escrito uma vez, no alto da coluna; o eixo só nomeia o mês.
    if (!meses[index]) return <g />
    const sel = selecionado === index
    return (
      <g transform={`translate(${tx},${ty})`}>
        <text y={16} textAnchor="middle" fill={sel ? 'var(--cor-texto-principal)' : 'var(--cor-texto-secundario)'} fontSize={estreito ? 14 : 15} fontWeight={sel ? 700 : 400}>
          {MESES_CURTOS[index]}
        </text>
      </g>
    )
  }

  const pontoTotal = ({ cx, cy, index }: { cx?: number; cy?: number; index?: number }) => {
    const i = index ?? -1
    const m = meses[i]
    if (!m || m.total === null || cx === undefined || cy === undefined) return <g key={`t-${i}`} />
    const parcial = m.estado === 'parcial'
    const neg = m.total.centavos < 0
    const r = selecionado === i ? 7.5 : 5.2
    const cor = parcial ? COR_PARCIAL : neg ? COR_NEG : COR_TOTAL
    return (
      <g key={`t-${i}`} data-testid={`fluxo-ponto-${m.mes}`} data-estado={m.estado}>
        <circle cx={cx} cy={cy} r={r} fill={parcial ? '#080e0b' : cor} stroke={cor} strokeWidth={2.4} />
        {parcial && <circle cx={cx} cy={cy} r={r + 4} fill="none" stroke={COR_PARCIAL} strokeWidth={1} strokeDasharray="2 2" />}
      </g>
    )
  }
  const pontoTipo = (t: TipoFluxoRendaIpc) => ({ cx, cy, index }: { cx?: number; cy?: number; index?: number }) => {
    const i = index ?? -1
    if (meses[i]?.valores[t] == null || cx === undefined || cy === undefined) return <g key={`${t}-${i}`} />
    return <g key={`${t}-${i}`}>{marcador(TIPOS_FLUXO_VISUAL[t].forma, cx, cy, 3, TIPOS_FLUXO_VISUAL[t].cor)}</g>
  }

  const mFoco = foco !== null ? meses[foco] : null
  const cy = mFoco?.total ? y(mFoco.total.centavos) : null
  const tipLado = foco !== null && x(foco) > W * 0.6 ? 'esq' : 'dir'

  return (
    <div
      ref={wrap}
      className="fluxo-grafico"
      data-testid="fluxo-grafico"
      tabIndex={0}
      role="application"
      aria-label="Gráfico anual de renda recebida por mês. Use as setas para mover entre os meses e Enter para selecionar."
      style={{ height: H }}
      onPointerMove={(e) => aoFocar(indiceDe(e.clientX))}
      onPointerLeave={() => aoFocar(null)}
      onClick={(e) => {
        const i = indiceDe(e.clientX)
        aoSelecionar(selecionado === i ? null : i)
      }}
      onKeyDown={aoTeclar}
      onFocus={() => {
        if (foco === null) aoFocar(selecionado ?? (comDado.length ? comDado[comDado.length - 1]! : 0))
      }}
      onBlur={() => aoFocar(null)}
    >
      {/* Camada de fundo: lacunas, meses parciais e mês selecionado (só desenho, em coordenadas do próprio gráfico). */}
      <svg className="fluxo-grafico__fundo" width={W} height={H} aria-hidden="true">
        <defs>
          <pattern id={`${uid}-hx`} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="9" stroke="#27312c" strokeWidth="3" />
          </pattern>
          <pattern id={`${uid}-pt`} width="7" height="7" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1" fill="rgba(245,185,66,.35)" />
          </pattern>
        </defs>
        {/* De trás para a frente: o rótulo do intervalo (no primeiro mês dele) é pintado por cima das hachuras seguintes. */}
        {meses.map((m, i) => ({ m, i })).reverse().map(({ m, i }) => {
          const x0 = plotEsq + banda * i
          if (m.estado === 'sem-documentacao')
            return (
              <g key={i} data-testid={`fluxo-lacuna-${m.mes}`}>
                <rect x={x0 + 1} y={plotTop} width={banda - 2} height={plotAlt} fill={`url(#${uid}-hx)`} opacity={0.55} />
                {rotuloLacuna(i) !== null && (
                  <text x={x0 + (banda * mesesDoIntervalo(i)) / 2} y={plotTop + 16} textAnchor="middle" fill="var(--cor-texto-secundario)" stroke="#07100c" strokeWidth={5} paintOrder="stroke" fontSize={15}>
                    {rotuloLacuna(i)}
                  </text>
                )}
              </g>
            )
          if (m.estado === 'parcial')
            return (
              <g key={i} data-testid={`fluxo-parcial-${m.mes}`}>
                <rect x={x0 + 1} y={plotTop} width={banda - 2} height={plotAlt} fill={`url(#${uid}-pt)`} stroke="rgba(245,185,66,.5)" strokeDasharray="4 4" />
                <text x={x0 + banda / 2} y={plotTop + 16} textAnchor="middle" fill={COR_PARCIAL} fontSize={14} fontWeight={600}>
                  {banda < 76 ? '◐' : '◐ parcial'}
                </text>
              </g>
            )
          return null
        })}
        {selecionado !== null && <rect x={plotEsq + banda * selecionado} y={plotTop} width={banda} height={plotAlt} rx={4} fill="rgba(74,212,150,.07)" stroke="rgba(74,212,150,.5)" />}
      </svg>

      <ComposedChart key={chaveEntrada} width={W} height={H} data={dados} margin={margem} style={{ position: 'relative' }}>
        <defs>
          <linearGradient id={`${uid}-gu`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={COR_TOTAL} stopOpacity={0.42} />
            <stop offset="1" stopColor={COR_TOTAL} stopOpacity={0} />
          </linearGradient>
          <linearGradient id={`${uid}-gd`} x1="0" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor={COR_NEG} stopOpacity={0.45} />
            <stop offset="1" stopColor={COR_NEG} stopOpacity={0} />
          </linearGradient>
          <clipPath id={`${uid}-cu`}>
            <rect x={0} y={0} width={W} height={Math.max(y0, 0)} />
          </clipPath>
          <clipPath id={`${uid}-cd`}>
            <rect x={0} y={Math.max(y0, 0)} width={W} height={H} />
          </clipPath>
          <filter id={`${uid}-glow`}>
            <feGaussianBlur stdDeviation="3" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <CartesianGrid vertical={false} stroke="#1d2622" />
        <XAxis dataKey="rotulo" scale="point" padding={{ left: banda / 2, right: banda / 2 }} tickLine={false} axisLine={false} interval={0} height={xAltura} tick={tick} />
        <YAxis
          domain={[escala.mn, escala.mx]}
          ticks={escala.ticks}
          tickFormatter={fmtEixo}
          tickLine={false}
          axisLine={false}
          width={yLargura}
          tick={{ fill: 'var(--cor-texto-auxiliar)', fontSize: 14 }}
        />
        {/* Preenchimento: acima de R$ 0 verde, abaixo vermelho (recorte), sem desenhar contorno; a linha vem por cima. */}
        <Area dataKey="total" type="monotone" stroke="none" fill={`url(#${uid}-gu)`} baseValue={0} connectNulls={false} isAnimationActive={animar} animationDuration={900} dot={false} activeDot={false} clipPath={`url(#${uid}-cu)`} />
        <Area dataKey="total" type="monotone" stroke="none" fill={`url(#${uid}-gd)`} baseValue={0} connectNulls={false} isAnimationActive={animar} animationDuration={900} dot={false} activeDot={false} clipPath={`url(#${uid}-cd)`} />
        {selecionadosOrdenados.map((t) => (
          <Line
            key={t}
            dataKey={t}
            type="monotone"
            stroke={TIPOS_FLUXO_VISUAL[t].cor}
            strokeWidth={2}
            strokeDasharray={TIPOS_FLUXO_VISUAL[t].traco || undefined}
            strokeOpacity={0.9}
            connectNulls={false}
            isAnimationActive={animar}
            animationDuration={900}
            dot={pontoTipo(t)}
            activeDot={false}
          />
        ))}
        <Line dataKey="total" type="monotone" stroke={COR_TOTAL} strokeWidth={3} connectNulls={false} isAnimationActive={animar} animationDuration={900} dot={pontoTotal} activeDot={false} style={{ filter: `url(#${uid}-glow)` }} />
      </ComposedChart>

      {/* Camada de cima: crosshair e selos de eixo (sem eventos). */}
      <svg className="fluxo-grafico__cima" width={W} height={H} aria-hidden="true">
        {foco !== null && (
          <g data-testid="fluxo-crosshair">
            <line x1={x(foco)} x2={x(foco)} y1={plotTop} y2={plotTop + plotAlt} stroke="#aebab3" strokeDasharray="3 3" opacity={0.7} />
            {cy !== null && mFoco?.total && (
              <>
                <line x1={plotEsq} x2={W - margem.right} y1={cy} y2={cy} stroke="#aebab3" strokeDasharray="3 3" opacity={0.45} />
                <rect x={0} y={cy - 13} width={yLargura - 4} height={26} rx={5} fill="#eaf0ed" />
                <text x={(yLargura - 4) / 2} y={cy + 5} textAnchor="middle" fill="#06100b" fontSize={14} fontWeight={700}>
                  {fmtEixo(mFoco.total.centavos)}
                </text>
                <circle cx={x(foco)} cy={cy} r={8} fill="none" stroke="#eaf0ed" strokeWidth={1.5} opacity={0.9} />
              </>
            )}
            <rect x={x(foco) - 26} y={plotTop + plotAlt + 1} width={52} height={24} rx={5} fill="#eaf0ed" />
            <text x={x(foco)} y={plotTop + plotAlt + 18} textAnchor="middle" fill="#06100b" fontSize={14.5} fontWeight={700}>
              {MESES_CURTOS[foco]}
            </text>
          </g>
        )}
        {escala.mn < 0 && (
          <text x={W - margem.right} y={y0 - 5} textAnchor="end" fill="var(--cor-texto-auxiliar)" fontSize={14}>
            R$ 0
          </text>
        )}
      </svg>
      {escala.mn < 0 && <div className="fluxo-grafico__zero" style={{ top: y0, left: plotEsq, width: plotLarg }} aria-hidden="true" />}

      <AnimatePresence>
        {foco !== null && (
          <motion.div
            key="tip"
            className="fluxo-tip"
            role="status"
            data-testid="fluxo-tooltip"
            initial={reduzido ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduzido ? { opacity: 0 } : { opacity: 0, y: 4 }}
            transition={{ duration: reduzido ? 0 : 0.12 }}
            style={{ top: Math.max(8, Math.min(H - 190, (cy ?? plotTop + plotAlt / 2) - 70)), ...(tipLado === 'dir' ? { left: x(foco) + 18 } : { left: Math.max(4, x(foco) - 18 - 270) }) }}
          >
            {tooltip(foco)}
          </motion.div>
        )}
      </AnimatePresence>
      <span className="visualmente-oculto" aria-live="polite">
        {foco !== null ? rotuloAcessivel(foco) : ''}
      </span>
    </div>
  )
}

