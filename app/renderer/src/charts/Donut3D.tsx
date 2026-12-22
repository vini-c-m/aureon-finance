import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Environment, Lightformer } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { ChartViewer, type ChartDatum, type PieChart3DProps } from 'ddd-charts'
import { AnelDeFatias } from './malhas3d'
import { liberarTexturaCompartilhadaAoDescartar, type RenderizadorDaCena } from './textura-compartilhada'

/**
 * Anel 3D do DonutComposicao, sobre o `ddd-charts` (ChartViewer, React Three Fiber; as fatias em `malhas3d`). É só uma nova REPRESENTAÇÃO
 * recebe os arcos já prontos (cor, valor positivo, ordem) e NÃO calcula nada financeiro — os ângulos saem dos mesmos valores que o anel 2D usa
 * (computePieSegments do próprio ddd-charts = valor/soma, a mesma razão do 2D; verificado em teste). Cores = as do item (paleta semântica
 * existente); a fatia sem foco é escurecida misturando com o fundo (sem transparência).
 *
 * Rotação do DDD Charts e órbita manual sem zoom nem deslocamento. O canvas só desenha enquanto visível,
 * sem HDRI remoto, sombras, transmissão ou bloom. O tooltip permanece no centro do DonutComposicao.
 */
export interface ArcoDonut3D { chave: string; cor: string; valor: number }

// Uma única troca restaura o acabamento anterior, reutilizando o mesmo canvas e as mesmas interações.
const EXPERIMENTO_METAL = true
const ORIGEM_CAMERA: [number, number, number] = [0, 0.6, 0]
const CAMERA = EXPERIMENTO_METAL
  ? { position: [0, 6.9, 4.45] as [number, number, number], fov: 35, target: [0, 0.4, 0] as [number, number, number] }
  : { position: [0, 6.95, 3.85] as [number, number, number], fov: 34, target: ORIGEM_CAMERA }
const EXPERIMENTO_ROTACAO = true
const GIRO_AUTOMATICO = { speed: 0.5 }
const CONTROLES = { enableRotate: EXPERIMENTO_ROTACAO, enableZoom: false, enablePan: false, enableDamping: false, minPolarAngle: 0.25, maxPolarAngle: 1.10 }
const QUADRO_MS = 1000 / 60
const DISTANCIA_ARRASTE = 5

type Gesto = { id: number; x: number; y: number; ativo: boolean; arrastou: boolean }
const LUZES = { ambientIntensity: EXPERIMENTO_METAL ? 0.62 : 0.45, directionalIntensity: EXPERIMENTO_METAL ? 1.48 : 0.95, directionalPosition: [3, 8, 5] as [number, number, number], castShadow: false }
const DPR: [number, number] = [1, 1.5]
const MATERIAL = EXPERIMENTO_METAL
  ? { metallic: 0.38, roughness: 0.25, clearcoat: 0.78, clearcoatRoughness: 0.17, envMapIntensity: 0.65 }
  : { metallic: 0.4, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 0.35 }
const HOVER: PieChart3DProps['hover'] = EXPERIMENTO_METAL
  ? { explode: 0.13, emissiveIntensity: 0.29, speed: 9 }
  : { explode: 0.07, emissiveIntensity: 0.32 }
const HOVER_REDUZIDO: PieChart3DProps['hover'] = { explode: 0, scale: 1, emissiveIntensity: EXPERIMENTO_METAL ? 0.29 : 0.32 }
const CANVAS_PROPS_BASE = { frameloop: "never" as const, dpr: DPR }
const GL = { antialias: true, alpha: true, powerPreference: "low-power" as const, preserveDrawingBuffer: true }
// Avança só este canvas. O relógio da cena fica congelado quando ela não desenha.
function Pulso({ ativo, visivel, aoFalhar }: { ativo: boolean; visivel: boolean; aoFalhar: () => void }) {
  const get = useThree((st) => st.get)
  const tamanho = useThree((st) => st.size)
  const canvas = useThree((st) => st.gl.domElement)
  useEffect(() => {
    const falhar = (evento: Event) => {
      evento.preventDefault()
      aoFalhar()
    }
    canvas.addEventListener('webglcontextlost', falhar)
    return () => canvas.removeEventListener('webglcontextlost', falhar)
  }, [canvas, aoFalhar])
  useEffect(() => {
    if (!visivel) return undefined
    let anterior = performance.now()
    let proximo = anterior
    const passo = (agora: number) => {
      if (document.hidden) return
      if (agora >= proximo - 0.5) {
        const cena = get()
        const delta = Math.min((agora - anterior) / 1000, 0.05)
        cena.advance(cena.clock.elapsedTime + delta, false)
        anterior = agora
        proximo = Math.max(proximo + QUADRO_MS, agora)
      }
      if (ativo) raf = requestAnimationFrame(passo)
    }
    let raf = requestAnimationFrame(passo)
    return () => cancelAnimationFrame(raf)
  }, [ativo, get, tamanho, visivel])
  return null
}

