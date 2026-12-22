import { useEffect, useRef, useState } from 'react'
import { Environment, Lightformer } from '@react-three/drei'
import { useThree } from '@react-three/fiber'

/**
 * Peças comuns das cenas 3D dos gráficos de barras: laço de quadros sob demanda, visibilidade (IntersectionObserver + aba oculta)
 * contexto GL econômico e ambiente de reflexos LOCAL (sem HDRI da rede). Mesmas regras de desempenho do anel 3D aprovado
 * zero GPU em repouso, nenhum quadro fora da tela, sem rotação automática.
 */
export const DPR: [number, number] = [1, 1.5]
// preserveDrawingBuffer: com o laço em "demand" o quadro final precisa sobreviver às recomposições da página (fundo de ripas, hover dos cards)
export const GL = { antialias: true, alpha: true, powerPreference: 'low-power' as const, preserveDrawingBuffer: true }
export const LUZES = { ambientIntensity: 0.5, directionalIntensity: 1.0, directionalPosition: [-3, 9, 6] as [number, number, number], castShadow: false }

/** Pulso de quadros: só pedimos quadros enquanto há o que animar (entrada, mudança de dados, hover). */
export function Pulso({ ativo }: { ativo: boolean }) {
  const invalidar = useThree((st) => st.invalidate)
  useEffect(() => {
    invalidar()
    if (!ativo) return undefined
    let raf = 0
    const passo = () => { invalidar(); raf = requestAnimationFrame(passo) }
    raf = requestAnimationFrame(passo)
    return () => cancelAnimationFrame(raf)
  }, [ativo, invalidar])
  return null
}

/** Duas luzes de estúdio renderizadas uma única vez: reflexos de metal/vidro sem baixar nada da rede. */
export function AmbienteLocal({ luz }: { luz: string }) {
  return (
    <Environment resolution={64} frames={1}>
      <Lightformer form="rect" intensity={1.4} color={luz} position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[9, 9, 1]} />
      <Lightformer form="ring" intensity={0.9} color={luz} position={[-5, 2.5, 3]} scale={5} />
    </Environment>
  )
}

/**
 * Janela de quadros: devolve a ref do contêiner e se há quadros a desenhar. `dados` muda com os dados/geometria (entrada e troca de dados: janela de
 * ~1,6 s); `foco` muda com o hover/foco (a animação de destaque é curta: ~0,6 s). Com movimento reduzido ~0,25 s. Fora da tela ou com a aba oculta, nunca.
 */
export function useQuadros(dados: string, foco: unknown, reduzido: boolean) {
  const raiz = useRef<HTMLDivElement>(null)
  const [visivel, setVisivel] = useState(true)
  const [janelaVisivel, setJanelaVisivel] = useState(!document.hidden)
  const [ativo, setAtivo] = useState(true)
  useEffect(() => {
    const el = raiz.current
    if (!el || typeof IntersectionObserver === 'undefined') return undefined
    const io = new IntersectionObserver(([e]) => setVisivel(e?.isIntersecting ?? true))
    io.observe(el)
    return () => io.disconnect()
  }, [])
  useEffect(() => {
    const f = () => setJanelaVisivel(!document.hidden)
    document.addEventListener('visibilitychange', f)
    return () => document.removeEventListener('visibilitychange', f)
  }, [])
  const ultimosDados = useRef<string | null>(null)
  useEffect(() => {
    const mudouDados = ultimosDados.current !== dados
    ultimosDados.current = dados
    setAtivo(true)
    const t = window.setTimeout(() => setAtivo(false), reduzido ? 250 : mudouDados ? 1600 : 600)
    return () => window.clearTimeout(t)
  }, [dados, foco, reduzido])
  return { raiz, rodando: ativo && visivel && janelaVisivel }
}
