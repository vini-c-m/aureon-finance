// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

/**
 * O fundo da Home só pode usar as cores do tema do Aureon (lidas dos tokens), nunca uma cor fora da paleta (o roxo de uma biblioteca de efeitos qualquer, por exemplo)
 * e uma falha do componente (WebGL2/shader) não pode derrubar a Home: a camada some e o fundo original permanece.
 */
const props: Record<string, unknown>[] = []
let falhar = false
vi.mock('./RipasAnimadas', () => ({
  default: (p: Record<string, unknown>) => {
    if (falhar) throw new Error('webgl2 indisponível')
    props.push(p)
    return <div data-testid="ripas-mock" />
  }
}))
import { FundoRipas } from './FundoRipas'

describe('FundoRipas', () => {
  it('passa ao RipasAnimadas exclusivamente os tokens do tema (marca, marca forte, fundo), movimento lento', () => {
    document.documentElement.style.setProperty('--cor-marca', '#009966')
    document.documentElement.style.setProperty('--cor-marca-forte', '#4ad496')
    document.documentElement.style.setProperty('--cor-fundo', '#080e0b')
    render(<FundoRipas />)
    expect(props).toHaveLength(1) // uma única instância
    expect(props[0]).toMatchObject({ color: '#009966', glintColor: '#4ad496', backgroundColor: '#080e0b' })
    expect(JSON.stringify(props[0]).toLowerCase()).not.toContain('a855f7') // nenhuma cor fora do tema
    expect(Number(props[0]!['speed'])).toBeLessThanOrEqual(0.3)
    expect(screen.getByTestId('fundo-ripas')).toHaveAttribute('aria-hidden', 'true')
  })

  it('falha do componente não quebra a Home: o contêiner permanece vazio (fundo original)', () => {
    falhar = true
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(<FundoRipas />)
    expect(screen.getByTestId('fundo-ripas')).toBeEmptyDOMElement()
    erro.mockRestore()
  })
})
