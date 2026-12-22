import { describe, expect, it } from 'vitest'
import { extrairEscopoFaturaC6 } from '../../../app/ingestion/c6-fatura/escopo.js'
import type { RegistroExtraidoFaturaC6 } from '../../../app/domain/registro-extraido.js'

/** O número da parcela confirma o ano do vencimento da fatura C6. Créditos nunca entram na validação. */
const linha = (dataCompra: string, parcela: string, valorReais = 50): RegistroExtraidoFaturaC6 => {
  const [k, n] = parcela.split('/').map(Number)
  return {
    documentoFisicoId: 'd'.repeat(64),
    provenancia: { aba: '10 de Março', linha: 2 },
    dataCompra,
    finalCartao: '1111',
    categoriaEmissor: null,
    descricao: 'LOJA TESTE',
    parcela: parcela === 'Única' ? { tipo: 'unica', textoOriginal: 'Única' } : { tipo: 'parcelada', parcelaAtual: k!, totalParcelas: n!, textoOriginal: parcela },
    valorDolares: 0,
    cotacaoReais: 0,
    internacional: false,
    valorReais,
    sinalValor: valorReais < 0 ? 'Negativo' : 'Positivo'
  }
}
const venc = (aba: string, ...l: RegistroExtraidoFaturaC6[]) => extrairEscopoFaturaC6(l, aba).periodoReferencia

describe('Ano da fatura C6 pela parcela', () => {
  it.each([
    ['3 meses', '2026-01-05', '3/3', '2026-03-10'],
    ['12 meses', '2025-04-05', '12/12', '2026-03-10'],
    ['13 meses', '2025-03-05', '13/24', '2026-03-10'],
    ['24 meses', '2024-04-05', '24/24', '2026-03-10']
  ])('só parcela de %s entra no ano correto', (_n, data, parcela, esperado) => {
    expect(venc('10 de Março', linha(data, parcela))).toBe(esperado)
  })

  it('parcela atravessando a virada do ano', () => {
    expect(venc('10 de Janeiro', linha('2025-11-20', '3/6'))).toBe('2026-01-10')
  })

  it('parcela antiga junto de compra nova mantém o ano da compra nova', () => {
    expect(venc('10 de Março', linha('2025-03-05', '13/24'), linha('2026-03-02', 'Única'))).toBe('2026-03-10')
  })

  it('crédito parcelado com data antiga não gera falso alarme', () => {
    expect(venc('10 de Março', linha('2026-03-02', 'Única'), linha('2024-01-15', '2/3', -98))).toBe('2026-03-10')
    expect(venc('10 de Março', linha('2025-03-05', '13/24'), linha('2024-01-15', '2/3', -98))).toBe('2026-03-10')
  })

  it('parcela incompatível com a compra recente vira pendência, sem escolher ano', () => {
    const e = extrairEscopoFaturaC6([linha('2026-03-02', 'Única'), linha('2025-09-05', '2/12')], '10 de Março')
    expect(e).toMatchObject({ periodoReferencia: null, motivo: 'periodo-sem-ano' })
  })

  // Portão R de 23/11/2026: em faturas reais, uma linha parcelada traz a data da cobrança, e não a da compra original.
  it.each([
    ['fevereiro', '05 de Fevereiro', '2026-01-20', '2026-01-28', '6/12', '2026-02-05'],
    ['março', '05 de Março', '2026-02-20', '2026-02-28', '7/12', '2026-03-05'],
    ['abril', '05 de Abril', '2026-03-20', '2026-03-29', '8/12', '2026-04-05']
  ])('linha parcelada com a data da cobrança não invalida a fatura de %s', (_m, aba, compra, cobranca, parcela, esperado) => {
    const e = extrairEscopoFaturaC6([linha(compra, 'Única'), linha(cobranca, parcela, 98)], aba)
    expect(e).toMatchObject({ periodoReferencia: esperado, periodoTipo: 'vencimento', motivo: 'identidade-insuficiente' })
  })

  it('sem compra recente, data e parcela em contradição viram pendência, sem escolher ano', () => {
    const e = extrairEscopoFaturaC6([linha('2026-02-28', '7/12', 98)], '05 de Março')
    expect(e).toMatchObject({ periodoReferencia: null, motivo: 'periodo-sem-ano' })
  })

  it('parcela à frente do vencimento e com data fora da janela continua sendo contradição', () => {
    const e = extrairEscopoFaturaC6([linha('2026-03-02', 'Única'), linha('2026-01-05', '8/12')], '10 de Março')
    expect(e).toMatchObject({ periodoReferencia: null, motivo: 'periodo-sem-ano' })
  })

  it('data da cobrança no ano errado não confirma o vencimento', () => {
    expect(venc('05 de Março', linha('2025-02-28', '7/12', 98))).toBeNull()
  })

  it('fatura sem parcela continua com a regra da janela de 45 dias', () => {
    expect(venc('10 de Março', linha('2026-02-20', 'Única'))).toBe('2026-03-10')
    expect(venc('10 de Março', linha('2025-09-01', 'Única'))).toBeNull()
  })
})
