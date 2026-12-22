/**
 * Detecção de WebGL para os gráficos 3D. Um resultado POSITIVO é guardado (criar contextos só para testar gasta GPU e há limite de
 * contextos por página). Um resultado negativo é reavaliado algumas vezes: logo após a abertura o processo de GPU pode ainda estar subindo e
 * negar o contexto por instantes; depois do limite de tentativas o negativo também fica guardado. Sem WebGL (ou com falha depois) o
 * DonutComposicao mantém o anel 2D original, com todas as funcionalidades.
 */
const MAX_TENTATIVAS = 3
let cache: boolean | null = null
let tentativas = 0

export function webglDisponivel(): boolean {
  if (cache === true) return true
  if (cache === false && tentativas >= MAX_TENTATIVAS) return false
  tentativas++
  let ok = false
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null
    ok = !!gl
    gl?.getExtension('WEBGL_lose_context')?.loseContext() // libera o contexto de teste
  } catch {
    ok = false
  }
  if (!ok) console.warn(`[aureon] WebGL2 indisponível (tentativa ${tentativas}/${MAX_TENTATIVAS}); gráficos em 2D`)
  cache = ok
  return ok
}

/** Só para testes: zera a detecção. */
export function _reiniciarDeteccaoWebgl(): void { cache = null; tentativas = 0 }
