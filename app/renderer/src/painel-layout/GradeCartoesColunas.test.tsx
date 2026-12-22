// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GradeCartoes } from './GradeCartoes'
import type { Catalogo } from './catalogo'

// As colunas não podem ser fixadas pela altura provisória de um card que ainda está carregando.
const def = (id: string, prioridade: number) => ({ id, rotulo: id, minPx: 340, prioridade, alturaEstimada: 100, spanPadrao: { F3: 1 }, redimensionavel: true })
const catalogo: Catalogo = { telaId: 'home/visao-geral', colunasPorFaixa: { F3: 2 }, cartoes: [def('a', 10), def('b', 20), def('c', 30), def('d', 40)] }

let observadores: Array<{ callback: ResizeObserverCallback; alvos: Element[] }> = []

beforeEach(() => {
  observadores = []
  vi.stubGlobal('ResizeObserver', class {
    alvos: Element[] = []
    constructor(public callback: ResizeObserverCallback) { observadores.push(this) }
    observe(alvo: Element) { this.alvos.push(alvo) }
    disconnect() { this.alvos = [] }
  })
})
afterEach(() => vi.unstubAllGlobals())

const esperar = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

async function medir(alturas: Record<string, number>) {
  await act(async () => {
    for (const o of observadores) {
      const entradas = o.alvos.map((alvo) => {
        const id = (alvo as HTMLElement).dataset.medida
        return id
          ? ({ target: alvo, borderBoxSize: [{ blockSize: alturas[id] }], contentRect: { height: alturas[id] } } as unknown as ResizeObserverEntry)
          : ({ target: alvo, contentRect: { width: 1130 } } as unknown as ResizeObserverEntry)
      })
      if (entradas.length) o.callback(entradas, o as unknown as ResizeObserver)
    }
    await new Promise((r) => setTimeout(r, 40))
  })
}

const coluna = (id: string) => document.querySelector(`[data-cartao="${id}"]`)!.getAttribute('data-coluna')

function montar(carregando: string[] = []) {
  const cartao = (id: string) => (
    <section>
      <button type="button">abrir {id}</button>
      <p>{carregando.includes(id) ? 'Carregando…' : `conteúdo ${id}`}</p>
    </section>
  )
  return render(<GradeCartoes catalogo={catalogo} cartoes={{ a: cartao('a'), b: cartao('b'), c: cartao('c'), d: cartao('d') }} />)
}

// c ainda carregando (100 px): d vai para a coluna 1. Com c pronto (600 px), d tem de ir para a coluna 0.
const PROVISORIAS = { a: 500, b: 200, c: 100, d: 300 }
const PRONTAS = { a: 500, b: 200, c: 600, d: 300 }

it('reorganiza quando o conteúdo chega bem depois (mais de 300 ms) e ninguém interagiu', async () => {
  montar(['c'])
  await medir(PROVISORIAS)
  expect(coluna('d')).toBe('1')
  await esperar(450)
  await medir(PRONTAS)
  expect(coluna('d')).toBe('0')
})

it('clique precoce em área sem controle não fixa as alturas provisórias', async () => {
  montar(['c'])
  await medir(PROVISORIAS)
  fireEvent.pointerDown(screen.getByText('conteúdo a'))
  await medir(PRONTAS)
  expect(coluna('d')).toBe('0')
})

it('clique precoce num controle do próprio card que está carregando também não fixa', async () => {
  montar(['c'])
  await medir(PROVISORIAS)
  fireEvent.pointerDown(screen.getByRole('button', { name: 'abrir c' }))
  await medir(PRONTAS)
  expect(coluna('d')).toBe('0')
})

it('clique precoce num controle de outro card não impede a reorganização quando o conteúdo chega', async () => {
  montar(['c'])
  await medir(PROVISORIAS)
  fireEvent.keyDown(screen.getByRole('button', { name: 'abrir a' }), { key: 'Enter' })
  await medir(PRONTAS)
  expect(coluna('d')).toBe('0')
})

it('expandir um card pronto pelo seu próprio controle não faz os outros pularem de coluna', async () => {
  montar()
  await medir({ a: 300, b: 200, c: 100, d: 100 })
  expect([coluna('c'), coluna('d')]).toEqual(['1', '0'])
  await esperar(450)
  fireEvent.pointerDown(screen.getByRole('button', { name: 'abrir b' }))
  await medir({ a: 300, b: 900, c: 100, d: 100 })
  expect([coluna('c'), coluna('d')]).toEqual(['1', '0'])
})

it('depois da interação, uma mudança pequena em outro card não move ninguém', async () => {
  montar()
  await medir({ a: 300, b: 280, c: 100, d: 100 })
  const antes = ['a', 'b', 'c', 'd'].map(coluna)
  await esperar(450)
  fireEvent.pointerDown(screen.getByRole('button', { name: 'abrir a' }))
  await medir({ a: 300, b: 320, c: 100, d: 100 })
  expect(['a', 'b', 'c', 'd'].map(coluna)).toEqual(antes)
})

it('depois de expandir um card, uma mudança mínima em outro não faz os cards pularem', async () => {
  montar()
  await medir({ a: 300, b: 200, c: 100, d: 100 })
  fireEvent.pointerDown(screen.getByRole('button', { name: 'abrir b' }))
  await medir({ a: 300, b: 900, c: 100, d: 100 })
  await medir({ a: 308, b: 900, c: 100, d: 100 })
  expect([coluna('c'), coluna('d')]).toEqual(['1', '0'])
})
