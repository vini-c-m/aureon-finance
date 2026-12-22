import { Component, useMemo } from 'react'
import type { ReactNode } from 'react'
import RipasAnimadas from './RipasAnimadas'
import './fundo-ripas.css'

/**
 * Fundo animado do aplicativo: UMA instância de RipasAnimadas, montada UMA vez no layout compartilhado (App.tsx), atrás de todo o conteúdo de todas as telas — a troca de tela não recria o canvas. Só apresentação.
 * Cores: nenhuma nova — lidas em tempo de execução dos tokens do tema (--cor-marca, --cor-marca-forte, --cor-fundo), de modo que o
 * efeito se adapta ao Aureon e nunca o contrário. Falha de desenho = camada some e o fundo original permanece.
 * O contêiner é decorativo: aria-hidden e pointer-events: none (cliques e rolagem nunca passam por ele; o componente escuta o ponteiro
 * pela janela). Movimento reduzido, aba oculta e limpeza ao desmontar são tratados pelo próprio componente.
 */
class LimiteDeFalha extends Component<{ children: ReactNode }, { falhou: boolean }> {
  state = { falhou: false }
  static getDerivedStateFromError() { return { falhou: true } }
  componentDidCatch() { /* sem log: nada sensível e o fallback é o fundo original */ }
  render() { return this.state.falhou ? null : this.props.children }
}

const token = (nome: string) => getComputedStyle(document.documentElement).getPropertyValue(nome).trim()

function Camada() {
  const cores = useMemo(() => ({ marca: token('--cor-marca'), brilho: token('--cor-marca-forte'), fundo: token('--cor-fundo') }), [])
  return (
    <RipasAnimadas
      color={cores.marca}
      glintColor={cores.brilho}
      backgroundColor={cores.fundo}
      speed={0.22}
      glint={0.2}
      cursorStrength={0.6}
      intro
    />
  )
}

export function FundoRipas() {
  return (
    <div className="fundo-ripas" data-testid="fundo-ripas" aria-hidden="true">
      <LimiteDeFalha>
        <Camada />
      </LimiteDeFalha>
    </div>
  )
}
