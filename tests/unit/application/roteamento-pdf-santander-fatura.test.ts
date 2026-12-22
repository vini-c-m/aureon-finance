import { describe, expect, it } from 'vitest'
import { processarArquivo } from '../../../app/application/processar-documento.js'
import { construirItauFaturaPdfSintetico } from '../ingestion/itau-fatura/pdf-sintetico.js'

describe('roteamento PDF estrito', () => {
  it('PDF desconhecido não cai no fluxo protegido Itaú nem solicita credencial', async () => {
    const pdf = construirItauFaturaPdfSintetico([{ x: 20, y: 700, texto: 'DOCUMENTO PDF DESCONHECIDO' }])
    const resultado = await processarArquivo(new Uint8Array(pdf))
    expect(resultado).toEqual({ reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.' })
  })

  it('fatura Santander não é confundida com Itaú nem com extrato Santander', async () => {
    const linhas = [
      { x: 10, y: 760, texto: 'Santander' },
      { x: 10, y: 740, texto: 'Ola, PESSOA TESTE! Esta e a fatura do seu cartao' },
      { x: 10, y: 720, texto: 'UNIQUE VISA contendo compras e pagamentos realizados' },
      { x: 10, y: 690, texto: 'Detalhamento da Fatura' },
      { x: 10, y: 670, texto: 'Pagamento e Demais Creditos' },
      { x: 10, y: 650, texto: 'Compra Data Descricao Parcela R$ US$' },
      { x: 33, y: 630, texto: '05/03 PAGAMENTO DE FATURA-INTERNET' },
      { x: 205, y: 630, texto: '-100,00' },
      { x: 10, y: 610, texto: 'Despesas' },
      { x: 10, y: 590, texto: 'Compra Data Descricao Parcela R$ US$' },
      { x: 33, y: 570, texto: '06/03 COMPRA TESTE' },
      { x: 205, y: 570, texto: '100,00' },
      { x: 10, y: 540, texto: 'Resumo da Fatura' },
      { x: 10, y: 520, texto: 'Total Despesas/Debitos no Brasil' },
      { x: 205, y: 520, texto: '100,00' },
      { x: 10, y: 500, texto: 'Total Despesas/Debitos no Exterior' },
      { x: 205, y: 500, texto: '0,00' },
      { x: 10, y: 480, texto: 'Total de pagamentos' },
      { x: 205, y: 480, texto: '100,00' },
      { x: 10, y: 460, texto: 'Total de creditos' },
      { x: 205, y: 460, texto: '0,00' }
    ]
    const resultado = await processarArquivo(new Uint8Array(construirItauFaturaPdfSintetico(linhas)))
    expect(resultado.reconhecido && resultado.modelo === 'fatura-santander').toBe(true)
  })
})
