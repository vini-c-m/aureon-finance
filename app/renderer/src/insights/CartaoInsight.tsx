import type { PointerEvent } from 'react'
import CountUp from '../animacoes/CountUp'
import '../animacoes/fundo-contagem.css'
import { formatarPorTipo } from './calculos'
import type { InsightVisual } from './tipos'
import './insights.css'

/** Mantém "R$ 1.234,56" na mesma linha; o texto do DOM continua exatamente o mesmo. */
const comValoresInteiros = (texto: string) => texto.split(/(R$s[d.]+,d{2})/).map((parte, i) => (i % 2 ? <span key={i} className="valor-inteiro">{parte}</span> : parte))

/**
 * Cartão de insight (tile elevado do Design System V3, seção 10). Só apresenta: o número já chega formatado e o texto final EXATO é sempre o do DOM;
 * a animação (do valor anterior ao novo, nunca a partir de zero) é só um desenho por cima. Sem destino vira um cartão informativo (não clicável).
 * Com "Ocultar valores" o número vem mascarado e nada anima.
 */
/** `copia`: repetição visual (laço do Marquee) — sem identificadores de teste, fora do Tab e sem contagem; o original é o único alcançável. */
export function CartaoInsight({ insight, de, visivel = true, copia = false, aoAbrir }: { insight: InsightVisual; de?: number; visivel?: boolean; copia?: boolean; aoAbrir?: () => void }) {
  const n = insight.numero
  const animar = !copia && !!n && n.valor !== undefined && !n.mascarado && n.tipo !== 'texto' && de !== undefined && de !== n.valor
  const corpo = (
    <>
      <span className="ic__rot">
        <span className="ic__ico" aria-hidden="true">{insight.icone}</span>
        {insight.rotulo}
      </span>
      {n && (
        <span className="ic__num" {...(copia ? {} : { 'data-testid': `insight-numero-${insight.id}` })}>
          {animar ? <CountUp para={n.valor!} de={de} texto={n.texto} formatador={(v) => formatarPorTipo(v, n.tipo)} /> : n.texto}
        </span>
      )}
      <span className="ic__fr">{comValoresInteiros(insight.frase)}</span>
      {insight.ressalva && <span className="ic__res">{insight.ressalva}</span>}
      {insight.destino && aoAbrir && <span className="ic__cta">{insight.cta ?? 'Ver'} →</span>}
    </>
  )
  const classe = `ic${insight.tom === 'atencao' ? ' ic--atencao' : ''}${insight.destino && aoAbrir ? '' : ' ic--estatico'}`
  const aoMover = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`)
    e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`)
  }
  if (insight.destino && aoAbrir) {
    return (
      <button type="button" className={classe} {...(copia ? {} : { 'data-testid': `insight-${insight.id}` })} tabIndex={visivel ? 0 : -1} onClick={aoAbrir} onPointerMove={aoMover}>
        {corpo}
      </button>
    )
  }
  return (
    <div className={classe} {...(copia ? {} : { 'data-testid': `insight-${insight.id}` })} onPointerMove={aoMover}>
      {corpo}
    </div>
  )
}
