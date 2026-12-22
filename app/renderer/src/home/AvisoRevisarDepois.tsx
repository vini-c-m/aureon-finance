import { useEffect, useState } from 'react'

/**
 * Aviso discreto de "Revisar depois": decisões que a pessoa adiou continuam pendentes (nada foi resolvido nem alterou total algum). O aviso
 * aparece UMA vez por sessão do aplicativo — o estado vive na memória do renderer, então reiniciar o app o mostra de novo, mas navegar entre telas, não.
 * Dá acesso direto às pendências; fechar o aviso não retoma nem resolve nada.
 */
let jaAvisouNestaSessao = false
/** Só para testes: simula uma nova sessão do aplicativo. */
export function reiniciarAvisoRevisarDepoisParaTeste() {
  jaAvisouNestaSessao = false
}

export function AvisoRevisarDepois({ onAbrirPendencias }: { onAbrirPendencias: () => void }) {
  const [ativas, setAtivas] = useState(0)
  const [visivel, setVisivel] = useState(false)

  useEffect(() => {
    if (jaAvisouNestaSessao) return
    let cancelado = false
    void Promise.resolve(window.aureon.pendenciasAdiadas?.resumo())
      .then((resumo) => {
        if (cancelado || !resumo || resumo.ativas <= 0 || jaAvisouNestaSessao) return
        jaAvisouNestaSessao = true
        setAtivas(resumo.ativas)
        setVisivel(true)
      })
      .catch(() => undefined)
    return () => {
      cancelado = true
    }
  }, [])

  if (!visivel) return null
  return (
    <p className="home__nota home3__revisar-depois" role="status" data-testid="home-revisar-depois">
      Você deixou {ativas} {ativas === 1 ? 'decisão' : 'decisões'} para revisar depois.{' '}
      <button type="button" className="botao-link" data-testid="home-revisar-depois-abrir" onClick={onAbrirPendencias}>
        Revisar agora
      </button>{' '}
      <button type="button" className="botao-link" data-testid="home-revisar-depois-fechar" onClick={() => setVisivel(false)}>
        Dispensar
      </button>
    </p>
  )
}
