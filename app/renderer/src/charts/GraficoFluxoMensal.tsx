import { useId, useRef, useState } from 'react'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { chaveMes } from '../analise/selecoes'
import { estadoMensal, motivosMensais } from '../financeiro/leituras-mensais'
import { formatarMesAno, formatarMoedaExibicao } from '../format'
import { formatarValorAbreviado, mascararAtivo } from './tema'
import { TooltipFlutuante, aoTeclar, movimentoReduzido, useLargura } from './graficos'
import { BarrasEmCena, useBarras3D } from './BarrasEmCena'
import { barraSob, type BarraAtiva } from './barras3d-cena'

/**
 * Barras agrupadas ENTRADAS × SAÍDAS por mês — gráfico compartilhado entre Home e Financeiro.
 * Pergunta que responde: "como o fluxo observado evoluiu nos últimos meses?".
 *
 * Fonte única: `financeiro.resumoMensal(periodo)` (já lido por quem usa o componente). Nada é somado aqui: o gráfico
 * só DESENHA o que o contrato entregou. Estado do mês (`estadoMensal`):
 *  - Disponível  → barras cheias;
 *  - Parcial     → barras hachuradas + "parcial" (nunca valor confirmado);
 *  - Indeterminado / Sem cobertura / leitura indisponível → SEM barras (traço tracejado) e texto "não é zero".
 * Entradas ≠ receitas e Saídas ≠ despesas. Com "Ocultar valores" nenhum número entra no DOM (texto, aria-label, tooltip).
 */

export type LeituraMensal = FinanceiroMensalIpc | 'erro' | undefined
export type EstadoMes = 'Disponível' | 'Parcial' | 'Indeterminado' | 'Sem cobertura' | 'Leitura indisponível' | 'Carregando…'

export function estadoDe(l: LeituraMensal): EstadoMes {
  if (l === undefined) return 'Carregando…'
  if (l === 'erro') return 'Leitura indisponível'
  return estadoMensal(l)
}
export const temValores = (e: EstadoMes) => e === 'Disponível' || e === 'Parcial'

export interface ValoresDoMes {
  e: EstadoMes
  entradas: string | null
  saidas: string | null
  /** PIX/TED sem finalidade identificada (já contidos em entradas/saídas): indicadores separados, nunca despesa de consumo nem receita identificada. */
  entradasSemFinalidade: { quantidade: number; valor: string } | null
  saidasSemFinalidade: { quantidade: number; valor: string } | null
}
export function valoresDoMes(l: LeituraMensal): ValoresDoMes {
  const e = estadoDe(l)
  if (!temValores(e) || !l || l === 'erro') return { e, entradas: null, saidas: null, entradasSemFinalidade: null, saidasSemFinalidade: null }
  return { e, entradas: l.fluxo.entradasValor, saidas: l.fluxo.saidasValor, entradasSemFinalidade: l.entradasSemFinalidade ?? null, saidasSemFinalidade: l.saidasSemFinalidade ?? null }
}

export const COR_ENTRADA = '#30E99A'
export const COR_SAIDA = '#DAE8E0'
/** Acabamento 3D: a face principal é a cor da barra; o brilho emissivo usa a cor da face superior (a iluminação faz o resto). Só 3D. */
const TOPO_ENTRADA = '#8AFFC6'
const TOPO_SAIDA = '#F3FFF8'
/** Elevação visual (px) do mês sob o cursor; cabe na margem superior do gráfico (m.t = 12) mesmo com a barra na escala máxima. */
const ELEVACAO_HOVER_PX = 6
const MESES_ABREV = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

function numeroNice(max: number): number {
  if (max <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(max)))
  for (const f of [1, 2, 5, 10]) if (f * exp >= max) return f * exp
  return 10 * exp
}

