import { useEffect, useState } from 'react'

/**
 * "Há PIN?" para a apresentação (faixa de Configurações e aviso). Só lê `privacidade.estado`, que já existia; nada aqui decide acesso — quem decide é o processo principal.
 * `null` = não lido ou indisponível: a tela não afirma nem que há, nem que não há.
 */
export const EVENTO_PIN_MUDOU = 'aureon:pin-mudou'
export const avisarPinMudou = (): void => { window.dispatchEvent(new Event(EVENTO_PIN_MUDOU)) }

export async function lerPinAtivo(): Promise<boolean | null> {
  try {
    const e = await window.aureon?.privacidade?.estado?.()
    return e && typeof e === 'object' && 'pinAtivo' in e && !e.indisponivel ? e.pinAtivo === true : null
  } catch {
    return null
  }
}

export function usePinAtivo(): boolean | null {
  const [ativo, setAtivo] = useState<boolean | null>(null)
  useEffect(() => {
    let vivo = true
    const ler = () => { void lerPinAtivo().then((v) => { if (vivo) setAtivo(v) }) }
    ler()
    window.addEventListener(EVENTO_PIN_MUDOU, ler)
    return () => {
      vivo = false
      window.removeEventListener(EVENTO_PIN_MUDOU, ler)
    }
  }, [])
  return ativo
}
