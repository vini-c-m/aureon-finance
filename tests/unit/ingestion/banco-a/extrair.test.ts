import { describe, expect, it } from 'vitest'
import { extrairRegistrosBancoA, FormatoNaoReconhecidoError } from '../../../../app/ingestion/banco-a/extrair.js'
import {
  construirBancoASintetico,
  LINHA_MOVIMENTO_1,
  LINHA_MOVIMENTO_2,
  LINHA_SALDO_ANTERIOR,
  LINHA_SALDO_FINAL
} from './fixtures.js'

describe('extrairRegistrosBancoA', () => {
  it('exclui as linhas não transacionais e mantém só as movimentações reais', async () => {
    const bytes = await construirBancoASintetico([
      LINHA_SALDO_ANTERIOR,
      LINHA_MOVIMENTO_1,
      LINHA_MOVIMENTO_2,
      LINHA_SALDO_FINAL
    ])

    const resultado = await extrairRegistrosBancoA(bytes)

    expect(resultado.registros).toHaveLength(2)
    expect(resultado.linhasNaoTransacionais).toHaveLength(2)
  })

  it('reconhece os três marcadores de saldo mesmo com espaçamento/caixa diferentes', async () => {
    const bytes = await construirBancoASintetico([
      LINHA_SALDO_ANTERIOR,
      ['02/03/2026', 'saldo do dia', ' ', ' ', '100,00', ' '],
      LINHA_MOVIMENTO_1,
      LINHA_SALDO_FINAL
    ])

    const resultado = await extrairRegistrosBancoA(bytes)

    expect(resultado.linhasNaoTransacionais).toHaveLength(3)
    expect(resultado.registros).toHaveLength(1)
  })

  it('normaliza data (dd/mm/aaaa -> ISO), valor (BR -> decimal com sinal) e direção declarada', async () => {
    const bytes = await construirBancoASintetico([LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2])
    const resultado = await extrairRegistrosBancoA(bytes)

    const [saida, entrada] = resultado.registros
    expect(saida?.dataLancamento).toBe('2026-03-02')
    expect(saida?.valorNormalizado).toBe(-50)
    expect(saida?.direcaoDeclarada).toBe('Saida')

    expect(entrada?.dataLancamento).toBe('2026-03-03')
    expect(entrada?.valorNormalizado).toBe(1200)
    expect(entrada?.direcaoDeclarada).toBe('Entrada')
  })

  it('preserva proveniência estrutural (aba + linha) de cada registro', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2])
    const resultado = await extrairRegistrosBancoA(bytes)

    expect(resultado.registros[0]?.provenancia).toEqual({ aba: 'Extrato Conta', linha: 3 })
    expect(resultado.registros[1]?.provenancia).toEqual({ aba: 'Extrato Conta', linha: 4 })
    expect(resultado.linhasNaoTransacionais[0]?.provenancia).toEqual({ aba: 'Extrato Conta', linha: 2 })
  })

  it('cada registro pertence ao mesmo DocumentoFisico (hash dos bytes), consistente entre chamadas', async () => {
    const bytes = await construirBancoASintetico([LINHA_MOVIMENTO_1])
    const primeira = await extrairRegistrosBancoA(bytes)
    const segunda = await extrairRegistrosBancoA(bytes)

    expect(primeira.documentoFisicoId).toMatch(/^[0-9a-f]{64}$/)
    expect(primeira.documentoFisicoId).toBe(segunda.documentoFisicoId)
    expect(primeira.registros[0]?.documentoFisicoId).toBe(primeira.documentoFisicoId)
  })

  it('rejeita arquivo estruturalmente incompatível em vez de extrair "melhor esforço"', async () => {
    const bytes = await construirBancoASintetico([LINHA_MOVIMENTO_1], { aba: 'Outra Aba' })
    await expect(extrairRegistrosBancoA(bytes)).rejects.toBeInstanceOf(FormatoNaoReconhecidoError)
  })
})
