/**
 * Preferência de EXIBIÇÃO do Tour (um booleano guardado no aparelho; nenhum dado financeiro). Se o armazenamento recusar, vale só na sessão
 * — mesmo padrão de `insights/movimento.ts`.
 */
const CHAVE = 'aureon:tour:visto'
/** Avisa quem mostra o convite que o passeio já foi visto (o convite pode estar montado enquanto o passeio roda). */
export const EVENTO_TOUR_VISTO = 'aureon:tour:visto:mudou'
let emMemoria: boolean | null = null

export function tourJaVisto(): boolean {
  if (emMemoria !== null) return emMemoria
  try {
    return localStorage.getItem(CHAVE) === 'true'
  } catch {
    return false
  }
}

export function marcarTourVisto(): void {
  try {
    localStorage.setItem(CHAVE, 'true')
    emMemoria = null
  } catch {
    emMemoria = true
  }
  window.dispatchEvent(new Event(EVENTO_TOUR_VISTO))
}

/** Só para testes: volta ao estado inicial. */
export function limparTourVisto(): void {
  emMemoria = null
  try {
    localStorage.removeItem(CHAVE)
  } catch {
    /* sem armazenamento */
  }
}
