import { describe, expect, it } from 'vitest'
import { identidadesEquivalentes, identificarAtivo } from '../../../app/domain/identidade-ativo.js'

describe('identidade-ativo — identificarAtivo (forte vs. nome livre por origemTipo)', () => {
  it('posicao-btg (código B3) produz identidade forte', () => {
    expect(identificarAtivo('AAAA3', 'posicao-btg')).toEqual({ tipo: 'forte', codigoNormalizado: 'aaaa3' })
  })

  it('posicao-btg-renda-fixa (código B3) também produz identidade forte', () => {
    expect(identificarAtivo('DEB-IRJS14', 'posicao-btg-renda-fixa')).toEqual({ tipo: 'forte', codigoNormalizado: 'deb-irjs14' })
  })

  it('posicao-xp (nome livre) produz identidade nomeLivre escopada por origemTipo', () => {
    expect(identificarAtivo('Nome X', 'posicao-xp')).toEqual({ tipo: 'nomeLivre', nomeNormalizado: 'nome x', origemTipo: 'posicao-xp' })
  })

  it('posicao-btg-fundos (nome livre) produz identidade nomeLivre escopada por origemTipo', () => {
    expect(identificarAtivo('Nome X', 'posicao-btg-fundos')).toEqual({ tipo: 'nomeLivre', nomeNormalizado: 'nome x', origemTipo: 'posicao-btg-fundos' })
  })

  it('posicao-ativos (nome livre) produz identidade nomeLivre escopada por origemTipo', () => {
    expect(identificarAtivo('Nome X', 'posicao-ativos')).toEqual({ tipo: 'nomeLivre', nomeNormalizado: 'nome x', origemTipo: 'posicao-ativos' })
  })

  it('remove o sufixo " (vendido)" via mesma normalização de resolverCategoriaAtivo', () => {
    expect(identificarAtivo('Nome X (vendido)', 'posicao-ativos')).toEqual({ tipo: 'nomeLivre', nomeNormalizado: 'nome x', origemTipo: 'posicao-ativos' })
  })

  it('S6 — nome INTEIRO de Ativos no formato de código B3 é o código (forte), igual ao BTG; o sufixo (vendido) não muda isso', () => {
    expect(identificarAtivo('GGRC11 (vendido)', 'posicao-ativos')).toEqual({ tipo: 'forte', codigoNormalizado: 'ggrc11' })
    expect(identificarAtivo('HGLG11', 'posicao-ativos')).toEqual(identificarAtivo('HGLG11', 'posicao-btg'))
    expect(identidadesEquivalentes(identificarAtivo('HGLG11', 'posicao-ativos'), identificarAtivo('hglg11', 'posicao-btg'))).toBe(true)
    expect(identidadesEquivalentes(identificarAtivo('HGLG11', 'posicao-ativos'), identificarAtivo('HGRE11', 'posicao-btg'))).toBe(false)
  })

  it('S6 — nunca reconhece código dentro de nome livre, nunca em outras fontes sem evidência, nem formato quase-código', () => {
    expect(identificarAtivo('Fundo HGLG11 Exemplo', 'posicao-ativos').tipo).toBe('nomeLivre')
    expect(identificarAtivo('HGLG11', 'posicao-xp').tipo).toBe('nomeLivre')
    expect(identificarAtivo('HGLG11', 'posicao-btg-fundos').tipo).toBe('nomeLivre')
    expect(identificarAtivo('LCA 93% CDI', 'posicao-ativos').tipo).toBe('nomeLivre')
    expect(identificarAtivo('ABC123', 'posicao-ativos').tipo).toBe('nomeLivre') // 3 letras
    expect(identificarAtivo('ABCDE1', 'posicao-ativos').tipo).toBe('nomeLivre') // 5 letras
    expect(identificarAtivo('ABCD123', 'posicao-ativos').tipo).toBe('nomeLivre') // 3 dígitos
  })

  it('S6 — regra aprendida ANTES da S6 (nome livre de Ativos no formato de código) continua sendo a regra do mesmo ativo; outro nome livre nunca', () => {
    const legada = { tipo: 'nomeLivre' as const, nomeNormalizado: 'hglg11', origemTipo: 'posicao-ativos' }
    expect(identidadesEquivalentes(identificarAtivo('HGLG11', 'posicao-btg'), legada)).toBe(true)
    expect(identidadesEquivalentes(legada, identificarAtivo('HGLG11', 'posicao-ativos'))).toBe(true)
    expect(identidadesEquivalentes(identificarAtivo('HGLG11', 'posicao-btg'), { ...legada, origemTipo: 'posicao-xp' })).toBe(false)
    expect(identidadesEquivalentes(identificarAtivo('HGLG11', 'posicao-btg'), { ...legada, nomeNormalizado: 'nome x' })).toBe(false)
  })
})

describe('identidade-ativo — identidadesEquivalentes (igualdade exata, nunca fuzzy)', () => {
  it('mesmo nome + mesma origem → equivalente', () => {
    const a = identificarAtivo('Nome X', 'posicao-xp')
    const b = identificarAtivo('nome x', 'posicao-xp')
    expect(identidadesEquivalentes(a, b)).toBe(true)
  })

  it('mesmo nome + origem diferente → NÃO equivalente (nome livre é escopado por origemTipo)', () => {
    const a = identificarAtivo('Nome X', 'posicao-xp')
    const b = identificarAtivo('Nome X', 'posicao-btg-fundos')
    expect(identidadesEquivalentes(a, b)).toBe(false)
  })

  it('identificador forte equivalente entre origemTipos diferentes → equivalente (compartilhado entre fontes)', () => {
    const a = identificarAtivo('AAAA3', 'posicao-btg')
    const b = identificarAtivo('AAAA3', 'posicao-btg-renda-fixa')
    expect(identidadesEquivalentes(a, b)).toBe(true)
  })

  it('identidade forte nunca é equivalente a identidade nome livre, mesmo com texto igual', () => {
    const a = identificarAtivo('AAAA3', 'posicao-btg')
    const b = identificarAtivo('AAAA3', 'posicao-xp')
    expect(identidadesEquivalentes(a, b)).toBe(false)
  })

  it('normalização de nome (trim/caixa) não cria equivalência entre origemTipos diferentes', () => {
    const a = identificarAtivo('  NOME X  ', 'posicao-xp')
    const b = identificarAtivo('nome x', 'posicao-btg-fundos')
    expect(identidadesEquivalentes(a, b)).toBe(false)
  })

  it('determinístico: duas chamadas com o mesmo insumo produzem exatamente o mesmo resultado', () => {
    const a1 = identificarAtivo('Nome X', 'posicao-xp')
    const a2 = identificarAtivo('Nome X', 'posicao-xp')
    expect(a1).toEqual(a2)
    expect(identidadesEquivalentes(a1, a2)).toBe(true)
  })
})
