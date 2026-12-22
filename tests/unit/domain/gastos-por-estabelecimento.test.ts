import { describe, expect, it } from 'vitest'
import { agruparPorEstabelecimento, chaveDoEstabelecimento } from '../../../app/domain/gastos-por-estabelecimento'

/** Agrupamento determinístico por estabelecimento — só leitura; nomes diferentes nunca são unidos por semelhança. */
describe('chaveDoEstabelecimento', () => {
  it('ignora caixa, acento, data, parcela, número longo e pontuação', () => {
    expect(chaveDoEstabelecimento('MERCADO  São João 03/12')).toBe('mercado sao joao')
    expect(chaveDoEstabelecimento('Mercado Sao Joao - 15/02/2026')).toBe('mercado sao joao')
    expect(chaveDoEstabelecimento('PAG*MERCADO SAO JOAO 123456789')).toBe('pag mercado sao joao')
    expect(chaveDoEstabelecimento('LOJA X PARC 2/6')).toBe('loja x')
  })

  it('nomes diferentes continuam diferentes (sem semelhança)', () => {
    expect(chaveDoEstabelecimento('Padaria Central')).not.toBe(chaveDoEstabelecimento('Padaria Centro'))
  })

  it('sem texto legível vira vazio', () => {
    expect(chaveDoEstabelecimento('12345678 03/12')).toBe('')
  })
})

describe('agruparPorEstabelecimento', () => {
  const g = (descricao: string, centavos: number) => ({ descricao, centavos })

  it('soma por estabelecimento, ordena por valor e exibe a grafia mais frequente', () => {
    const r = agruparPorEstabelecimento([g('Mercado Sao Joao 01/03', 1000), g('MERCADO SAO JOAO', 2000), g('Mercado Sao Joao 02/03', 500), g('Cinema', 9000)])
    expect(r.itens.map((i) => [i.nome, i.quantidade, i.centavos])).toEqual([
      ['Cinema', 1, 9000],
      ['Mercado Sao Joao', 3, 3500]
    ])
    expect(r.outros).toBeNull()
  })

  it('top N + "outros" fecha o total e conta os estabelecimentos restantes', () => {
    const itens = Array.from({ length: 13 }, (_, i) => g(`Loja ${String.fromCharCode(65 + i)}`, (13 - i) * 100))
    const r = agruparPorEstabelecimento(itens, 10)
    expect(r.itens).toHaveLength(10)
    expect(r.outros).toEqual({ quantidade: 3, centavos: 100 + 200 + 300, estabelecimentos: 3 })
    const total = r.itens.reduce((s, i) => s + i.centavos, 0) + r.outros!.centavos
    expect(total).toBe(itens.reduce((s, i) => s + i.centavos, 0))
  })

  it('descrição ilegível não some: entra em "Sem nome legível"', () => {
    const r = agruparPorEstabelecimento([g('12345678', 700), g('Padaria', 300)])
    expect(r.itens.map((i) => i.nome)).toEqual(['Sem nome legível', 'Padaria'])
  })

  it('desempate determinístico: valor igual ordena por quantidade e depois por nome', () => {
    const r = agruparPorEstabelecimento([g('B', 100), g('A', 100)])
    expect(r.itens.map((i) => i.nome)).toEqual(['A', 'B'])
  })

  it('lista vazia: nada e sem "outros"', () => {
    expect(agruparPorEstabelecimento([])).toEqual({ itens: [], outros: null })
  })
})
