import { useLayoutEffect, useRef, useState } from 'react'
import { BarrasEmCena, useBarras3D } from '../charts/BarrasEmCena'
import { barraSob, type BarraAtiva } from '../charts/barras3d-cena'
import { movimentoReduzido } from '../charts/graficos'

/**
 * Barras mensais da Performance (Resultado realizado e Recebido): uma barra por competência, rótulo compacto do valor acima e competência abaixo.
 * Só DESENHA o que recebe — o valor e a altura (|valor| / maior |valor| × 40 px, mín. 3 px) são os de sempre; barra "negativa" = só estilo (a altura é
 * a magnitude; o sinal está no rótulo e no title). Com WebGL2 as barras viram barras 3D (ddd-charts) desenhadas EXATAMENTE nos retângulos que o
 * layout HTML já reserva (medidos no DOM): rótulos, competências e title continuam sendo o HTML; sem WebGL (ou em falha) valem as barras 2D originais.
 */
export interface ItemBarraMes { competencia: string; valor: string }

const ALTURA_MAX = 40
/** Elevação visual (px) da barra sob o cursor; o contêiner tem 70 px e a barra mais alta 40 px + rótulo, então há folga. */
const ELEVACAO_HOVER_PX = 4
const cssVar = (el: Element, nome: string, padrao: string) => getComputedStyle(el).getPropertyValue(nome).trim() || padrao

interface Medida { largura: number; altura: number; base: number; cx0: number; passo: number; bw: number; alturas: number[] }

export function BarrasMes({ itens, selecionada, negativo, rotuloValor, tituloValor, rotuloCompetencia }: {
  itens: ItemBarraMes[]
  selecionada: string | null
  negativo: boolean
  rotuloValor: (valor: string) => string
  tituloValor: (valor: string) => string
  rotuloCompetencia: (competencia: string) => string
}) {
  const raiz = useRef<HTMLDivElement>(null)
  const [medida, setMedida] = useState<Medida | null>(null)
  const [barra, setBarra] = useState<BarraAtiva | null>(null)
  const { usar3d: pode3d, falhar } = useBarras3D(true)
  const usar3d = pode3d && itens.length > 0
  const max = Math.max(...itens.map((i) => Math.abs(Number(i.valor))), 0) || 1
  const altura = (v: string) => Math.max(3, Math.round((Math.abs(Number(v)) / max) * ALTURA_MAX))

  // Mede os retângulos que o layout reserva para cada barra; refaz quando o contêiner muda de tamanho.
  useLayoutEffect(() => {
    const el = raiz.current
    if (!usar3d || !el) return undefined
    const medir = () => {
      const bs = [...el.querySelectorAll<HTMLElement>('.b')]
      if (bs.length === 0) return
      const c = el.getBoundingClientRect()
      const rs = bs.map((b) => b.getBoundingClientRect())
      const cx = rs.map((r) => r.left - c.left - el.clientLeft + r.width / 2)
      setMedida({
        largura: el.clientWidth,
        altura: el.clientHeight,
        base: rs[0]!.bottom - c.top - el.clientTop,
        cx0: cx[0]!,
        passo: cx.length > 1 ? cx[1]! - cx[0]! : el.clientWidth,
        bw: rs[0]!.width,
        alturas: rs.map((r) => r.height)
      })
    }
    medir()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(medir)
    ro.observe(el)
    return () => ro.disconnect()
  }, [usar3d, itens, selecionada])

  const cores = () => {
    const el = raiz.current
    return el ? { base: cssVar(el, '--p-barra', '#26312b'), marca: cssVar(el, '--p-marca', '#009966') } : { base: '#26312b', marca: '#009966' }
  }

  /** O rótulo do valor acompanha a barra elevada (só `transform`), para a barra não o cobrir. */
  const acompanharElevacao = (px: number[][]) => {
    raiz.current?.querySelectorAll<HTMLElement>('.vv').forEach((r, i) => {
      const e = px[0]?.[i] ?? 0
      r.style.transform = e > 0.01 ? `translateY(${-e}px)` : ''
    })
  }

  const desenhar3d = usar3d && medida !== null && medida.largura > 0
  const faixas3d = medida
    ? [{
        cx0: medida.cx0,
        passo: medida.passo,
        largura: medida.bw,
        barras: itens.map((i, k) => ({
          id: i.competencia,
          altura: medida.alturas[k] ?? altura(i.valor),
          cor: i.competencia === selecionada ? cores().marca : cores().base,
          opacidade: negativo && i.valor.startsWith('-') ? 0.4 : 1
        }))
      }]
    : []
  /** Identifica a barra sob o ponteiro na geometria de REPOUSO (estável; sem tremor); só roda em movimento do mouse. */
  const aoMover = (e: { clientX: number; clientY: number }) => {
    const el = raiz.current
    if (!el || !medida) return
    const c = el.getBoundingClientRect()
    const nova = barraSob(e.clientX - c.left - el.clientLeft, e.clientY - c.top - el.clientTop, faixas3d, medida.base)
    setBarra((a) => (a?.faixa === nova?.faixa && a?.indice === nova?.indice ? a : nova))
  }
  return (
    <>
      <div className={`performance__meses${desenhar3d ? ' performance__meses--3d' : ''}`} ref={raiz} data-modo={usar3d ? '3d' : '2d'} onMouseMove={desenhar3d ? aoMover : undefined} onMouseLeave={desenhar3d ? () => setBarra(null) : undefined}>
        {desenhar3d && medida && (
          <BarrasEmCena
            largura={medida.largura}
            altura={medida.altura}
            base={medida.base}
            alturaMax={ALTURA_MAX}
            ativa={barra}
            reduzido={movimentoReduzido()}
            aoFalhar={falhar}
            elevacao={ELEVACAO_HOVER_PX}
            aoElevar={acompanharElevacao}
            faixas={faixas3d}
          />
        )}
        {itens.map((i) => (
          <div key={i.competencia}>
            <span className="vv" title={tituloValor(i.valor)}>
              {rotuloValor(i.valor)}
            </span>
            <div className={`b${negativo && i.valor.startsWith('-') ? ' neg' : ''}${i.competencia === selecionada ? ' sel' : ''}`} style={{ height: `${altura(i.valor)}px` }} />
          </div>
        ))}
      </div>
      <div className="performance__meses-r">
        {itens.map((i) => (
          <span key={i.competencia} className={i.competencia === selecionada ? 'sel' : ''}>
            {rotuloCompetencia(i.competencia)}
          </span>
        ))}
      </div>
    </>
  )
}
