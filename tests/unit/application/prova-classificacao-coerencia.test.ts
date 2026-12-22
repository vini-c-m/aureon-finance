import { describe, expect, it } from 'vitest'
import { categoriaCoerenteComClasse } from '../../../app/application/prova-classificacao-patrimonial.js'

/**
 * Coerência entre a classe PROVADA pelos documentos e a categoria aplicada (só leitura, painel da Carteira). FII tem dois nomes legítimos para a mesma subcategoria: o da taxonomia
 * do usuário (singular) e o da taxonomia padrão do produto (plural, gravado pela D2 sem base ativa). Todo o resto continua incoerente como antes.
 */
const SEM_PAR = new Map()
const rv = (subcategoria: string | null) => ({ categoria: 'Renda Variável', subcategoria })

describe('categoriaCoerenteComClasse', () => {
  it('FII: o nome do usuário e o nome padrão do produto são a mesma subcategoria', () => {
    expect(categoriaCoerenteComClasse('fii', rv('Fundo Imobiliário'), SEM_PAR)).toBe(true)
    expect(categoriaCoerenteComClasse('fii', rv('Fundos Imobiliários'), SEM_PAR)).toBe(true)
  })
  it('FII em outra subcategoria (ou sem ela) continua incoerente', () => {
    for (const s of ['Ações Brasil', 'Fundo de Ações', 'Fundos', 'Imobiliário', null]) expect(categoriaCoerenteComClasse('fii', rv(s), SEM_PAR), String(s)).toBe(false)
  })
  it('o plural só vale para FII: as demais classes não ganham sinônimo', () => {
    expect(categoriaCoerenteComClasse('alternativo', { categoria: 'Alternativos', subcategoria: 'Outros ativos' }, SEM_PAR)).toBe(false)
    expect(categoriaCoerenteComClasse('previdencia', { categoria: 'Renda Fixa', subcategoria: 'Previdência' }, SEM_PAR)).toBe(false)
  })
  it('classe estrutural sem par na base instalada: nada a comparar', () => {
    expect(categoriaCoerenteComClasse('acao-brasil', rv('Ações Brasil'), SEM_PAR)).toBeNull()
  })
})
