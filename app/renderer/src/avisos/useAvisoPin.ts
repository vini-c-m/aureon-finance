import { useCallback, useEffect, useState } from 'react'
import { EVENTO_PIN_MUDOU, lerPinAtivo } from '../configuracoes/pin-estado'

/**
 * Aviso para cadastrar o PIN: só quando se SABE que não há PIN, depois de a interface carregar, e uma vez por execução do aplicativo. Quem conta a execução é o
 * processo principal (`app.consumirAvisoPin()`, como as boas-vindas): recarregar, navegar ou minimizar não é uma execução nova, e nada é gravado em disco.
 * Só apresentação: não cria, não altera e não lê o PIN.
 */
export const ESPERA_AVISO_PIN_MS = 2_500

/** Já se decidiu nesta carga da página (o StrictMode executa efeitos duas vezes; navegar remonta componentes). */
let decidido = false
export function reiniciarAvisoPinParaTeste(): void {
  decidido = false
}

/** `pronto`: interface desbloqueada e montada, sem o Tour aberto. */
export function useAvisoPin(pronto: boolean): { aberto: boolean; dispensar: () => void } {
  const [aberto, setAberto] = useState(false)
  useEffect(() => {
    if (!pronto || decidido) return undefined
    let vivo = true
    const t = setTimeout(() => {
      void (async () => {
        const consumir = window.aureon?.app?.consumirAvisoPin
        if (typeof consumir !== 'function') return
        const ativo = await lerPinAtivo()
        if (!vivo || decidido) return
        decidido = true
        if (ativo !== false) return // há PIN, ou não se sabe: nada é oferecido nesta execução
        const primeira = await Promise.resolve(consumir()).then((v) => v === true, () => false)
        if (primeira) setAberto(true)
      })()
    }, ESPERA_AVISO_PIN_MS)
    return () => {
      vivo = false
      clearTimeout(t)
    }
  }, [pronto])
  useEffect(() => {
    if (!aberto) return undefined
    const conferir = () => { void lerPinAtivo().then((ativo) => { if (ativo === true) setAberto(false) }) }
    window.addEventListener(EVENTO_PIN_MUDOU, conferir)
    return () => window.removeEventListener(EVENTO_PIN_MUDOU, conferir)
  }, [aberto])
  const dispensar = useCallback(() => setAberto(false), [])
  return { aberto, dispensar }
}
