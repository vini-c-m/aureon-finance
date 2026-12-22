import { describe, expect, it } from 'vitest'
import { extrairFaturaSantander } from '../../../../app/ingestion/santander-fatura/extrair.js'
import type { PaginaTextoPdf } from '../../../../app/ingestion/pdf-texto.js'

/**
 * Vencimento por DONO do rótulo (fatura Master de fevereiro): a data que fica sob "Melhor dia para compras" nunca é o vencimento, e sem data
 * legível sob "Vencimento" só vale uma data que a própria fatura corrobora ("... até o dia dd/mm"). Sem prova, não há vencimento.
 */
const bytes = new TextEncoder().encode('pdf-sintetico-vencimento')

function capa(extras: Array<[number, number, string]>): PaginaTextoPdf[] {
  const itens: Array<[number, number, string]> = [
    [10, 760, 'Santander'], [10, 740, 'Olá, PESSOA TESTE! Esta é a fatura do seu cartão'], [10, 725, 'UNIQUE VISA contendo compras e pagamentos realizados'],
    [10, 700, 'Detalhamento da Fatura'], [10, 680, 'Pagamento e Demais Créditos'],
    [10, 665, 'Compra'], [35, 665, 'Data'], [52, 665, 'Descrição'], [166, 665, 'Parcela'], [219, 665, 'R$'], [242, 665, 'US$'],
    [33, 650, '05/03 PAGAMENTO DE FATURA-INTERNET'], [205, 650, '-100,00'],
    [10, 630, 'Despesas'],
    [10, 615, 'Compra'], [35, 615, 'Data'], [52, 615, 'Descrição'], [166, 615, 'Parcela'], [219, 615, 'R$'], [242, 615, 'US$'],
    [33, 600, '06/03 COMPRA TESTE'], [205, 600, '12345'], [10, 580, 'Resumo da Fatura'],
    ...extras
  ]
  return [{ numero: 1, largura: 600, altura: 800, itens: itens.map(([x, y, texto]) => ({ x, y, texto })) }]
}

describe('vencimento — dono do rótulo', () => {
  it('a data sob "Melhor dia para compras" NÃO é o vencimento, nem quando é a única data perto do rótulo "Vencimento"', () => {
    const r = extrairFaturaSantander(bytes, capa([[407, 711, 'Vencimento'], [500, 661, 'Melhor'], [494, 638, '10/03/2026']]))
    expect(r.documento.vencimentoOriginal).toBeNull()
  })

  it('data sob o próprio rótulo "Vencimento" continua valendo', () => {
    const r = extrairFaturaSantander(bytes, capa([[407, 711, 'Vencimento'], [407, 698, '15/02/2026']]))
    expect(r.documento.vencimentoOriginal).toBe('15/02/2026')
  })

  it('rótulo sem data legível: usa só a data corroborada pela frase "até o dia dd/mm", ignorando datas de outros rótulos', () => {
    const r = extrairFaturaSantander(bytes, capa([
      [407, 711, 'Vencimento'], [407, 698, '/02/2026'],
      [500, 661, 'Melhor'], [494, 638, '10/03/2026'],
      [15, 500, 'Pagando o valor EXATO de R$4.361,35 até o dia 15/02, utilizando o código de barras'],
      [12, 300, 'Data Documento'], [11, 292, '09/02/2026'],
      [468, 250, 'endmento'], [521, 246, '15/02/2026']
    ]))
    expect(r.documento.vencimentoOriginal).toBe('15/02/2026')
  })

  it('sem corroboração não há vencimento (a competência fica para decisão humana); a mesma data repetida é uma só candidata', () => {
    expect(extrairFaturaSantander(bytes, capa([[407, 711, 'Vencimento'], [468, 250, 'endmento'], [521, 246, '15/02/2026']])).documento.vencimentoOriginal).toBeNull()
    expect(extrairFaturaSantander(bytes, capa([
      [15, 500, 'Pagando até o dia 15/02, utilizando o código de barras'],
      [468, 250, 'endmento'], [521, 246, '15/02/2026'], [468, 350, 'outro'], [521, 346, '15/02/2026']
    ])).documento.vencimentoOriginal).toBe('15/02/2026')
  })
})
