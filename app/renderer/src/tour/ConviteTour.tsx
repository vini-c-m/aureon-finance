import { useEffect, useState } from 'react'
import { EVENTO_TOUR_VISTO, marcarTourVisto, tourJaVisto } from './preferencia'
import './tour.css'

/** Convite discreto na primeira abertura: uma linha dispensável, nunca um modal forçado. "Agora não" também conta como visto. */
export function ConviteTour({ aoComecar }: { aoComecar: () => void }) {
  const [visivel, setVisivel] = useState(() => !tourJaVisto())
  // O passeio pode terminar (ou ser pulado) enquanto o convite continua montado na Home: ele some assim que o passeio é marcado como visto.
  useEffect(() => {
    const aoVer = () => setVisivel(false)
    window.addEventListener(EVENTO_TOUR_VISTO, aoVer)
    return () => window.removeEventListener(EVENTO_TOUR_VISTO, aoVer)
  }, [])
  if (!visivel) return null
  return (
    <div className="tour-convite" data-testid="tour-convite" role="region" aria-label="Convite para o passeio">
      <span>
        <strong>Primeira vez por aqui?</strong> Um passeio de 2 minutos pelas telas — só leitura, nada é alterado.
      </span>
      <span className="tour-convite__acoes">
        <button type="button" className="botao-primario" data-testid="tour-convite-comecar" onClick={() => { setVisivel(false); aoComecar() }}>Começar</button>
        <button type="button" className="botao-secundario" data-testid="tour-convite-dispensar" onClick={() => { marcarTourVisto(); setVisivel(false) }}>Agora não</button>
      </span>
    </div>
  )
}
