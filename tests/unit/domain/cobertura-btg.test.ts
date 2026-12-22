import { describe, expect, it } from 'vitest'
import { calcularCoberturaBtg, fonteDeLeituraDoMercado, naturezaDoMercado } from '../../../app/domain/cobertura-btg.js'

const LIDO_ZERO = { 'renda-variavel': 0, 'renda-fixa': 0, fundos: 0, previdencia: 0, derivativos: 0, transito: 0, 'conta-corrente': 0 }

describe('cobertura BTG — Sumário declarado × lido', () => {
  it('mapeia os mercados que o Aureon lê; mercado desconhecido não tem leitura', () => {
    expect(fonteDeLeituraDoMercado('Renda Variável')).toBe('renda-variavel')
    expect(fonteDeLeituraDoMercado('Renda Fixa')).toBe('renda-fixa')
    expect(fonteDeLeituraDoMercado('Fundos de Investimento')).toBe('fundos')
    expect(fonteDeLeituraDoMercado('Previdência')).toBe('previdencia')
    expect(fonteDeLeituraDoMercado('Derivativos')).toBe('derivativos')
    expect(fonteDeLeituraDoMercado('Valores em Trânsito')).toBe('transito')
    expect(fonteDeLeituraDoMercado('Conta Corrente')).toBe('conta-corrente')
    expect(fonteDeLeituraDoMercado('Mercado Novo')).toBeNull()
  })

  it('mercado sem leitura é "não lido" (lido null, nunca 0)', () => {
    const c = calcularCoberturaBtg(
      [
        { mercado: 'Renda Fixa', saldoBrutoCentavos: 4_696_060 },
        { mercado: 'Previdência', saldoBrutoCentavos: 11_502_667 },
        { mercado: 'Mercado Novo', saldoBrutoCentavos: 278_306 }
      ],
      { ...LIDO_ZERO, 'renda-fixa': 4_696_060 }
    )
    // Previdência tem leitura, mas `previdencia: 0` na fixture = capacidade processada sem registros: parcial com a diferença declarada, nunca "completo" por omissão.
    expect(c.itens.map((i) => [i.mercado, i.situacao, i.lidoCentavos])).toEqual([
      ['Renda Fixa', 'lido-completo', 4_696_060],
      ['Previdência', 'lido-parcial', 0],
      ['Mercado Novo', 'nao-lido', null]
    ])
    expect(c.totalDeclaradoCentavos).toBe(4_696_060 + 11_502_667 + 278_306)
    expect(c.totalLidoCentavos).toBe(4_696_060)
    expect(c.consolidavel).toBe(false)
  })

  it('diferença dentro de R$ 0,05 é arredondamento (completo); acima disso é parcial e a diferença é declarada', () => {
    const base = [{ mercado: 'Renda Variável', saldoBrutoCentavos: 29_176_211 }]
    expect(calcularCoberturaBtg(base, { ...LIDO_ZERO, 'renda-variavel': 29_176_208 }).itens[0]!.situacao).toBe('lido-completo')
    const parcial = calcularCoberturaBtg(base, { ...LIDO_ZERO, 'renda-variavel': 29_176_100 }).itens[0]!
    expect(parcial.situacao).toBe('lido-parcial')
    expect(parcial.diferencaCentavos).toBe(111)
  })

  it('só é consolidável quando TODOS os mercados declarados foram lidos', () => {
    const c = calcularCoberturaBtg([{ mercado: 'Renda Fixa', saldoBrutoCentavos: 1000 }, { mercado: 'Fundos de Investimento', saldoBrutoCentavos: 2000 }], { ...LIDO_ZERO, 'renda-fixa': 1000, fundos: 2000 })
    expect(c.consolidavel).toBe(true)
    expect(c.percentualLido).toBe(100)
    expect(calcularCoberturaBtg([], LIDO_ZERO).consolidavel).toBe(false)
  })

  it('Previdência: Σ dos planos igual ao Sumário (até R$ 0,05) é leitura completa; diferença maior é declarada', () => {
    const base = [{ mercado: 'Previdência', saldoBrutoCentavos: 11_502_667 }]
    expect(calcularCoberturaBtg(base, { ...LIDO_ZERO, previdencia: 11_502_667 }).consolidavel).toBe(true)
    const parcial = calcularCoberturaBtg(base, { ...LIDO_ZERO, previdencia: 11_000_000 }).itens[0]!
    expect(parcial.situacao).toBe('lido-parcial')
    expect(parcial.diferencaCentavos).toBe(502_667)
  })

  it('capacidade nunca processada (lido null) é "não lido", não "lido 0"', () => {
    const c = calcularCoberturaBtg([{ mercado: 'Previdência', saldoBrutoCentavos: 11_502_667 }], { ...LIDO_ZERO, previdencia: null })
    expect(c.itens[0]).toMatchObject({ situacao: 'nao-lido', lidoCentavos: null, diferencaCentavos: null })
    expect(c.totalLidoCentavos).toBe(0)
  })

  it('o percentual lido é sobre módulos: derivativo negativo não pode levar a leitura acima de 100%', () => {
    const c = calcularCoberturaBtg(
      [
        { mercado: 'Renda Variável', saldoBrutoCentavos: 1_000_000 },
        { mercado: 'Derivativos', saldoBrutoCentavos: -250_000 }
      ],
      { ...LIDO_ZERO, 'renda-variavel': 1_000_000 }
    )
    expect(c.percentualLido).toBe(80) // 1.000.000 / (1.000.000 + 250.000); o total líquido (750.000) daria 133%
    expect(c.consolidavel).toBe(false)
  })

  it('Derivativos: o valor lido leva o sinal do documento e fecha com o Sumário; sem opções lidas é parcial, e capacidade nunca processada é "não lido"', () => {
    const base = [{ mercado: 'Derivativos', saldoBrutoCentavos: -2_758_189 }]
    expect(calcularCoberturaBtg(base, { ...LIDO_ZERO, derivativos: -2_758_189 }).consolidavel).toBe(true)
    // sinal trocado NÃO fecha: a conferência é do valor com sinal, não do módulo
    expect(calcularCoberturaBtg(base, { ...LIDO_ZERO, derivativos: 2_758_189 }).itens[0]!.situacao).toBe('lido-parcial')
    expect(calcularCoberturaBtg(base, { ...LIDO_ZERO, derivativos: null }).itens[0]).toMatchObject({ situacao: 'nao-lido', lidoCentavos: null })
  })

  it('natureza de cada mercado é dita pela regra estrutural, nunca pelo valor', () => {
    expect(naturezaDoMercado('Renda Variável')).toBe('posicao')
    expect(naturezaDoMercado('Previdência')).toBe('posicao')
    expect(naturezaDoMercado('Derivativos')).toBe('posicao')
    expect(naturezaDoMercado('Valores em Trânsito')).toBe('fluxo-a-liquidar')
    expect(naturezaDoMercado('Conta Corrente')).toBe('saldo')
    expect(naturezaDoMercado('Mercado Novo')).toBeNull()
  })

  it('Trânsito e Conta Corrente: lido com o sinal do documento fecha com o Sumário; nunca processada = não lido', () => {
    const base = [
      { mercado: 'Valores em Trânsito', saldoBrutoCentavos: 154_781 },
      { mercado: 'Conta Corrente', saldoBrutoCentavos: 65 }
    ]
    const c = calcularCoberturaBtg(base, { ...LIDO_ZERO, transito: 154_781, 'conta-corrente': 65 })
    expect(c.itens.map((i) => i.situacao)).toEqual(['lido-completo', 'lido-completo'])
    expect(calcularCoberturaBtg(base, { ...LIDO_ZERO, transito: null, 'conta-corrente': null }).itens.map((i) => i.situacao)).toEqual(['nao-lido', 'nao-lido'])
    // um débito de liquidação não lido deixa o trânsito parcial (a soma só dos créditos NÃO fecha)
    expect(calcularCoberturaBtg(base, { ...LIDO_ZERO, transito: 183_000, 'conta-corrente': 65 }).itens[0]).toMatchObject({ situacao: 'lido-parcial', diferencaCentavos: -28_219 })
  })
})
