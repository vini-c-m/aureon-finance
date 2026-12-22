import { describe, expect, it } from 'vitest'
import { CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { extrairReceitaTransitoBtg } from '../../../../app/ingestion/btg/receita.js'
import { construirBtgSintetico } from './fixtures.js'

describe('extrairReceitaTransitoBtg', () => {
  it('extrai só linhas com evidência de provento, ignorando compra/venda/tarifa/total', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      linhasTransito: [
        { data: new Date(Date.UTC(2026, 2, 1)), descricao: 'DIVIDENDOS - ATIVO X', valor: 10 },
        { data: new Date(Date.UTC(2026, 2, 2)), descricao: 'JUROS S/ CAPITAL - ATIVO Y', valor: 20 },
        { data: new Date(Date.UTC(2026, 2, 3)), descricao: 'COMPRA - ATIVO Z', valor: -30 },
        { data: new Date(Date.UTC(2026, 2, 4)), descricao: 'VENDA - ATIVO W', valor: 40 },
        { data: new Date(Date.UTC(2026, 2, 5)), descricao: 'Corretagem BTC - ATIVO X', valor: -1 },
        { data: new Date(Date.UTC(2026, 2, 6)), descricao: 'Taxa Empréstimo - ATIVO X', valor: 0.5 }
      ]
    })

    const resultado = await extrairReceitaTransitoBtg(bytes)

    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros.map((r) => r.tipoProvento).sort()).toEqual(['Dividendo', 'JurosSobreCapital'])
  })

  it('preserva ausência de Data Liquidação ("N/D") como null, nunca uma data inventada', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - ATIVO X', valor: 5 }]
    })

    const resultado = await extrairReceitaTransitoBtg(bytes)

    expect(resultado.registros[0]?.dataLiquidacao).toBeNull()
  })

  it('normaliza data nativa para ISO yyyy-mm-dd sem deriva de fuso', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 15)), descricao: 'DIVIDENDOS - ATIVO X', valor: 5 }]
    })

    const resultado = await extrairReceitaTransitoBtg(bytes)

    expect(resultado.registros[0]?.dataLiquidacao).toBe('2026-03-15')
  })

  it('preserva a descrição completa como evidência — nunca fatia para extrair ativo', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 1)), descricao: 'DIVIDENDOS - EMPRESA X ON NM', valor: 5 }]
    })

    const resultado = await extrairReceitaTransitoBtg(bytes)

    expect(resultado.registros[0]?.descricao).toBe('DIVIDENDOS - EMPRESA X ON NM')
  })

  it('preserva proveniência estrutural (aba + linha)', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      linhasTransito: [
        { data: new Date(Date.UTC(2026, 2, 1)), descricao: 'DIVIDENDOS - A', valor: 1 },
        { data: new Date(Date.UTC(2026, 2, 2)), descricao: 'JUROS S/ CAPITAL - B', valor: 2 }
      ]
    })

    const resultado = await extrairReceitaTransitoBtg(bytes)

    expect(resultado.registros[0]?.provenancia).toEqual({ aba: 'Valores em Trânsito', linha: 7 })
    expect(resultado.registros[1]?.provenancia).toEqual({ aba: 'Valores em Trânsito', linha: 8 })
  })

  it('rejeita arquivo sem o bloco de receita em vez de extrair "melhor esforço"', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: true, incluirReceita: false })
    await expect(extrairReceitaTransitoBtg(bytes)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
  })
})