export function GraficoFluxoMensal({
  periodos,
  leituras,
  ativo,
  aoSelecionar,
  mascarar,
  idMes,
  periodosContexto,
  alturaBase = 196,
  modo3d = true
}: {
  /** Meses VISÍVEIS, em ordem cronológica. */
  periodos: PeriodoIpc[]
  leituras: Record<string, LeituraMensal>
  /** Chave (`chaveMes`) do mês em foco/selecionado. */
  ativo: string | null
  aoSelecionar: (p: PeriodoIpc) => void
  mascarar: (t: string) => string
  /** `data-testid` do botão de cada mês. */
  idMes: (chave: string) => string
  /** Todos os meses disponíveis (só para decidir se o rótulo precisa do ano). Padrão: `periodos`. */
  periodosContexto?: PeriodoIpc[]
  alturaBase?: number
  /** Barras 3D (ddd-charts) quando há WebGL2; senão (ou em falha) as barras 2D originais. Mesmos dados, eixos, faixas, teclado e tooltip. */
  modo3d?: boolean
}) {
  const { usar3d: pode3d, falhar } = useBarras3D(modo3d)
  const idPadrao = `gf-parcial-${useId().replace(/:/g, '')}`
  const contenedor = useRef<HTMLDivElement>(null)
  const largura = useLargura(contenedor)
  const [foco, setFoco] = useState<number | null>(null)
  /** Barra INDIVIDUAL sob o cursor (hit-test na silhueta de repouso): só ela sobe e brilha. `foco` segue sendo o MÊS (tooltip, teclado). */
  const [barra, setBarra] = useState<BarraAtiva | null>(null)
  const [focoTeclado, setFocoTeclado] = useState<number | null>(null)
  const oculto = mascararAtivo(mascarar)
  const contexto = periodosContexto ?? periodos

  const n = periodos.length
  const iAtivo = periodos.findIndex((p) => chaveMes(p) === ativo)
  const temTextoDeEstado = periodos.some((p) => estadoDe(leituras[chaveMes(p)]) !== 'Disponível')
  const altura = alturaBase + (temTextoDeEstado ? 16 : 0)
  const m = { l: 46, r: 8, t: 12, b: temTextoDeEstado ? 46 : 30 }
  const iw = Math.max(120, largura - m.l - m.r)
  const ih = altura - m.t - m.b
  const gw = n > 0 ? iw / n : iw

  const valores = periodos.map((p) => valoresDoMes(leituras[chaveMes(p)]))
  const maxReais = Math.max(0, ...valores.flatMap((v) => (v.entradas === null ? [] : [Number(v.entradas), Number(v.saidas)])))
  const ymax = numeroNice(maxReais)
  const y = (v: number) => m.t + ih - (v / ymax) * ih
  const usar3d = pode3d && n > 0 && iw > 0
  // 3D: barras mais robustas (≈+55%) e grupos mais próximos; 2D (fallback) mantém a largura original
  const bw = usar3d ? Math.min(31, gw * 0.4) : Math.min(20, gw / 4)
  /** O contorno tracejado do mês parcial (SVG) acompanha a barra 3D elevada; só `transform`, nunca altura ou posição de dados. */
  const acompanharElevacao = (px: number[][]) => {
    contenedor.current?.querySelectorAll<SVGElement>('[data-contorno]').forEach((g) => {
      const [f, i] = g.dataset['contorno']!.split('-').map(Number)
      const e = px[f!]?.[i!] ?? 0
      g.style.transform = e > 0.01 ? `translateY(${-e}px)` : ''
    })
  }

  /** Altura (px) na MESMA escala do eixo Y; mês sem leitura = barra ausente (nunca zero); parcial = vidro translúcido + contorno tracejado no SVG. */
  const barra3D = (id: string, v: ValoresDoMes, valor: string | null, cor: string, corTopo: string) => ({
    id,
    altura: valor === null ? 0 : y(0) - y(Number(valor)),
    cor,
    corTopo,
    opacidade: valor === null ? 0 : v.e === 'Parcial' ? 0.45 : 1
  })
  const faixas3d = [
    { cx0: m.l + gw / 2 - bw / 2 - 2, passo: gw, largura: bw, barras: periodos.map((p, i) => barra3D(`e-${chaveMes(p)}`, valores[i]!, valores[i]!.entradas, COR_ENTRADA, TOPO_ENTRADA)) },
    { cx0: m.l + gw / 2 + bw / 2 + 2, passo: gw, largura: bw, barras: periodos.map((p, i) => barra3D(`s-${chaveMes(p)}`, valores[i]!, valores[i]!.saidas, COR_SAIDA, TOPO_SAIDA)) }
  ]
  /** Identifica a barra sob o ponteiro na geometria de REPOUSO (estável: a barra subir não a tira do cursor); só roda em movimento do mouse. */
  const aoMoverNaFaixa = (e: { clientX: number; clientY: number }) => {
    const r = contenedor.current?.getBoundingClientRect()
    if (!r) return
    const nova = barraSob(e.clientX - r.left, e.clientY - r.top, faixas3d, y(0))
    setBarra((a) => (a?.faixa === nova?.faixa && a?.indice === nova?.indice ? a : nova))
  }
  const rotuloMes = (p: PeriodoIpc) => (contexto.some((q) => q.ano !== p.ano) ? `${MESES_ABREV[p.mes - 1]}/${String(p.ano).slice(2)}` : MESES_ABREV[p.mes - 1]!)
  const nomeMes = (p: PeriodoIpc) => formatarMesAno(p)
  const textoValor = (v: string | null) => (v === null ? '—' : mascarar(formatarMoedaExibicao(v)))
  const rotuloAcessivel = (i: number) => {
    const p = periodos[i]!
    const v = valores[i]!
    if (!temValores(v.e)) return `${nomeMes(p)} · ${v.e}${v.e === 'Indeterminado' || v.e === 'Sem cobertura' ? ' — não é zero' : ''}`
    const vals = oculto ? 'valores ocultos' : `Entradas ${textoValor(v.entradas)} · Saídas ${textoValor(v.saidas)}`
    return `${nomeMes(p)} · ${vals} · ${v.e}${v.e === 'Parcial' ? ' — não é valor confirmado' : ''}`
  }

  const hov = foco
  const tipAncora =
    hov !== null
      ? (() => {
          const v = valores[hov]!
          const cx = m.l + gw * hov + gw / 2
          const topo = v.entradas === null ? y(0) - 22 : y(Math.max(Number(v.entradas), Number(v.saidas)))
          return { x: cx, y: topo }
        })()
      : null
  const evitar =
    hov !== null && valores[hov]!.entradas !== null
      ? (() => {
          const v = valores[hov]!
          const cx = m.l + gw * hov + gw / 2
          const out: Array<{ x: number; y: number }> = []
          for (const [off, val] of [[-bw / 2 - 2, Number(v.entradas)], [bw / 2 + 2, Number(v.saidas)]] as const) {
            for (let q = 0; q <= 1; q += 0.25) out.push({ x: cx + off, y: y(val) + q * (y(0) - y(val)) })
          }
          return out
        })()
      : []

  return (
    <div className={`gf__ch${usar3d ? ' gf__ch--3d' : ''}`} ref={contenedor} style={{ height: altura }} data-modo={usar3d ? '3d' : '2d'}>
      {usar3d && (
        <BarrasEmCena
          largura={largura}
          altura={altura}
          base={y(0)}
          alturaMax={ih}
          ativa={barra}
          destaqueMes={focoTeclado}
          reduzido={movimentoReduzido()}
          aoFalhar={falhar}
          elevacao={ELEVACAO_HOVER_PX}
          aoElevar={acompanharElevacao}
          faixas={faixas3d}
        />
      )}
      <svg width={largura} height={altura} viewBox={`0 0 ${largura} ${altura}`} role="group" aria-label="Entradas e saídas observadas por mês">
        <defs>
          <pattern id={idPadrao} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="#0d1511" />
            <line x1="0" y1="0" x2="0" y2="5" stroke="#868f8a" strokeWidth="2" />
          </pattern>
        </defs>
        {[0, ymax / 2, ymax].map((t) => (
          <g key={t}>
            <line x1={m.l} x2={largura - m.r} y1={y(t)} y2={y(t)} className="gf__grade" />
            {!oculto && maxReais > 0 && (
              <text x={m.l - 8} y={y(t) + 4} className="gf__eixo" textAnchor="end" aria-hidden="true">
                {t === 0 ? '0' : formatarValorAbreviado(Math.round(t * 100)).replace('R$ ', '')}
              </text>
            )}
          </g>
        ))}
        {periodos.map((p, i) => {
          const v = valores[i]!
          const cx = m.l + gw * i + gw / 2
          const sel = i === iAtivo
          const parcial = v.e === 'Parcial'
          return (
            <g key={chaveMes(p)}>
              <rect
                className={`gf__faixa${sel ? ' gf__faixa--sel' : ''}`}
                x={cx - gw / 2 + 3}
                y={usar3d ? 0 : m.t}
                width={Math.max(0, gw - 6)}
                height={usar3d ? altura - 10 : ih + m.b - 10}
                role="button"
                tabIndex={0}
                aria-pressed={sel}
                aria-label={rotuloAcessivel(i)}
                data-testid={idMes(chaveMes(p))}
                data-estado={v.e}
                onClick={() => aoSelecionar(p)}
                onKeyDown={aoTeclar(() => aoSelecionar(p))}
                onMouseEnter={() => setFoco(i)}
                onMouseMove={usar3d ? aoMoverNaFaixa : undefined}
                onMouseLeave={() => { setFoco((f) => (f === i ? null : f)); setBarra(null) }}
                onFocus={(e) => { setFoco(i); if (e.currentTarget.matches(':focus-visible')) setFocoTeclado(i) }}
                onBlur={() => { setFoco((f) => (f === i ? null : f)); setFocoTeclado((f) => (f === i ? null : f)) }}
              />
              {v.entradas !== null && usar3d ? (
                parcial ? (
                  <>
                    <rect className="gf__barra" data-contorno={`0-${i}`} x={cx - bw - 2} y={y(Number(v.entradas))} width={bw} height={y(0) - y(Number(v.entradas))} fill="none" stroke={COR_ENTRADA} strokeDasharray="3 2" />
                    <rect className="gf__barra" data-contorno={`1-${i}`} x={cx + 2} y={y(Number(v.saidas))} width={bw} height={y(0) - y(Number(v.saidas))} fill="none" stroke={COR_SAIDA} strokeDasharray="3 2" />
                  </>
                ) : null
              ) : v.entradas !== null ? (
                <>
                  <rect className="gf__barra" x={cx - bw - 2} y={y(Number(v.entradas))} width={bw} height={y(0) - y(Number(v.entradas))} fill={parcial ? `url(#${idPadrao})` : COR_ENTRADA} stroke={parcial ? COR_ENTRADA : 'none'} strokeDasharray={parcial ? '3 2' : undefined} />
                  <rect className="gf__barra" x={cx + 2} y={y(Number(v.saidas))} width={bw} height={y(0) - y(Number(v.saidas))} fill={parcial ? `url(#${idPadrao})` : COR_SAIDA} stroke={parcial ? COR_SAIDA : 'none'} strokeDasharray={parcial ? '3 2' : undefined} />
                </>
              ) : (
                <line x1={cx - 12} x2={cx + 12} y1={y(0) - 1} y2={y(0) - 1} className="gf__vazio-linha" />
              )}
              <text x={cx} y={altura - (temTextoDeEstado ? 24 : 9)} textAnchor="middle" className={`gf__eixo${sel ? ' gf__eixo--on' : ''}`} aria-hidden="true">
                {rotuloMes(p)}
              </text>
              {v.e !== 'Disponível' && (
                <text x={cx} y={altura - 9} textAnchor="middle" className="gf__estado" aria-hidden="true">
                  {v.e === 'Parcial' ? 'parcial' : v.e === 'Indeterminado' ? 'indeterminado' : v.e === 'Sem cobertura' ? 'sem leitura' : v.e === 'Carregando…' ? '…' : 'indisponível'}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {hov !== null && tipAncora && (
        <TooltipFlutuante ancora={tipAncora} evitar={evitar} largura={largura} altura={altura}>
          <b>{nomeMes(periodos[hov]!)}</b>
          {temValores(valores[hov]!.e) ? (
            <>
              <span className="gf-tip__l"><i className="gf__sq gf__sq--e" />Entradas <span className="gf__num">{textoValor(valores[hov]!.entradas)}</span></span>
              <span className="gf-tip__l"><i className="gf__sq gf__sq--s" />Saídas <span className="gf__num">{textoValor(valores[hov]!.saidas)}</span></span>
            </>
          ) : null}
          {(() => {
            const e = valores[hov]!.e
            const l = leituras[chaveMes(periodos[hov]!)]
            if (e === 'Parcial' && l && l !== 'erro') {
              const mot = motivosMensais(l)
              return <span className="gf__mut gf-tip__estado">Parcial — não é valor confirmado{mot.length > 0 ? `: ${mot.join('; ')}` : ''}.</span>
            }
            if (e === 'Indeterminado') return <span className="gf__mut gf-tip__estado">Indeterminado — não é zero.</span>
            if (e === 'Sem cobertura') return <span className="gf__mut gf-tip__estado">Sem leitura neste mês — não é zero.</span>
            if (e === 'Leitura indisponível') return <span className="gf__mut gf-tip__estado">Leitura indisponível agora.</span>
            return null
          })()}
        </TooltipFlutuante>
      )}
    </div>
  )
}

/** Legenda padrão Entradas / Saídas (quadrados). */
export function LegendaEntradasSaidas({ classe = 'gf__leg' }: { classe?: string }) {
  return (
    <span className={classe}>
      <i className="gf__sq gf__sq--e" />Entradas
      <i className="gf__sq gf__sq--s" />Saídas
    </span>
  )
}
