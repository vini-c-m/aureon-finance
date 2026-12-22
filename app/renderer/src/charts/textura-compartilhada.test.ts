import { beforeEach, describe, expect, it } from 'vitest'
import { esquecerTexturaCompartilhadaParaTeste, liberarTexturaCompartilhadaAoDescartar, type RenderizadorDaCena } from './textura-compartilhada'

/** A textura global do three.js é descartada antes de cada renderer. A prova do vazamento corrigido é feita no aplicativo real. */
const ordem: string[] = []
const textura = { dispose: () => { ordem.push('textura') } }
const fisico = {}
const simples = {}
function renderizador(nome: string): RenderizadorDaCena {
  return {
    render: () => { ordem.push(`desenhar-${nome}`) },
    dispose: () => { ordem.push(`descartar-${nome}`) },
    properties: { get: (m: object) => (m === fisico ? { uniforms: { dfgLUT: { value: textura } } } : { uniforms: {} }) }
  }
}
const cena = (...materiais: unknown[]) => ({ traverse: (v: (o: { material?: unknown }) => void) => { for (const material of materiais) v({ material }) } }) as never

beforeEach(() => { ordem.length = 0; esquecerTexturaCompartilhadaParaTeste() })

describe('liberarTexturaCompartilhadaAoDescartar', () => {
  it('descarta a textura ANTES do renderer, e vale para o renderer seguinte sem procurar de novo', () => {
    const a = renderizador('a')
    liberarTexturaCompartilhadaAoDescartar(a)
    a.render(cena(undefined, simples, [simples, fisico]), undefined as never)
    a.dispose()
    expect(ordem).toEqual(['desenhar-a', 'textura', 'descartar-a'])
    ordem.length = 0
    const b = renderizador('b')
    liberarTexturaCompartilhadaAoDescartar(b)
    b.dispose() // nunca desenhou: a textura já é conhecida
    expect(ordem).toEqual(['textura', 'descartar-b'])
  })
  it('sem material físico não há o que liberar; uma falha na textura não impede o descarte', () => {
    const a = renderizador('a')
    liberarTexturaCompartilhadaAoDescartar(a)
    a.render(cena(simples), undefined as never)
    a.dispose()
    expect(ordem).toEqual(['desenhar-a', 'descartar-a'])
    ordem.length = 0
    const quebrada = { dispose: () => { throw new Error('x') } }
    const b: RenderizadorDaCena = { ...renderizador('b'), properties: { get: () => ({ uniforms: { dfgLUT: { value: quebrada } } }) } }
    liberarTexturaCompartilhadaAoDescartar(b)
    b.render(cena(fisico), undefined as never)
    expect(() => b.dispose()).toThrow()
    expect(ordem).toEqual(['desenhar-b', 'descartar-b'])
  })
  it('objeto que não é um renderer é ignorado', () => {
    const falso = { domElement: {} } as unknown as RenderizadorDaCena
    expect(() => liberarTexturaCompartilhadaAoDescartar(falso)).not.toThrow()
    expect(falso).toEqual({ domElement: {} })
  })
})
