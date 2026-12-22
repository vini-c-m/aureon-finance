import { useMemo } from 'react'
import type { ReactNode } from 'react'
import BlurText from './BlurText'
import GradientText from './GradientText'

/**
 * Animações tipográficas do Aureon sobre GradientText e BlurText (componentes próprios, em CSS/React).
 * O gradiente usa os tokens do tema; a entrada do título é aplicada no texto interno pelo cabeçalho.
 */
const token = (nome: string) => getComputedStyle(document.documentElement).getPropertyValue(nome).trim()
const useTokens = () => useMemo(() => ({ texto: token('--cor-texto'), marca: token('--cor-marca'), forte: token('--cor-marca-forte') }), [])

/** Título principal de cada página: gradiente lento texto → marca forte → texto (só paleta do Aureon). */
export function TituloGradiente({ children }: { children: ReactNode }) {
  const c = useTokens()
  return <GradientText colors={[c.texto, c.forte, c.texto]} animationSpeed={14} variant="linear" yoyo>{children}</GradientText>
}

/** Saudação da Home: entrada curta por palavras (uma vez, ao montar). Texto real preservado para leitores de tela e testes. */
export function SaudacaoBlur({ texto, testId, className }: { texto: string; testId: string; className?: string }) {
  // Com movimento reduzido vira texto estático (sem desfoque nem deslocamento).
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return <p className={className} data-testid={testId}>{texto}</p>
  return <BlurText text={texto} testId={testId} className={className} trigger="load" animateBy="words" delay={90} stepDuration={0.28} blur={8} distance={14} direction="top" />
}
