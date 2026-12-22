import { describe, expect, it } from 'vitest'
import { comercianteCanonico, diaMesDaCompra, impressaoLinha, impressaoMes, impressaoPlano, impressoesDaIdentidade, textoCompacto } from '../../../app/domain/impressao-compra.js'

/** Identidade de compra: igualdade (nunca semelhança), sem valor/data em claro. Nomes inventados. */
describe('comerciante canônico (planilha × fatura)', () => {
  it('a planilha grava a fatura C6 com a parcela colada ao nome; à vista e parcelada viram o mesmo comerciante', () => {
    expect(comercianteCanonico('c6', 'LOJA ALFAÚnica')).toEqual({ compacto: 'lojaalfa', parcela: null, dataCompra: null })
    expect(comercianteCanonico('c6', 'LOJA ALFA1/3')).toEqual({ compacto: 'lojaalfa', parcela: { atual: 1, total: 3 }, dataCompra: null })
    expect(comercianteCanonico('c6', 'LOJA ALFA')).toEqual({ compacto: 'lojaalfa', parcela: null, dataCompra: null })
  })
  it('Santander/Itaú: índice do cartão, data, parcela e valor final saem; a linha composta do Itaú também', () => {
    expect(comercianteCanonico('santander', '2 15/08 LOJA BETA 03/06 50,81')).toEqual({ compacto: 'lojabeta', parcela: { atual: 3, total: 6 }, dataCompra: '15/08' })
    expect(comercianteCanonico('santander', 'LOJA BETA 06/06')).toEqual({ compacto: 'lojabeta', parcela: { atual: 6, total: 6 }, dataCompra: null })
    expect(comercianteCanonico('itau', '14/03,LOJA GAMA 01/02,31.90,Fulano Teste (1234)')).toEqual({ compacto: 'lojagama', parcela: { atual: 1, total: 2 }, dataCompra: '14/03' })
  })
  it('pontuação e espaços não distinguem; letras e dígitos sim', () => {
    expect(textoCompacto('LOJA COM* FULANO')).toBe(textoCompacto('loja.com* fulano'))
    expect(textoCompacto('Pão & Café')).toBe('paocafe')
    expect(textoCompacto('LOJA 1')).not.toBe(textoCompacto('LOJA 2'))
  })
  it('data da compra: só formatos comprovados; o resto é null (nunca adivinhado)', () => {
    expect(diaMesDaCompra('2026-03-07')).toBe('07/03')
    expect(diaMesDaCompra('7/3')).toBe('07/03')
    expect(diaMesDaCompra('17/03/2025')).toBe('17/03')
    expect(diaMesDaCompra('32/01')).toBeNull()
    expect(diaMesDaCompra('ontem')).toBeNull()
    expect(diaMesDaCompra(null)).toBeNull()
  })
})

describe('impressões', () => {
  const base = { banco: 'c6' as const, compacto: 'lojaalfa', parcela: null, centavos: 1234 }
  it('opacas e determinísticas: nenhum valor, data ou nome em claro', () => {
    const i = impressaoLinha({ ...base, dataCompra: '07/03' })
    expect(i).toMatch(/^[0-9a-f]{32}$/)
    expect(i).toBe(impressaoLinha({ ...base, dataCompra: '07/03' }))
    expect(i).not.toContain('1234')
  })
  it('qualquer diferença de banco, comerciante, parcela, valor, data ou mês muda a impressão (nunca generaliza)', () => {
    const l = impressaoLinha({ ...base, dataCompra: '07/03' })
    expect(impressaoLinha({ ...base, dataCompra: '08/03' })).not.toBe(l)
    expect(impressaoLinha({ ...base, centavos: 1235, dataCompra: '07/03' })).not.toBe(l)
    expect(impressaoLinha({ ...base, banco: 'itau', dataCompra: '07/03' })).not.toBe(l)
    expect(impressaoLinha({ ...base, parcela: { atual: 1, total: 2 }, dataCompra: '07/03' })).not.toBe(l)
    expect(impressaoLinha({ ...base, centavos: -1234, dataCompra: '07/03' })).not.toBe(l) // estorno ≠ compra
    expect(impressaoMes({ ...base, mes: '2026-04' })).not.toBe(impressaoMes({ ...base, mes: '2026-05' }))
    expect(impressaoMes({ ...base, mes: '2026-04' })).not.toBe(impressaoLinha({ ...base, dataCompra: '2026-04' }))
  })
  it('plano: todas as parcelas da mesma compra têm a mesma impressão (o valor não entra)', () => {
    expect(impressaoPlano({ banco: 'itau', compacto: 'lojagama', dataCompra: '17/03', total: 10 })).toBe(impressaoPlano({ banco: 'itau', compacto: 'lojagama', dataCompra: '17/03', total: 10 }))
    expect(impressaoPlano({ banco: 'itau', compacto: 'lojagama', dataCompra: '17/03', total: 10 })).not.toBe(impressaoPlano({ banco: 'itau', compacto: 'lojagama', dataCompra: '17/03', total: 5 }))
  })
  it('a identidade de uma linha produz exatamente as impressões que o gerador produz para a mesma compra', () => {
    const id = { banco: 'itau' as const, compacto: 'lojagama', parcela: { atual: 2, total: 2 }, centavos: 3190, dataCompra: '14/03', mesesFatura: [] }
    const imp = impressoesDaIdentidade(id)
    expect(imp.plano).toBe(impressaoPlano({ banco: 'itau', compacto: 'lojagama', dataCompra: '14/03', total: 2 }))
    expect(imp.linha).toBe(impressaoLinha({ banco: 'itau', compacto: 'lojagama', parcela: { atual: 2, total: 2 }, centavos: 3190, dataCompra: '14/03' }))
    expect(imp.meses).toEqual([])
    expect(impressoesDaIdentidade({ ...id, parcela: null }).plano).toBeNull()
    expect(impressoesDaIdentidade({ ...id, dataCompra: null }).linha).toBeNull()
  })
})
