/**
 * Repouso das animações contínuas. Os efeitos do Aureon (título em gradiente, brilho da marca, fundo de ripas, faixas, radar) continuam IGUAIS
 * enquanto a pessoa usa o aplicativo; só deixam de gastar CPU/GPU quando ninguém está olhando:
 *  - janela sem foco (outro aplicativo na frente), minimizada/oculta, ou
 *  - 60 s sem nenhuma interação (mouse, teclado, rolagem, toque).
 * Ao primeiro sinal de uso todos voltam de onde pararam (nada é removido nem reiniciado). Quem tem laço próprio (`requestAnimationFrame`) consulta `emRepouso()` e se
 * reacorda por `aoMudarRepouso`; as animações CSS são pausadas por `html[data-repouso='true']` (ver `repouso.css`).
 *
 * Um único conjunto de ouvintes e UM temporizador, instalados uma só vez: nada se acumula. O foco é acompanhado pelos EVENTOS `blur`/`focus` (nunca por `hasFocus()`
 * na partida), então uma janela aberta por automação, sem ter tido foco, não entra em repouso por engano. A preferência de movimento reduzido do Windows continua
 * sendo respeitada por cada componente (aqui só se acrescenta a pausa por ausência).
 */
export const OCIOSIDADE_MS = 60_000
const EVENTOS_DE_USO = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const

let instalado = false
let semFoco = false
let oculto = false
let ocioso = false
let ultimoUso = 0
let temporizador: ReturnType<typeof setTimeout> | null = null
let repousoAtual = false
const ouvintes = new Set<(repouso: boolean) => void>()

export const emRepouso = (): boolean => repousoAtual

export function aoMudarRepouso(callback: (repouso: boolean) => void): () => void {
  ouvintes.add(callback)
  return () => {
    ouvintes.delete(callback)
  }
}

function recalcular(): void {
  const novo = semFoco || oculto || ocioso
  if (novo === repousoAtual) return
  repousoAtual = novo
  document.documentElement.dataset['repouso'] = novo ? 'true' : 'false'
  for (const o of [...ouvintes]) o(novo)
}

function armar(): void {
  if (temporizador !== null) clearTimeout(temporizador)
  const restante = OCIOSIDADE_MS - (Date.now() - ultimoUso)
  temporizador = setTimeout(verificarOciosidade, Math.max(restante, 1000))
}

function verificarOciosidade(): void {
  temporizador = null
  if (Date.now() - ultimoUso >= OCIOSIDADE_MS) {
    ocioso = true
    recalcular()
    return // parado até a próxima interação
  }
  armar()
}

function aoUsar(): void {
  ultimoUso = Date.now()
  if (ocioso) {
    ocioso = false
    recalcular()
    armar()
  }
}

/** Instala (uma vez) a observação de foco, visibilidade e uso. Idempotente. */
export function instalarRepouso(): void {
  if (instalado) return
  instalado = true
  ultimoUso = Date.now()
  oculto = document.hidden
  document.documentElement.dataset['repouso'] = 'false'
  recalcular()
  window.addEventListener('blur', () => {
    semFoco = true
    recalcular()
  })
  window.addEventListener('focus', () => {
    semFoco = false
    aoUsar()
    recalcular()
  })
  document.addEventListener('visibilitychange', () => {
    oculto = document.hidden
    if (!oculto) aoUsar()
    recalcular()
  })
  for (const tipo of EVENTOS_DE_USO) window.addEventListener(tipo, aoUsar, { passive: true, capture: true })
  window.addEventListener('scroll', aoUsar, { passive: true, capture: true })
  armar()
}

/** Só testes: derruba o estado e os ouvintes registrados (os de janela ficam instalados). */
export function reiniciarRepousoParaTeste(): void {
  semFoco = false
  oculto = false
  ocioso = false
  ultimoUso = Date.now()
  repousoAtual = false
  ouvintes.clear()
  if (typeof document !== 'undefined') document.documentElement.dataset['repouso'] = 'false'
  if (instalado) armar() // os ouvintes de janela continuam instalados; o temporizador é rearmado no relógio atual
}
