/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * As barras de filtros e buscas de Movimentações e da Carteira rolam com o conteúdo: presas no topo, elas encobriam a lista e os resultados filtrados
 * (sobretudo em 1366×768). O jsdom não faz layout, então a garantia aqui é sobre as próprias regras de estilo.
 */
const FOLHAS = ['despesas/despesas-ux.css', 'movimentacoes/despesas.css', 'patrimonio/patrimonio.css', 'legibilidade.css']

const regrasDasBarras = FOLHAS.flatMap((folha) =>
  readFileSync(join(__dirname, folha), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .filter((regra) => /\.(desp|pat)-recorte(?![\w-]*__)/.test(regra.split('{')[0] ?? ''))
    .map((regra) => `${folha}: ${regra.trim()}`)
)

describe('barras de filtros durante a rolagem', () => {
  it('as regras das duas barras existem', () => {
    expect(regrasDasBarras.some((r) => r.includes('.desp-recorte--barra'))).toBe(true)
    expect(regrasDasBarras.some((r) => r.includes('.pat-recorte--barra'))).toBe(true)
  })

  it('nenhuma delas é fixa', () => {
    expect(regrasDasBarras.filter((r) => /position\s*:\s*(sticky|fixed)/.test(r))).toEqual([])
  })
})

describe('texto escolhido nos seletores dos filtros', () => {
  const regras = ['despesas/despesas-ux.css', 'patrimonio/patrimonio.css']
    .map((folha) => readFileSync(join(__dirname, folha), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n')
    .split('}')
    .filter((regra) => /(\.desp-recorte__controles|\.pat-filtro)\s+select/.test(regra.split('{')[0] ?? ''))

  it('o campo cresce com o texto escolhido, sem largura fixa nem teto em rem que o corte', () => {
    for (const seletor of ['.desp-recorte__controles select', '.pat-filtro select']) {
      expect(regras.some((r) => r.includes(seletor) && /field-sizing\s*:\s*content/.test(r))).toBe(true)
    }
    expect(regras.filter((r) => /(?<![\w-])(max-)?width\s*:\s*[\d.]+rem/.test(r))).toEqual([])
  })
})
