import { useSyncExternalStore } from 'react'

/**
 * Estado global "banco ocupado": o preload dispara `EVENTO_BANCO_OCUPADO` quando uma chamada IPC é rejeitada por bloqueio externo do
 * SQLite. O shell mostra o aviso e deixa o usuário atualizar quando quiser; o que já está carregado na tela NÃO é apagado (só a leitura
 * que falhou deixa de ser tratada como "sem dados"). Nenhuma escrita é repetida automaticamente.
 */
export const EVENTO_BANCO_OCUPADO = 'aureon:banco-ocupado'

let ocupado = false
const assinantes = new Set<() => void>()
const emitir = () => assinantes.forEach((a) => a())

export function marcarBancoOcupado(): void {
  if (ocupado) return
  ocupado = true
  emitir()
}

export function limparBancoOcupado(): void {
  if (!ocupado) return
  ocupado = false
  emitir()
}

export function useBancoOcupado(): boolean {
  return useSyncExternalStore(
    (aoMudar) => {
      assinantes.add(aoMudar)
      return () => assinantes.delete(aoMudar)
    },
    () => ocupado
  )
}

/** Liga o evento do preload ao estado e silencia a rejeição já tratada pelo aviso global (a tela que chamou continua recebendo o erro). */
export function instalarObservadorBancoOcupado(alvo: Window = window): () => void {
  const aoOcupar = () => marcarBancoOcupado()
  alvo.addEventListener(EVENTO_BANCO_OCUPADO, aoOcupar)
  return () => alvo.removeEventListener(EVENTO_BANCO_OCUPADO, aoOcupar)
}
