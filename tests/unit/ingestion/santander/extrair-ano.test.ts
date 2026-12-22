import { describe, expect, it } from 'vitest'
import { extrairRegistrosSantander } from '../../../../app/ingestion/santander/extrair.js'
import { FormatoNaoReconhecidoErrorSantander } from '../../../../app/ingestion/santander/estrutura.js'
import { pdfSintetico } from '../../../helpers/documentos-futuros.js'

/** Revalidação independente (06/12/2026): ano do extrato quando o banner vem inteiro num só item de texto ("Julho/2026") e não há ano avulso. Dados fictícios. */
const corpo = [
  { x: 20, y: 790, texto: 'EXTRATO CONSOLIDADO INTELIGENTE' },
  { x: 20, y: 750, texto: '0001 01.234567-8' },
  { x: 20, y: 740, texto: 'Movimentação' },
  { x: 20, y: 728, texto: '03/07' },
  { x: 60, y: 728, texto: 'PIX RECEBIDO' },
  { x: 420, y: 728, texto: '10,00' },
  { x: 500, y: 728, texto: '1.010,00' },
  { x: 60, y: 719, texto: 'PESSOA FICTICIA' },
  { x: 20, y: 700, texto: 'Resumo' }
]
const extrair = (topo: Array<{ x: number; y: number; texto: string }>) => extrairRegistrosSantander(pdfSintetico([...corpo, ...topo]))

describe('Santander — ano do documento', () => {
  it('"Julho/2026" num só item, sem ano avulso: o ano vem do banner', async () => {
    const { registros } = await extrair([{ x: 420, y: 780, texto: 'Julho/2026' }])
    expect(registros.map((r) => r.dataLancamento)).toEqual(['2026-07-03'])
  })

  it('o ano avulso continua tendo precedência (apresentação do real)', async () => {
    const { registros } = await extrair([{ x: 420, y: 780, texto: 'julho/' }, { x: 425, y: 775, texto: '2026' }])
    expect(registros.map((r) => r.dataLancamento)).toEqual(['2026-07-03'])
  })

  it('banners com anos diferentes, texto que não é mês ou nenhum banner: recusa (o ano nunca é escolhido)', async () => {
    await expect(extrair([{ x: 420, y: 780, texto: 'Julho/2026' }, { x: 420, y: 770, texto: 'Agosto/2027' }])).rejects.toBeInstanceOf(FormatoNaoReconhecidoErrorSantander)
    await expect(extrair([{ x: 420, y: 780, texto: 'Ref/2026' }])).rejects.toBeInstanceOf(FormatoNaoReconhecidoErrorSantander)
    await expect(extrair([])).rejects.toBeInstanceOf(FormatoNaoReconhecidoErrorSantander)
  })
})
