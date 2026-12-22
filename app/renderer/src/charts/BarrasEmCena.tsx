import { Component, lazy, Suspense, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { webglDisponivel } from './webgl3d'

// As barras 3D (three.js + R3F) são um chunk à parte: só são baixadas/avaliadas quando um gráfico 3D realmente aparece.
const Barras3D = lazy(() => import('./Barras3D'))

/** Falha de renderização do 3D (shader, contexto perdido, chunk): cai para as barras 2D originais, sem perder nenhuma funcionalidade. */
class Limite3D extends Component<{ aoFalhar: () => void; children: ReactNode }, { falhou: boolean }> {
  state = { falhou: false }
  static getDerivedStateFromError() { return { falhou: true } }
  componentDidCatch(erro: Error) {
    console.warn('[aureon] gráfico 3D indisponível, usando o 2D:', erro?.message) // diagnóstico não sensível; o 2D mantém tudo
    this.props.aoFalhar()
  }
  render() { return this.state.falhou ? null : this.props.children }
}

/**
 * Decide entre barras 3D e o 2D original: 3D só com WebGL2 disponível, sem falha anterior e com algo a desenhar. Quem usa desenha as barras
 * 2D quando `usar3d` é falso (mesmos dados, mesmas interações), e `<BarrasEmCena>` quando é verdadeiro.
 */
export function useBarras3D(habilitado: boolean) {
  const [falhou, setFalhou] = useState(false)
  return { usar3d: habilitado && !falhou && webglDisponivel(), falhar: () => setFalhou(true) }
}

export function BarrasEmCena(props: ComponentProps<typeof Barras3D>) {
  return (
    <Limite3D aoFalhar={props.aoFalhar}>
      <Suspense fallback={null}>
        <Barras3D {...props} />
      </Suspense>
    </Limite3D>
  )
}
