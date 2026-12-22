import { useState } from 'react'
import { lerPanorama, salvarPanorama, type CardPanorama } from './preferenciasPanorama'

export function usePreferenciasPanorama() {
  const [preferencia, setPreferencia] = useState(lerPanorama)
  return { ...preferencia, aplicar: (ids: readonly CardPanorama[]) => setPreferencia(salvarPanorama(ids)) }
}
