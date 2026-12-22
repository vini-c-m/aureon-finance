import { Component, lazy, Suspense, useEffect, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { formatarMoedaExibicao } from '../format'
import { webglDisponivel } from './webgl3d'

// O anel 3D (three.js + R3F) é um chunk à parte: só é baixado/avaliado quando um donut 3D realmente aparece.
const Donut3D = lazy(() => import('./Donut3D'))

/** Falha de renderização do 3D (shader, contexto perdido, chunk): cai para o anel 2D original, sem perder nenhuma funcionalidade. */
class Limite3D extends Component<{ aoFalhar: () => void; children: ReactNode }, { falhou: boolean }> {
  state = { falhou: false }
  static getDerivedStateFromError() { return { falhou: true } }
  componentDidCatch(erro: Error) {
    console.warn("[aureon] gráfico 3D indisponível, usando o 2D:", erro?.message) // diagnóstico não sensível; o 2D mantém tudo
    this.props.aoFalhar()
  }
  render() { return this.state.falhou ? null : this.props.children }
}

/**
 * Donut interativo de composição (parte → todo) + legenda — compartilhado entre Home, Financeiro e Despesas.
 * Pergunta que responde: "como o todo se divide entre as classes?".
 *
 * O componente só DESENHA o que recebe: o percentual de cada item vem pronto de quem o usa (backend na Home; razão sobre
 * o total exibido em Financeiro/Despesas) e NUNCA é recalculado aqui. A geometria usa apenas itens com `arco: true`
 * (valor positivo que pode participar do todo); os demais ficam só na legenda, com `etiqueta` explicando por quê —
 * nunca se mente graficamente. Com "Ocultar valores" nenhum valor monetário entra no DOM (centro, legenda, aria-label, title).
 */

/** Paleta compartilhada por fatias, legendas e demais representações da composição. */
export const PALETA_COMPOSICAO = [
  '#39A9FF', '#28E5A0', '#FFD166', '#AE83FF', '#38E5DD', '#F47DB3',
  '#B5E85C', '#818CF8', '#FF9F43', '#FF647C', '#6CD2FF', '#DC97FF'
]
export const COR_NEUTRA_COMPOSICAO = '#8c93a8'

export interface ItemDonut {
  chave: string
  rotulo: string
  /** Texto decimal (ex.: "185.50") ou `null` quando não há valor a mostrar. */
  valor: string | null
  /** Percentual já pronto (nunca recalculado) ou `null`. */
  percentual: number | null
  cor: string
  /** Participa do arco proporcional? */
  arco: boolean
  /** Explicação curta quando o item não entra no arco (ex.: "fora do gráfico"). */
  etiqueta?: string
  /** Texto lido por leitores de tela no lugar de `etiqueta`, quando mais explícito. */
  etiquetaAria?: string
  /** Texto curto ao lado do valor (ex.: "3 mov."). */
  detalhe?: string
}

const CONSULTA_MOVIMENTO = '(prefers-reduced-motion: reduce)'
const movimentoReduzido = () => typeof window !== 'undefined' && (window.matchMedia?.(CONSULTA_MOVIMENTO)?.matches ?? false)

const pct = (v: number) => `${v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`

export function DonutComposicao({
  itens,
  centroPadrao,
  mascarar,
  testIds,
  fixa: fixaControlada,
  aoAlternar,
  tamanho = 272,
  rotuloGrafico,
  modo3d = false
}: {
  itens: ItemDonut[]
  /** Centro quando nada está em foco. */
  centroPadrao: { rotulo: string; valor: string | null; detalhe: string }
  mascarar: (t: string) => string
  testIds: { legenda: string; centro: string; item: (item: ItemDonut) => string }
  /** Seleção fixada controlada por quem usa (ex.: filtro). Sem isso, o componente guarda a própria. */
  fixa?: string | null
  aoAlternar?: (chave: string) => void
  tamanho?: number
  rotuloGrafico?: string
  /** Anel 3D (ddd-charts) quando há WebGL2; senão (ou em falha) o anel 2D. Mesmos dados, legenda, centro e interações. */
  modo3d?: boolean
}) {
  const [hover, setHover] = useState<string | null>(null)
  const [sobreLegenda, setSobreLegenda] = useState(false)
  const [fixaInterna, setFixaInterna] = useState<string | null>(null)
  const [falha3d, setFalha3d] = useState(false)
  const [reduzido, setReduzido] = useState(movimentoReduzido)
  useEffect(() => {
    if (!modo3d) return undefined
    const media = window.matchMedia?.(CONSULTA_MOVIMENTO)
    const atualizar = () => setReduzido(media?.matches ?? false)
    atualizar()
    media?.addEventListener?.('change', atualizar)
    return () => media?.removeEventListener?.('change', atualizar)
  }, [modo3d])
  const controlado = fixaControlada !== undefined
  const fixa = controlado ? fixaControlada : fixaInterna
  const oculto = mascarar('__sonda__') !== '__sonda__'

  const arcosBase = itens.filter((i) => i.arco && i.valor !== null)
  const soma = arcosBase.reduce((s, i) => s + Number(i.valor), 0)
  const R = Math.round(tamanho * 0.38)
  const SW = Math.round(tamanho * 0.12)
  const M = tamanho / 2
  const C = 2 * Math.PI * R
  let acumulado = 0
  const arcos = arcosBase.map((i) => {
    const f = soma > 0 ? Number(i.valor) / soma : 0
    const len = Math.max(0, f * C - (arcosBase.length > 1 ? 3 : 0))
    const arco = { item: i, len, off: acumulado }
    acumulado += f * C
    return arco
  })

  const foco = hover ?? fixa
  const itemFoco = itens.find((i) => i.chave === foco) ?? null
  const textoValor = (v: string) => mascarar(formatarMoedaExibicao(v))
  const alternar = (chave: string) => (controlado ? aoAlternar?.(chave) : setFixaInterna((f) => (f === chave ? null : chave)))

  const anel2D = (
    <svg width={tamanho} height={tamanho} viewBox={`0 0 ${tamanho} ${tamanho}`} aria-hidden="true" data-rotulo={rotuloGrafico}>
      {arcos.length === 0 && <circle cx={M} cy={M} r={R} fill="none" stroke="#26302b" strokeWidth={SW} strokeDasharray="3 4" />}
      {arcos.map(({ item, len, off }) => {
        const ativo = item.chave === foco
        return (
          <circle
            key={item.chave}
            className={`donut__fatia${foco !== null && !ativo ? ' donut__fatia--dim' : ''}`}
            cx={M}
            cy={M}
            r={R}
            fill="none"
            stroke={item.cor}
            strokeWidth={ativo ? SW + 5 : SW}
            strokeDasharray={`${len} ${C - len}`}
            strokeDashoffset={-off}
            transform={`rotate(-90 ${M} ${M})`}
            onMouseEnter={() => setHover(item.chave)}
            onMouseLeave={() => setHover(null)}
            onClick={() => alternar(item.chave)}
          />
        )
      })}
    </svg>
  )
  const usar3d = modo3d && !falha3d && arcosBase.length > 0 && webglDisponivel()
  const anel = usar3d ? (
    <Limite3D aoFalhar={() => setFalha3d(true)}>
      <Suspense fallback={anel2D}>
        <Donut3D
          arcos={arcos.map(({ item }) => ({ chave: item.chave, cor: item.cor, valor: Number(item.valor) }))}
          foco={foco}
          emInteracao={hover !== null || sobreLegenda}
          reduzido={reduzido}
          aoPassar={setHover}
          aoClicar={alternar}
          aoFalhar={() => setFalha3d(true)}
        />
      </Suspense>
    </Limite3D>
  ) : anel2D

  return (
    <div className="donut">
      <div className="donut__grafico" style={{ "--donut-tamanho": `${tamanho}px` } as CSSProperties} data-modo={usar3d ? '3d' : '2d'}>
        {anel}
        <div className="donut__centro" data-testid={testIds.centro}>
          {itemFoco ? (
            <>
              <span className="gf__rot">{itemFoco.rotulo}</span>
              <b>{itemFoco.percentual === null ? '—' : pct(itemFoco.percentual)}</b>
              <span className="gf__mut">{itemFoco.valor === null ? (itemFoco.etiqueta ?? '') : textoValor(itemFoco.valor)}</span>
            </>
          ) : (
            <>
              <span className="gf__rot">{centroPadrao.rotulo}</span>
              <b className="donut__total">{centroPadrao.valor === null ? '—' : textoValor(centroPadrao.valor)}</b>
              <span className="gf__mut">{centroPadrao.detalhe}</span>
            </>
          )}
        </div>
      </div>

      <ul className="donut__leg" data-testid={testIds.legenda} onPointerEnter={() => setSobreLegenda(true)} onPointerLeave={() => setSobreLegenda(false)}>
        {itens.map((i) => {
          const em = i.chave === foco
          const dentro = i.arco && i.valor !== null
          return (
            <li key={i.chave} className={foco !== null && !em ? 'donut__li--dim' : undefined}>
              <button
                type="button"
                className={`donut__item${em ? ' donut__item--on' : ''}`}
                aria-pressed={fixa === i.chave}
                aria-label={`${i.rotulo}${i.percentual === null ? '' : `, ${pct(i.percentual)}`}${i.valor === null || oculto ? '' : `, ${formatarMoedaExibicao(i.valor)}`}${i.detalhe ? `, ${i.detalhe}` : ''}${i.etiquetaAria ?? i.etiqueta ? `, ${i.etiquetaAria ?? i.etiqueta}` : ''}`}
                data-testid={testIds.item(i)}
                onMouseEnter={() => setHover(i.chave)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(i.chave)}
                onBlur={() => setHover(null)}
                onClick={() => alternar(i.chave)}
              >
                <i className="donut__ponto" style={{ background: dentro ? i.cor : 'transparent', borderColor: i.cor }} aria-hidden="true" />
                <span className="donut__nome" title={i.rotulo}>{i.rotulo}</span>
                <span className="donut__pct">{i.percentual === null ? '' : pct(i.percentual)}</span>
                <span className="donut__val" aria-hidden="true">
                  {i.valor !== null && <span className="donut__valor">{textoValor(i.valor)}</span>}
                  {i.detalhe && <span className="donut__det"> · {i.detalhe}</span>}
                  {i.etiqueta && <em className="donut__fora">{i.etiqueta}</em>}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
