import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useCursor } from '@react-three/drei'
import { MathUtils, type BufferGeometry, type Group } from 'three'
import {
  ChartMaterial, computePieSegments, getEasing, getPaletteColor, resolveAnimation, resolveHover, resolveMaterialConfig,
  type BarChart3DProps, type ChartDatum, type PieChart3DProps
} from 'ddd-charts'
import { geometriaDaBarra, geometriaDaFatia } from './geometrias3d'

/**
 * As malhas do `PieChart3D` e do `BarChart3D` do ddd-charts, com a mesma hierarquia, material, animação de entrada e destaque — a única diferença é
 * que a geometria vem do cache (`geometrias3d`) em vez de ser recriada a cada montagem. Só as opções que o Aureon usa (sem tooltip nem sombras).
 */
type Animacao = ReturnType<typeof resolveAnimation>
type Destaque = ReturnType<typeof resolveHover>

/** Solta a geometria na placa de vídeo quando a malha sai da tela ou troca de forma. */
function useLiberarAoSair(geometria: BufferGeometry) {
  useEffect(() => () => geometria.dispose(), [geometria])
}

function useEntradaEDestaque(indice: number, animacao: Animacao, destaque: Destaque, ativo: boolean, aplicar: (entrada: number, realce: number) => void) {
  const inicio = useRef<number | null>(null)
  const realce = useRef(0)
  useFrame((estado, delta) => {
    const agora = estado.clock.getElapsedTime()
    inicio.current ??= agora
    let entrada = 1
    if (animacao.enabled) {
      const n = (agora - inicio.current - animacao.delay - indice * animacao.stagger) / animacao.duration
      entrada = n <= 0 ? 0 : n >= 1 ? 1 : getEasing(animacao.easing)(n)
    }
    realce.current = MathUtils.damp(realce.current, ativo && destaque.enabled ? 1 : 0, destaque.speed, delta)
    aplicar(Math.max(entrada, 1e-4), realce.current)
  })
}

type Segmento = ReturnType<typeof computePieSegments>[number]

function Fatia({ dado, segmento, innerRadius, outerRadius, height, bevelSize, animacao, destaque, realcada, onItemClick, onItemPointerOver, onItemPointerOut }: {
  dado: ChartDatum
  segmento: Segmento
  innerRadius: number
  outerRadius: number
  height: number
  bevelSize: number
  animacao: Animacao
  destaque: Destaque
  realcada: boolean
} & Pick<PieChart3DProps, 'onItemClick' | 'onItemPointerOver' | 'onItemPointerOut'>) {
  const grupo = useRef<Group>(null)
  const [sobre, setSobre] = useState(false)
  const ativo = sobre || realcada
  useCursor(sobre && !!onItemClick)
  const geometria = useMemo(
    () => geometriaDaFatia({ innerRadius, outerRadius, startAngle: segmento.startAngle, endAngle: segmento.endAngle, depth: height, bevelSize }),
    [innerRadius, outerRadius, segmento.startAngle, segmento.endAngle, height, bevelSize]
  )
  useLiberarAoSair(geometria)
  const material = useMemo(() => resolveMaterialConfig(undefined, dado, segmento.index, getPaletteColor(segmento.index)), [dado, segmento.index])
  const direcao = [Math.cos(segmento.midAngle), -Math.sin(segmento.midAngle)] as const
  useEntradaEDestaque(segmento.index, animacao, destaque, ativo, (entrada, realce) => {
    const g = grupo.current
    if (!g) return
    g.scale.setScalar(entrada)
    const afastamento = destaque.explode * realce
    g.position.set(direcao[0] * afastamento, 0, direcao[1] * afastamento)
  })
  const evento = (e: ThreeEvent<PointerEvent | MouseEvent>, avisar: PieChart3DProps['onItemClick'], dentro?: boolean) => {
    e.stopPropagation()
    if (dentro !== undefined) setSobre(dentro)
    avisar?.(dado, segmento.index)
  }
  return (
    <group ref={grupo} scale={animacao.enabled ? 1e-4 : 1}>
      <mesh geometry={geometria}
        onPointerOver={(e) => evento(e, onItemPointerOver, true)}
        onPointerOut={(e) => evento(e, onItemPointerOut, false)}
        onClick={(e) => evento(e, onItemClick)}>
        <ChartMaterial config={material} hovered={ativo && destaque.enabled} hoverEmissive={destaque.emissive} hoverEmissiveIntensity={destaque.emissiveIntensity} />
      </mesh>
    </group>
  )
}

