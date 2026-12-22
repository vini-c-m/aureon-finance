import { createContext, useContext, useState, type ReactNode, type Dispatch, type SetStateAction } from 'react'
import type { TelaLayout } from './catalogo'

interface ControleLayout {
  telaId: TelaLayout
  editando: boolean
  iniciarEdicao: () => void
}
const Registro = createContext<Dispatch<SetStateAction<ControleLayout | null>> | null>(null)
const Controle = createContext<ControleLayout | null>(null)
const Anuncio = createContext<(texto: string) => void>(() => undefined)

export function ContextoLayout({ children }: { children: ReactNode }) {
  const [controle, registrar] = useState<ControleLayout | null>(null)
  const [anuncio, anunciar] = useState('')
  return <Registro.Provider value={registrar}><Anuncio.Provider value={anunciar}><Controle.Provider value={controle}>
    {children}
    <div className="grade-cartoes__sr" role="status">{anuncio}</div>
  </Controle.Provider></Anuncio.Provider></Registro.Provider>
}

export const useRegistroLayout = () => useContext(Registro)
export const useAnuncioLayout = () => useContext(Anuncio)

export const useControleLayout = () => useContext(Controle)

export function BotaoPersonalizar({ tela }: { tela: TelaLayout }) {
  const controle = useContext(Controle)
  if (controle?.telaId !== tela) return null
  return <button type="button" className="botao-link" data-testid="personalizar-layout"
    aria-pressed={controle.editando} onClick={controle.iniciarEdicao}>Personalizar layout</button>
}
