import { describe, expect, it } from 'vitest'
import { AbaTaxonomiaInvestimentosNaoEncontradaError, extrairMapeamentoAtivos, extrairTaxonomiaPatrimonial } from '../../../../app/ingestion/taxonomia-investimentos/extrair.js'
import { construirBdiSintetico } from './fixtures.js'

describe('extrairTaxonomiaPatrimonial', () => {
  it('extrai pares (Categoria, Subcategoria) distintos por distinção das linhas reais', async () => {
    const bytes = await construirBdiSintetico([
      { codigoAtivo: 'AAAA3', ativo: 'AAAA3', tipo: 'Renda Variável', subTipo: 'Ações Brasil' },
      { codigoAtivo: 'BBBB4', ativo: 'BBBB4', tipo: 'Renda Variável', subTipo: 'Ações Brasil' }, // par repetido — deduplica
      { codigoAtivo: 'DEB-X', ativo: 'DEB X', tipo: 'Renda Fixa', subTipo: 'Inflação' }
    ])

    const taxonomia = await extrairTaxonomiaPatrimonial(bytes)

    expect(taxonomia).toHaveLength(2)
    expect(taxonomia).toContainEqual({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' })
    expect(taxonomia).toContainEqual({ categoria: 'Renda Fixa', subcategoria: 'Inflação' })
  })

  it('ignora linha sem Tipo OU sem Sub_tipo — nunca inventa o par', async () => {
    const bytes = await construirBdiSintetico([
      { codigoAtivo: 'X', ativo: 'X', tipo: '', subTipo: 'Ações Brasil' },
      { codigoAtivo: 'Y', ativo: 'Y', tipo: 'Renda Variável', subTipo: '' },
      { codigoAtivo: 'Z', ativo: 'Z', tipo: 'Renda Variável', subTipo: 'Ações Brasil' }
    ])

    const taxonomia = await extrairTaxonomiaPatrimonial(bytes)
    expect(taxonomia).toEqual([{ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])
  })

  it('preserva grafia exatamente como o usuário registrou — duas variantes de capitalização viram dois pares válidos distintos (evidência real: "Pós-Fixada"/"Pós-fixada")', async () => {
    const bytes = await construirBdiSintetico([
      { codigoAtivo: 'A', ativo: 'A', tipo: 'Renda Fixa', subTipo: 'Pós-Fixada' },
      { codigoAtivo: 'B', ativo: 'B', tipo: 'Renda Fixa', subTipo: 'Pós-fixada' }
    ])

    const taxonomia = await extrairTaxonomiaPatrimonial(bytes)
    expect(taxonomia).toHaveLength(2)
    expect(taxonomia).toContainEqual({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' })
    expect(taxonomia).toContainEqual({ categoria: 'Renda Fixa', subcategoria: 'Pós-fixada' })
  })

  it('mesma Subcategoria sob Categorias diferentes vira dois pares independentes (evidência real: "Fundo de Previdência" existe sob Renda Fixa E Renda Variável)', async () => {
    const bytes = await construirBdiSintetico([
      { codigoAtivo: 'A', ativo: 'A', tipo: 'Renda Fixa', subTipo: 'Fundo de Previdência' },
      { codigoAtivo: 'B', ativo: 'B', tipo: 'Renda Variável', subTipo: 'Fundo de Previdência' }
    ])

    const taxonomia = await extrairTaxonomiaPatrimonial(bytes)
    expect(taxonomia).toHaveLength(2)
  })

  it('rejeita arquivo sem a aba esperada em vez de extrair "melhor esforço"', async () => {
    const bytes = await construirBdiSintetico([], { omitirAba: true })
    await expect(extrairTaxonomiaPatrimonial(bytes)).rejects.toBeInstanceOf(AbaTaxonomiaInvestimentosNaoEncontradaError)
  })

  it('determinístico: duas execuções produzem exatamente o mesmo resultado', async () => {
    const bytes = await construirBdiSintetico([{ codigoAtivo: 'A', ativo: 'A', tipo: 'Renda Fixa', subTipo: 'Inflação' }])
    const a = await extrairTaxonomiaPatrimonial(bytes)
    const b = await extrairTaxonomiaPatrimonial(bytes)
    expect(a).toEqual(b)
  })
})

describe('extrairMapeamentoAtivos', () => {
  it('emite duas entradas por linha (Código Ativo e nome), mesmo alvo Categoria/Subcategoria', async () => {
    const bytes = await construirBdiSintetico([{ codigoAtivo: 'DEB-IRJS14', ativo: 'DEB IGUA IPCA + 8,20%', tipo: 'Renda Fixa', subTipo: 'Inflação' }])

    const entradas = await extrairMapeamentoAtivos(bytes)

    expect(entradas).toHaveLength(2)
    expect(entradas).toContainEqual({ palavraChave: 'DEB-IRJS14', categoria: 'Renda Fixa', subcategoria: 'Inflação' })
    expect(entradas).toContainEqual({ palavraChave: 'DEB IGUA IPCA + 8,20%', categoria: 'Renda Fixa', subcategoria: 'Inflação' })
  })

  it('emite só a entrada de nome quando Código Ativo está ausente (evidência real: célula vazia para alguns fundos)', async () => {
    const bytes = await construirBdiSintetico([{ codigoAtivo: '', ativo: 'Fundo Sem Código', tipo: 'Renda Fixa', subTipo: 'Pós-Fixada' }])

    const entradas = await extrairMapeamentoAtivos(bytes)
    expect(entradas).toEqual([{ palavraChave: 'Fundo Sem Código', categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }])
  })

  it('mesmo Código Ativo repetido em linhas de titulares diferentes (titulares A e B) produz entradas idênticas — nunca conflito (mesma taxonomia, nunca valor)', async () => {
    const bytes = await construirBdiSintetico([
      { codigoAtivo: 'DEB-IRJS14', ativo: 'DEB IGUA IPCA + 8,20%', tipo: 'Renda Fixa', subTipo: 'Inflação' },
      { codigoAtivo: 'DEB-IRJS14', ativo: 'DEB IGUA IPCA + 8,20%', tipo: 'Renda Fixa', subTipo: 'Inflação' }
    ])

    const entradas = await extrairMapeamentoAtivos(bytes)
    // 4 entradas brutas (2 linhas x 2 chaves) — deduplicação de linhas idênticas é responsabilidade
    // da reconciliação (reconciliarRegras), nunca desta extração.
    expect(entradas).toHaveLength(4)
    expect(new Set(entradas.map((e) => `${e.palavraChave}|${e.categoria}|${e.subcategoria}`)).size).toBe(2)
  })

  it('ignora linha sem Tipo OU sem Sub_tipo', async () => {
    const bytes = await construirBdiSintetico([{ codigoAtivo: 'X', ativo: 'X', tipo: '', subTipo: '' }])
    const entradas = await extrairMapeamentoAtivos(bytes)
    expect(entradas).toEqual([])
  })

  it('rejeita arquivo sem a aba esperada', async () => {
    const bytes = await construirBdiSintetico([], { omitirAba: true })
    await expect(extrairMapeamentoAtivos(bytes)).rejects.toBeInstanceOf(AbaTaxonomiaInvestimentosNaoEncontradaError)
  })
})
