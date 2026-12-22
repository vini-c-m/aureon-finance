import { describe, expect, it } from 'vitest'
import { chaveEquivalente, criarUnificador, mesmoRotulo, normalizarGrafia, rotulosDistintos } from '../../../app/domain/grafias-equivalentes.js'

/** "Pós-Fixada"/"Pós-fixada" são a mesma subcategoria escrita de dois jeitos (a própria planilha do usuário usa os dois). Só APRESENTAÇÃO: nenhum dado gravado muda. */
describe('grafias equivalentes — só maiúsculas, acentos e espaços', () => {
  it('normaliza caixa, acento e espaço; não funde nomes diferentes', () => {
    expect(normalizarGrafia('Pós-Fixada')).toBe(normalizarGrafia('  pós-fixada '))
    expect(normalizarGrafia('Pós-Fixada')).toBe(normalizarGrafia('Pos-fixada'))
    expect(normalizarGrafia('Pré-Fixada')).not.toBe(normalizarGrafia('Pós-Fixada'))
    expect(chaveEquivalente('Renda Fixa', 'Pós-Fixada')).toBe(chaveEquivalente('Renda Fixa', 'Pós-fixada'))
    expect(chaveEquivalente('Renda Fixa', 'Pós-Fixada')).not.toBe(chaveEquivalente('Renda Variável', 'Pós-Fixada')) // dentro da MESMA categoria
    expect(chaveEquivalente(null, null)).not.toBe(chaveEquivalente('Renda Fixa', null)) // sem classificação nunca se funde
  })
  it('rótulo preferido: a grafia mais usada; empate pela ordem do alfabeto (estável)', () => {
    const itens = [...Array(15).fill({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }), ...Array(5).fill({ categoria: 'Renda Fixa', subcategoria: 'Pós-fixada' })]
    const un = criarUnificador(itens)
    expect(un('Renda Fixa', 'Pós-fixada')).toEqual({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' })
    expect(un('Renda Fixa', 'Pós-Fixada')).toEqual({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' })
    const empate = criarUnificador([{ categoria: 'Renda Fixa', subcategoria: 'Pós-fixada' }, { categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }])
    expect(empate('Renda Fixa', 'Pós-fixada')).toEqual({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' })
  })
  it('o que não tem grafia equivalente volta como veio; sem classificação continua sem classificação', () => {
    const un = criarUnificador([{ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])
    expect(un('Renda Variável', 'Ações Brasil')).toEqual({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' })
    expect(un(null, null)).toEqual({ categoria: null, subcategoria: null })
    expect(un('Outra', 'Desconhecida')).toEqual({ categoria: 'Outra', subcategoria: 'Desconhecida' })
  })
})

describe('rótulos de categoria na Carteira (filtro e lista de opções)', () => {
  it('mesmoRotulo: o filtro casa as duas grafias do mesmo rótulo e não casa rótulos diferentes', () => {
    expect(mesmoRotulo('Renda Fixa · Pós-Fixada', 'Renda Fixa · Pós-fixada')).toBe(true)
    expect(mesmoRotulo('Renda Fixa · Pós-Fixada', 'Renda Fixa · Pré-Fixada')).toBe(false)
    expect(mesmoRotulo('Renda Fixa · Pós-Fixada', 'Renda Variável · Pós-Fixada')).toBe(false)
  })
  it('rotulosDistintos: uma opção por rótulo equivalente, com a grafia mais usada, em ordem alfabética', () => {
    const rotulos = [...Array(3).fill('Renda Fixa · Pós-Fixada'), 'Renda Fixa · Pós-fixada', ...Array(2).fill('Renda Fixa · Pré-Fixada'), 'Renda Variável · Ações Brasil']
    expect(rotulosDistintos(rotulos)).toEqual(['Renda Fixa · Pós-Fixada', 'Renda Fixa · Pré-Fixada', 'Renda Variável · Ações Brasil'])
    expect(rotulosDistintos([])).toEqual([])
  })
})
