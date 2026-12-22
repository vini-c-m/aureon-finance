import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Treemap } from 'recharts'
import { PALETA_COMPOSICAO } from '../charts/DonutComposicao'
import { formatarMoedaExibicao } from '../format'
import type { Mascarar } from '../insights/tipos'
import { useMovimento } from '../insights/movimento'
import type { NoMapa } from './mapa'
import './painel.css'

/*
 * Mapa de concentração — usa o `Treemap` do Recharts (já instalado, MIT): dados hierárquicos, `dataKey`, conteúdo e tooltip próprios (estrutura do exemplo SimpleTreemap
 * da documentação). A área é proporcional ao valor em centavos (sempre positivo; o chamador exclui o que não é participação positiva). Pai e filho aceitam clique (abrem o
 * dado correspondente) e tooltip; "Ocultar valores" mascara os valores mantendo a forma. Sem movimento (reduzido) a animação de entrada é desligada.
 */
const COR_SEM_CLASSE = 'var(--cor-nao-identificado, #7c86f0)'
const ROTULO_SEM_CLASSE = 'Sem classificação identificada'
const TAM = 14 // px: mínimo de legibilidade do app
const LINHA = 18

export interface AberturaMapa {
  pai: NoMapa
  filho?: NoMapa
}

const centavosParaTexto = (c: number) => formatarMoedaExibicao((c / 100).toFixed(2))
const pct = (p: number) => `${p.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
const cortar = (t: string, largura: number) => {
  const max = Math.floor((largura - 14) / (TAM * 0.55))
  return max < 4 ? '' : t.length > max ? `${t.slice(0, max - 1)}…` : t
}
/** Nome em até `linhas` linhas, partindo só entre palavras; reticências apenas no que ainda sobrar (o tooltip traz o nome completo). */
const quebrar = (t: string, largura: number, linhas: number): string[] => {
  const max = Math.floor((largura - 14) / (TAM * 0.55))
  if (linhas < 2 || t.length <= max) return [cortar(t, largura)]
  const palavras = t.split(' ')
  let primeira = ''
  while (palavras.length > 0 && `${primeira} ${palavras[0]}`.trim().length <= max) primeira = `${primeira} ${palavras.shift()}`.trim()
  return primeira ? [primeira, cortar(palavras.join(' '), largura)] : [cortar(t, largura)]
}

interface PropsNo {
  x?: number
  y?: number
  width?: number
  height?: number
  depth?: number
  name?: string
  index?: number
  root?: { x: number; y: number; name: string }
  percentual?: number
  centavos?: number
  temFilhos?: boolean
  corDoPai: Record<string, string>
  mascarar: Mascarar
}

/** Retângulo de cada nó (conteúdo do Treemap): pai só contorno quando tem filhos; folha preenchida com nome e percentual. */
function NoDoMapa(p: PropsNo) {
  const { x = 0, y = 0, width = 0, height = 0, depth = 0, name = '', index = 0, root, percentual = 0, centavos = 0, temFilhos, corDoPai, mascarar } = p
  if (depth === 0) return null
  const paiNome = depth === 1 ? name : root?.name ?? name
  const cor = corDoPai[paiNome] ?? PALETA_COMPOSICAO[0]!
  const ehPaiComFilhos = depth === 1 && temFilhos
  const topo = depth === 2 && index === 0 && root && y === root.y ? 20 : 0
  const linhasNome = quebrar(name, width, height > 84 + topo ? 2 : 1)
  const extra = (linhasNome.length - 1) * LINHA
  const rotuloFolha = (
    <>
      {width > 60 && height > 26 && linhasNome.map((linha, i) => (
        <text key={i} x={x + 8} y={y + 19 + topo + i * LINHA} fontSize={TAM} fill="var(--cor-texto)">
          {linha}
        </text>
      ))}
      {width > 70 && height > 46 + topo + extra && (
        <text x={x + 8} y={y + 38 + topo + extra} fontSize={TAM} fill="var(--cor-texto-corpo)">
          {pct(percentual)}
        </text>
      )}
      {width > 104 && height > 65 + topo + extra && (
        <text x={x + 8} y={y + 57 + topo + extra} fontSize={TAM} fill="var(--cor-texto-corpo)">
          {mascarar(centavosParaTexto(centavos))}
        </text>
      )}
    </>
  )
  return (
    <g style={{ cursor: 'pointer' }}>
      <rect x={x + 1} y={y + 1} width={Math.max(0, width - 2)} height={Math.max(0, height - 2)} rx={depth === 1 ? 6 : 4} fill={cor} fillOpacity={ehPaiComFilhos ? 0.1 : depth === 2 ? 0.38 : 0.34} stroke={cor} strokeOpacity={depth === 1 ? 0.75 : 0.55} strokeWidth={1} />
      {!ehPaiComFilhos && rotuloFolha}
      {depth === 2 && index === 0 && root && root.x === x && root.y === y && (
        <text x={x + 8} y={y + 17} fontSize={TAM} fontWeight={600} fill="var(--cor-texto)">
          {cortar(root.name, width)}
        </text>
      )}
    </g>
  )
}

export function MapaConcentracao({
  nos,
  rotuloPai,
  rotuloFilho,
  rotuloTotal,
  mascarar,
  aoAbrir,
  podeFilhos,
  nota,
  testId
}: {
  nos: NoMapa[]
  rotuloPai: string
  rotuloFilho: string
  /** O que o percentual do tooltip mede (ex.: "do total categorizado"). */
  rotuloTotal: string
  mascarar: Mascarar
  aoAbrir: (a: AberturaMapa) => void
  podeFilhos: boolean
  nota?: ReactNode
  testId: string
}) {
  const { reduzido } = useMovimento()
  const [nivel, setNivel] = useState<'pai' | 'filho'>('pai')
  const efetivo = podeFilhos ? nivel : 'pai'
  const areaRef = useRef<HTMLDivElement>(null)
  const [tam, setTam] = useState({ w: 480, h: 320 })
  const [dica, setDica] = useState<{ x: number; y: number; nome: string; pai: string | null; centavos: number; percentual: number } | null>(null)

  useEffect(() => {
    const el = areaRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const medir = () => {
      const w = Math.floor(el.clientWidth)
      const h = Math.floor(el.clientHeight)
      if (w > 40 && h > 40) setTam((t) => (t.w === w && t.h === h ? t : { w, h }))
    }
    medir()
    const ro = new ResizeObserver(medir)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const corDoPai = useMemo(() => Object.fromEntries(nos.map((n, i) => [n.nome, n.nome === ROTULO_SEM_CLASSE ? COR_SEM_CLASSE : PALETA_COMPOSICAO[i % PALETA_COMPOSICAO.length]!])), [nos])
  const dados = useMemo(
    () =>
      nos.map((n) => ({
        name: n.nome,
        size: n.centavos,
        centavos: n.centavos,
        percentual: n.percentual,
        temFilhos: efetivo === 'filho' && n.filhos.length > 0,
        ...(efetivo === 'filho' && n.filhos.length > 0 ? { children: n.filhos.map((f) => ({ name: f.nome, size: f.centavos, centavos: f.centavos, percentual: f.percentual })) } : {})
      })),
    [nos, efetivo]
  )
  const achar = (nome: string, paiNome: string | null) => {
    const pai = nos.find((n) => n.nome === (paiNome ?? nome))
    return pai ? { pai, filho: paiNome ? pai.filhos.find((f) => f.nome === nome) : undefined } : null
  }

  return (
    <>
      <div className="mapa__barra">
        {podeFilhos ? (
          <div className="mapa__niveis" role="group" aria-label="Nível do mapa">
            <button type="button" data-testid={`${testId}-nivel-pai`} aria-pressed={efetivo === 'pai'} onClick={() => setNivel('pai')}>{rotuloPai}</button>
            <button type="button" data-testid={`${testId}-nivel-filho`} aria-pressed={efetivo === 'filho'} onClick={() => setNivel('filho')}>{`${rotuloPai} › ${rotuloFilho}`}</button>
          </div>
        ) : (
          <span>{rotuloPai}</span>
        )}
        {nota && <span>{nota}</span>}
      </div>
      <div className="mapa__area" ref={areaRef} data-testid={`${testId}-area`} onMouseLeave={() => setDica(null)}>
        <Treemap
          width={tam.w}
          height={tam.h}
          data={dados}
          dataKey="size"
          nameKey="name"
          aspectRatio={tam.w / tam.h}
          isAnimationActive={!reduzido}
          animationDuration={450}
          content={<NoDoMapa corDoPai={corDoPai} mascarar={mascarar} />}
          onMouseEnter={(node: { name?: string; depth?: number; root?: { name: string }; centavos?: number; percentual?: number }, e: { clientX: number; clientY: number }) => {
            const r = areaRef.current?.getBoundingClientRect()
            if (!r || !node.name) return
            setDica({ x: Math.min(e.clientX - r.left + 14, r.width - 250), y: Math.min(e.clientY - r.top + 14, r.height - 90), nome: node.name, pai: node.depth === 2 ? node.root?.name ?? null : null, centavos: node.centavos ?? 0, percentual: node.percentual ?? 0 })
          }}
          onMouseLeave={() => setDica(null)}
          onClick={(node: { name?: string; depth?: number; root?: { name: string } }) => {
            if (!node.name) return
            const a = achar(node.name, node.depth === 2 ? node.root?.name ?? null : null)
            if (a) aoAbrir(a)
          }}
        />
        {dica && (
          <div className="mapa__tip" style={{ left: Math.max(4, dica.x), top: Math.max(4, dica.y) }} role="tooltip" data-testid={`${testId}-tooltip`}>
            <b>{dica.nome}</b>
            {mascarar(centavosParaTexto(dica.centavos))} · {pct(dica.percentual)} {rotuloTotal}
            {dica.pai && <small>{rotuloPai}: {dica.pai}</small>}
          </div>
        )}
      </div>
      <div className="mapa__teclado" role="group" aria-label={`Abrir ${rotuloPai.toLowerCase()} do mapa`}>
        {nos.map((n) => (
          <button key={n.chave} type="button" className="botao-secundario" data-testid={`${testId}-abrir-${n.nome}`} onClick={() => aoAbrir({ pai: n })}>
            {n.nome} ({pct(n.percentual)})
          </button>
        ))}
      </div>
    </>
  )
}
