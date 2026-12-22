import { useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react'
import { useThree } from '@react-three/fiber'
import type { Group } from 'three'
import { ChartViewer, type ChartDatum } from 'ddd-charts'
import { FaixaDeBarras } from './malhas3d'
import { elevacaoMundo, GIRO_BARRA, margemSuperior, montarCena, type BarraAtiva } from './barras3d-cena'
import { criarElevacao } from './elevacao'
import { liberarTexturaCompartilhadaAoDescartar, type RenderizadorDaCena } from './textura-compartilhada'
import { AmbienteLocal, DPR, GL, LUZES, Pulso, useQuadros } from './cena3d'

/**
 * Barras 3D sobre o `ChartViewer` do ddd-charts (as barras em `malhas3d`, cópia do `BarChart3D` com geometria reaproveitada). É só uma REPRESENTAÇÃO: recebe a altura (px) de cada barra já
 * calculada por quem usa, na mesma escala do SVG, e NÃO calcula nada financeiro. Fica ATRÁS do SVG (pointer-events: none): eixos, grade, rótulos,
 * faixas clicáveis, foco por teclado e tooltips continuam sendo os do gráfico 2D. Câmera ortográfica (sem perspectiva) alinhada ao pixel
 * com o layout (ver `barras3d-cena.ts`). Sem rotação automática, sem zoom/arrasto; contexto GL econômico; zero quadros em repouso.
 */
export interface BarraCena3D {
  id: string
  /** Altura (px) da face frontal. */
  altura: number
  cor: string
  /** Cor da face superior (acabamento): vira o brilho emissivo da barra. Sem ela, usa `cor`. */
  corTopo?: string
  /** 1 = sólida; <1 = vidro translúcido (barra parcial/não confirmada); 0 = ausente (nada é desenhado). */
  opacidade: number
}
export interface FaixaCena3D { cx0: number; passo: number; largura: number; barras: BarraCena3D[] }

function Camera({ posicao, alvo, zoom }: { posicao: [number, number, number]; alvo: [number, number, number]; zoom: number }) {
  const camera = useThree((st) => st.camera)
  const invalidar = useThree((st) => st.invalidate)
  useLayoutEffect(() => {
    camera.position.set(...posicao)
    camera.up.set(0, 1, 0)
    camera.zoom = zoom
    camera.near = 0.1
    camera.far = 200
    camera.lookAt(...alvo)
    camera.updateProjectionMatrix()
    invalidar()
  }, [camera, invalidar, posicao, alvo, zoom])
  return null
}

/**
 * Ajuste imperativo das barras sobre os grupos que a `FaixaDeBarras` já cria (um por barra; não divide nem recria o gráfico):
 *  - giro de 45° em torno do eixo vertical de cada barra (a vista isométrica: topo + duas faces laterais);
 *  - elevação VISUAL de UMA barra (a ativa): translação rígida em y, sem tocar escala/altura — a altura continua a do valor.
 * Só desenha enquanto a mola se move (invalida o quadro a cada mudança); em repouso não há laço, timer nem raycast.
 */
function Ajuste({ grupos, ativas, ativa, lift, assinatura, aoElevar }: {
  grupos: MutableRefObject<Array<Group | null>>
  /** Por faixa e barra: false = ausente/zero (nunca se eleva). */
  ativas: boolean[][]
  /** Barra sob o cursor (faixa, índice) ou null. */
  ativa: BarraAtiva | null
  lift: number
  assinatura: string
  /** Recebe a elevação atual (px) por faixa e barra. */
  aoElevar?: (px: number[][]) => void
}) {
  const invalidar = useThree((st) => st.invalidate)
  const px = useRef<number[]>([])
  const ativasRef = useRef(ativas); ativasRef.current = ativas
  const aoElevarRef = useRef(aoElevar); aoElevarRef.current = aoElevar
  const controle = useRef<ReturnType<typeof criarElevacao> | null>(null)
  const inicios: number[] = []
  let total = 0
  for (const f of ativas) { inicios.push(total); total += f.length }
  const iniciosRef = useRef(inicios); iniciosRef.current = inicios
  const indiceAtivo = ativa ? (inicios[ativa.faixa] ?? 0) + ativa.indice : null

  const aplicar = () => {
    const porFaixa: number[][] = []
    grupos.current.forEach((g, f) => {
      const barras = g?.children[0]?.children
      const ini = iniciosRef.current[f] ?? 0
      const linha: number[] = []
      barras?.forEach((b, i) => {
        const e = ativasRef.current[f]?.[i] ? (px.current[ini + i] ?? 0) : 0
        b.rotation.y = GIRO_BARRA
        b.position.y = elevacaoMundo(e)
        linha.push(e)
      })
      porFaixa[f] = linha
    })
    aoElevarRef.current?.(porFaixa)
  }
  useEffect(() => {
    const c = criarElevacao((v) => { px.current = v; aplicar(); invalidar() })
    controle.current = c
    return () => { c.parar(); controle.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invalidar])
  useEffect(() => { controle.current?.definir(indiceAtivo, total, lift) }, [indiceAtivo, total, lift]) // eslint-disable-line react-hooks/exhaustive-deps
  // dados/geometria novos recriam ou reposicionam os grupos das barras: reaplica giro e elevação vigentes
  useLayoutEffect(() => { aplicar(); invalidar() }, [assinatura]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

const CANVAS_BASE = { orthographic: true, flat: true, // flat = sem tone mapping: a cor do token do Aureon sai fiel, não escurecida
   frameloop: 'demand' as const, dpr: DPR, gl: GL }
const CONTROLES = false as const

export default function Barras3D({ largura, altura, base, alturaMax, faixas, ativa = null, destaqueMes = null, reduzido, aoFalhar, elevacao = 0, aoElevar }: {
  largura: number
  altura: number
  base: number
  alturaMax: number
  faixas: FaixaCena3D[]
  /** Barra sob o cursor (faixa, índice): é a ÚNICA que sobe e recebe o brilho de destaque. */
  ativa?: BarraAtiva | null
  /** Mês com foco de TECLADO (sem cursor): destaca (só brilho, sem elevação) a barra desse índice em todas as faixas. */
  destaqueMes?: number | null
  reduzido: boolean
  aoFalhar: () => void
  /** Elevação máxima (px, só visual) da barra ativa; 0 = sem elevação. Ignorada com movimento reduzido. */
  elevacao?: number
  /** Recebe a elevação atual (px) por faixa e barra, a cada quadro da mola — para elementos do SVG/HTML que acompanham a barra. */
  aoElevar?: (px: number[][]) => void
}) {
  const gruposRef = useRef<Array<Group | null>>([])
  const assinatura = faixas.map((f) => `${f.cx0.toFixed(1)}/${f.passo.toFixed(1)}/${f.largura.toFixed(1)}~` + f.barras.map((b) => `${b.id}:${Math.round(b.altura)}:${b.opacidade}:${b.cor}:${b.corTopo ?? ''}`).join(',')).join('|') + `@${largura}x${altura}`
  const chaveDestaque = `${ativa ? `${ativa.faixa}.${ativa.indice}` : '-'}|${destaqueMes ?? '-'}`
  const { raiz, rodando } = useQuadros(assinatura, chaveDestaque, reduzido)
  // o canvas avança acima do gráfico para caber a face superior da barra mais alta + a elevação (nada é cortado); o layout/SVG não muda
  const topo = margemSuperior(Math.max(...faixas.map((f) => f.largura), 0), reduzido ? 0 : elevacao)

  const cena = useMemo(
    () => montarCena({ largura, altura: altura + topo, base: base + topo, alturaMax, faixas: faixas.map((f) => ({ cx0: f.cx0, passo: f.passo, largura: f.largura, n: f.barras.length })) }),
    // as faixas mudam de identidade a cada render; a assinatura cobre geometria e dados
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [largura, altura, base, alturaMax, topo, assinatura]
  )

  const falharRef = useRef(aoFalhar)
  falharRef.current = aoFalhar
  const canvasProps = useMemo(() => ({
    ...CANVAS_BASE,
    onCreated: ({ gl }: { gl: { domElement: HTMLCanvasElement } }) => {
      liberarTexturaCompartilhadaAoDescartar(gl as unknown as RenderizadorDaCena)
      gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); falharRef.current() })
    }
  }), [])

  const luz = useMemo(() => getComputedStyle(document.documentElement).getPropertyValue('--cor-neutro-grafico-principal').trim() || '#eaf0ed', [])
  const destacada = (k: number, i: number) => (ativa ? ativa.faixa === k && ativa.indice === i : destaqueMes === i)
  const dadosPorFaixa = useMemo<ChartDatum[][]>(() => faixas.map((f, k) => f.barras.map((b, i) => ({
    id: b.id,
    label: b.id,
    value: b.altura,
    color: b.cor,
    material: {
      metallic: 0.1,
      roughness: b.opacidade < 1 ? 0.2 : 0.34,
      clearcoat: 1,
      clearcoatRoughness: 0.06,
      envMapIntensity: 0.55,
      emissive: b.corTopo ?? b.cor,
      emissiveIntensity: destacada(k, i) ? 0.42 : 0.2,
      opacity: b.opacidade
    }
  }))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [assinatura, chaveDestaque])

  const animacao = reduzido ? false : { duration: 0.7, stagger: 0.05, easing: 'easeOutCubic' as const }
  // scale 1: o destaque nunca escala a barra (a altura é o valor); quem sobe é a elevação, que é só translação
  const hover = { scale: 1, emissiveIntensity: 0.3 }
  const ativas = useMemo(() => faixas.map((f) => f.barras.map((b) => b.opacidade > 0 && b.altura > 0)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [assinatura])

  return (
    <div ref={raiz} style={{ position: 'absolute', top: -topo, left: 0, right: 0, bottom: 0, pointerEvents: 'none', zIndex: 2 }} data-testid="barras-3d" aria-hidden="true">
      <ChartViewer
        camera={{ position: cena.posicaoCamera, target: cena.alvoCamera, zoom: cena.zoom, near: 0.1, far: 200 }}
        autoRotate={false}
        controls={CONTROLES}
        environment={false}
        shadows={false}
        contactShadows={false}
        lighting={LUZES}
        canvasProps={canvasProps}
      >
        <Pulso ativo={rodando} />
        <Camera posicao={cena.posicaoCamera} alvo={cena.alvoCamera} zoom={cena.zoom} />
        <AmbienteLocal luz={luz} />
        {faixas.map((f, k) => {
          const g = cena.faixas[k]!
          return (
            <group key={k} ref={(gr) => { gruposRef.current[k] = gr }}>
            <FaixaDeBarras
              data={dadosPorFaixa[k]!}
              barWidth={g.barWidth}
              barDepth={g.barWidth}
              gap={g.gap}
              maxBarHeight={cena.maxBarHeight}
              maxValue={alturaMax}
              radius={0.07}
              position={g.position}
              highlightedIndex={ativa ? (ativa.faixa === k ? ativa.indice : null) : destaqueMes}
              animation={animacao}
              hover={hover}
            />
            </group>
          )
        })}
        <Ajuste grupos={gruposRef} ativas={ativas} ativa={ativa} lift={reduzido ? 0 : elevacao} assinatura={assinatura} aoElevar={aoElevar} />
      </ChartViewer>
    </div>
  )
}