const rgbDe = (hex: string): number[] | null => { const m = /^#([0-9a-f]{6})$/i.exec(hex.trim()); if (!m) return null; const n = parseInt(m[1]!, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255] }
/** Escurece uma cor misturando-a com a superfície do tema (token --cor-superficie), sem transparência. */
const misturar = (hex: string, t: number, superficie: number[]) => {
  const base = rgbDe(hex)
  if (!base) return hex
  const c = base.map((v, i) => Math.round(v * (1 - t) + superficie[i]! * t))
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

export default function Donut3D({ arcos, foco, emInteracao, reduzido, aoPassar, aoClicar, aoFalhar }: {
  arcos: ArcoDonut3D[]
  foco: string | null
  emInteracao: boolean
  reduzido: boolean
  aoPassar: (chave: string | null) => void
  aoClicar: (chave: string) => void
  aoFalhar: () => void
}) {
  const raiz = useRef<HTMLDivElement>(null)
  const [visivel, setVisivel] = useState(true)
  const [janelaVisivel, setJanelaVisivel] = useState(!document.hidden)
  const [ativo, setAtivo] = useState(true)
  const [pressionado, setPressionado] = useState(false)
  const gesto = useRef<Gesto | null>(null)
  const podeDesenhar = visivel && janelaVisivel
  const girando = EXPERIMENTO_ROTACAO && podeDesenhar && !reduzido && !pressionado && !emInteracao
  const assinatura = arcos.map((a) => `${a.chave}:${a.valor}`).join('|')
  const indiceFoco = foco === null ? -1 : arcos.findIndex((a) => a.chave === foco)

  // fora da tela: nenhum quadro; janela oculta: nenhum quadro
  useEffect(() => {
    const el = raiz.current
    if (!el || typeof IntersectionObserver === 'undefined') return undefined
    const io = new IntersectionObserver(([e]) => setVisivel(Boolean(e?.isIntersecting && e.intersectionRatio > 0)))
    io.observe(el)
    return () => io.disconnect()
  }, [])
  useEffect(() => {
    const f = () => {
      setJanelaVisivel(!document.hidden)
      if (!document.hidden) return
      gesto.current = null
      setPressionado(false)
    }
    document.addEventListener('visibilitychange', f)
    return () => document.removeEventListener('visibilitychange', f)
  }, [])
  // laço de quadros só enquanto há o que animar (entrada, mudança de dados, hover/seleção)
  useEffect(() => {
    setAtivo(true)
    const t = window.setTimeout(() => setAtivo(false), reduzido ? 250 : EXPERIMENTO_METAL ? 1140 : 1600)
    return () => window.clearTimeout(t)
  }, [assinatura, foco, reduzido])

  const iniciarGesto = (evento: PointerEvent<HTMLDivElement>) => {
    if (!evento.isPrimary || evento.button !== 0) return
    gesto.current = { id: evento.pointerId, x: evento.clientX, y: evento.clientY, ativo: true, arrastou: false }
    setPressionado(true)
  }
  const acompanharGesto = (evento: PointerEvent<HTMLDivElement>) => {
    const atual = gesto.current
    if (!atual?.ativo || atual.id !== evento.pointerId || atual.arrastou) return
    atual.arrastou = Math.hypot(evento.clientX - atual.x, evento.clientY - atual.y) >= DISTANCIA_ARRASTE
  }
  const encerrarGesto = (evento: PointerEvent<HTMLDivElement>) => {
    const atual = gesto.current
    if (!atual?.ativo || atual.id !== evento.pointerId) return
    acompanharGesto(evento)
    if (evento.type !== 'pointerup') atual.arrastou = true
    atual.ativo = false
    setPressionado(false)
  }

  const falharRef = useRef(aoFalhar)
  falharRef.current = aoFalhar
  const falhaCanvas = useMemo(() => () => falharRef.current(), [])
  const canvasProps = useMemo(() => ({
    ...CANVAS_PROPS_BASE,
    gl: GL,
    onCreated: ({ gl }: { gl: RenderizadorDaCena }) => liberarTexturaCompartilhadaAoDescartar(gl)
  }), [])

  const superficie = useMemo(() => rgbDe(getComputedStyle(document.documentElement).getPropertyValue("--cor-superficie")) ?? [19, 26, 22], [])
  const luz = useMemo(() => getComputedStyle(document.documentElement).getPropertyValue("--cor-neutro-grafico-principal").trim() || "#eaf0ed", [])
  // O Drei regenera o ambiente se os elementos filhos mudarem de identidade.
  const ambiente = useMemo(() => (
    <Environment resolution={EXPERIMENTO_METAL ? 32 : 64} frames={1}>
      {EXPERIMENTO_METAL ? <>
        <Lightformer form="rect" intensity={2.1} color={luz} position={[-2, 5, 1]} rotation-x={Math.PI / 2} scale={[7, 3, 1]} />
        <Lightformer form="rect" intensity={1.15} color="#f2e9dc" position={[3, 2, -4]} rotation-y={0.64} scale={[5, 1.8, 1]} />
      </> : <>
        <Lightformer form="rect" intensity={1.4} color={luz} position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[9, 9, 1]} />
        <Lightformer form="ring" intensity={0.9} color={luz} position={[-5, 2.5, 3]} scale={5} />
      </>}
    </Environment>
  ), [luz])
  const data = useMemo<ChartDatum[]>(() => arcos.map((a, i) => ({
    id: a.chave,
    label: a.chave,
    value: a.valor,
    color: indiceFoco >= 0 && i !== indiceFoco ? misturar(a.cor, EXPERIMENTO_METAL ? 0.46 : 0.55, superficie) : a.cor,
    material: {
      ...MATERIAL,
      emissive: a.cor,
      emissiveIntensity: EXPERIMENTO_METAL ? (i === indiceFoco ? 0.36 : indiceFoco >= 0 ? 0.055 : 0.19) : (i === indiceFoco ? 0.3 : 0.06)
    }
  })), [arcos, indiceFoco, superficie])

  return (
    <div
      ref={raiz}
      style={{ position: 'absolute', inset: 0 }}
      data-testid="donut-3d"
      data-estilo={EXPERIMENTO_METAL ? 'metal' : 'original'}
      data-rotacao={girando ? 'ativa' : 'pausada'}
      onPointerDownCapture={iniciarGesto}
      onPointerMoveCapture={acompanharGesto}
      onPointerUpCapture={encerrarGesto}
      onPointerCancelCapture={encerrarGesto}
      onLostPointerCapture={encerrarGesto}
    >
      <ChartViewer
        camera={CAMERA}
        controls={CONTROLES}
        autoRotate={girando ? GIRO_AUTOMATICO : false}
        environment={false}
        shadows={false}
        contactShadows={false}
        lighting={LUZES}
        canvasProps={canvasProps}
      >
        <Pulso ativo={ativo || girando || pressionado} visivel={podeDesenhar} aoFalhar={falhaCanvas} />
        {ambiente}
        <AnelDeFatias
          data={data}
          innerRadius={EXPERIMENTO_METAL ? 1.57 : 1.66}
          outerRadius={2}
          height={EXPERIMENTO_METAL ? 0.73 : 0.5}
          padAngle={arcos.length > 1 ? EXPERIMENTO_METAL ? Math.min(0.07, 0.97 / arcos.length) : 0.03 : 0}
          bevelSize={EXPERIMENTO_METAL ? 0.052 : 0.03}
          startAngle={Math.PI / 2}
          highlightedIndex={indiceFoco >= 0 ? indiceFoco : null}
          animation={reduzido ? false : { duration: EXPERIMENTO_METAL ? 0.67 : 0.7, stagger: EXPERIMENTO_METAL ? Math.min(0.045, 0.31 / arcos.length) : 0.05, easing: 'easeOutCubic' }}
          hover={reduzido ? HOVER_REDUZIDO : HOVER}
          onItemPointerOver={(_d, i) => aoPassar(arcos[i]?.chave ?? null)}
          onItemPointerOut={() => aoPassar(null)}
          onItemClick={(_d, i) => {
            const a = arcos[i]
            if (a && !gesto.current?.arrastou) aoClicar(a.chave)
          }}
        />
      </ChartViewer>
    </div>
  )
}