export function AnelDeFatias({ data, innerRadius, outerRadius, height, padAngle, startAngle, bevelSize, animation, hover, highlightedIndex, onItemClick, onItemPointerOver, onItemPointerOut }:
  Required<Pick<PieChart3DProps, 'data' | 'innerRadius' | 'outerRadius' | 'height' | 'padAngle' | 'startAngle' | 'bevelSize'>> &
  Pick<PieChart3DProps, 'animation' | 'hover' | 'highlightedIndex' | 'onItemClick' | 'onItemPointerOver' | 'onItemPointerOut'>) {
  const segmentos = useMemo(() => computePieSegments(data, { startAngle, padAngle }), [data, startAngle, padAngle])
  const animacao = useMemo(() => resolveAnimation(animation), [animation])
  const destaque = useMemo(() => resolveHover(hover), [hover])
  return (
    <group>
      {segmentos.map((segmento) => segmento.value > 0 && (
        <Fatia key={data[segmento.index]!.id ?? segmento.index} dado={data[segmento.index]!} segmento={segmento}
          innerRadius={innerRadius} outerRadius={outerRadius} height={height} bevelSize={bevelSize} animacao={animacao} destaque={destaque}
          realcada={highlightedIndex === segmento.index} onItemClick={onItemClick} onItemPointerOver={onItemPointerOver} onItemPointerOut={onItemPointerOut} />
      ))}
    </group>
  )
}

function Barra({ dado, indice, x, altura, largura, profundidade, raio, animacao, destaque, realcada }: {
  dado: ChartDatum
  indice: number
  x: number
  altura: number
  largura: number
  profundidade: number
  raio: number
  animacao: Animacao
  destaque: Destaque
  realcada: boolean
}) {
  const grupo = useRef<Group>(null)
  const [sobre, setSobre] = useState(false)
  const ativo = sobre || realcada
  const geometria = useMemo(() => geometriaDaBarra(largura, altura, profundidade, raio), [largura, altura, profundidade, raio])
  useLiberarAoSair(geometria)
  const material = useMemo(() => resolveMaterialConfig(undefined, dado, indice, getPaletteColor(indice)), [dado, indice])
  useEntradaEDestaque(indice, animacao, destaque, ativo, (entrada, realce) => {
    const g = grupo.current
    if (!g) return
    const escala = 1 + (destaque.scale - 1) * realce
    g.scale.set(escala, entrada * escala, escala)
  })
  /*
   * Os manipuladores de ponteiro ficam, embora o canvas tenha `pointer-events: none`: por serem funções novas a cada renderização, o react-three-fiber
   * pede um quadro quando o laço é desligado — é esse quadro que completa a entrada de um gráfico que carregou fora da área visível.
   */
  const evento = (e: ThreeEvent<PointerEvent | MouseEvent>, dentro?: boolean) => {
    e.stopPropagation()
    if (dentro !== undefined) setSobre(dentro)
  }
  return (
    <group ref={grupo} position={[x, 0, 0]} scale={animacao.enabled ? 1e-4 : 1}>
      <mesh geometry={geometria} position={[0, altura / 2, 0]}
        onPointerOver={(e) => evento(e, true)}
        onPointerOut={(e) => evento(e, false)}
        onClick={(e) => evento(e)}>
        <ChartMaterial config={material} hovered={ativo && destaque.enabled} hoverEmissive={destaque.emissive} hoverEmissiveIntensity={destaque.emissiveIntensity} />
      </mesh>
    </group>
  )
}

export function FaixaDeBarras({ data, barWidth, barDepth, gap, maxBarHeight, maxValue, radius, position, highlightedIndex, animation, hover }:
  Required<Pick<BarChart3DProps, 'data' | 'barWidth' | 'barDepth' | 'gap' | 'maxBarHeight' | 'maxValue' | 'radius' | 'position'>> &
  Pick<BarChart3DProps, 'highlightedIndex' | 'animation' | 'hover'>) {
  const animacao = useMemo(() => resolveAnimation(animation), [animation])
  const destaque = useMemo(() => resolveHover(hover), [hover])
  const total = data.length * barWidth + Math.max(data.length - 1, 0) * gap
  return (
    <group position={position}>
      {data.map((dado, i) => {
        const altura = maxValue > 0 ? Math.max((dado.value / maxValue) * maxBarHeight, 0.001) : 0.001
        return (
          <Barra key={dado.id ?? i} dado={dado} indice={i} x={-total / 2 + barWidth / 2 + i * (barWidth + gap)} altura={altura}
            largura={barWidth} profundidade={barDepth} raio={Math.min(radius, barWidth / 2, barDepth / 2, altura / 2)}
            animacao={animacao} destaque={destaque} realcada={highlightedIndex === i} />
        )
      })}
    </group>
  )
}
