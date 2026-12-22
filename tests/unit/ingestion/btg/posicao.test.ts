import { describe, expect, it } from 'vitest'
import { CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { extrairPosicaoAcoesBtg } from '../../../../app/ingestion/btg/posicao.js'
import { construirBtgSintetico } from './fixtures.js'

describe('extrairPosicaoAcoesBtg', () => {
  it('extrai as linhas de posição e ignora cabeçalho/banner/total', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [
        { codigo: 'AAAA3', acao: 'ACAO A ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 },
        { codigo: 'BBBB4', acao: 'ACAO B PN NM', qtde: 20, precoFechamento: 8, precoMedio: 7.5, saldoBruto: 160 }
      ],
      incluirReceita: false
    })

    const resultado = await extrairPosicaoAcoesBtg(bytes)

    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros.map((r) => r.codigoAtivo)).toEqual(['AAAA3', 'BBBB4'])
    expect(resultado.registros.some((r) => r.codigoAtivo.toLowerCase().includes('total'))).toBe(false)
  })

  it('preserva ausência de Preço Médio ("-") como null, nunca 0', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'CCCC3', acao: 'ACAO C ON NM', qtde: 5, precoFechamento: 3, precoMedio: '-', saldoBruto: 15 }],
      incluirReceita: false
    })

    const resultado = await extrairPosicaoAcoesBtg(bytes)

    expect(resultado.registros[0]?.precoMedio).toBeNull()
  })

  it('normaliza campos numéricos nativos corretamente', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'DDDD3', acao: 'ACAO D ON NM', qtde: 7, precoFechamento: 2.5, precoMedio: 2.1, saldoBruto: 17.5 }],
      incluirReceita: false
    })

    const resultado = await extrairPosicaoAcoesBtg(bytes)
    const registro = resultado.registros[0]!

    expect(registro.quantidade).toBe(7)
    expect(registro.precoFechamento).toBe(2.5)
    expect(registro.precoMedio).toBe(2.1)
    expect(registro.saldoBruto).toBe(17.5)
  })

  it('preserva proveniência estrutural (aba + linha)', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [
        { codigo: 'EEEE3', acao: 'E', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 },
        { codigo: 'FFFF3', acao: 'F', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }
      ],
      incluirReceita: false
    })

    const resultado = await extrairPosicaoAcoesBtg(bytes)

    expect(resultado.registros[0]?.provenancia).toEqual({ aba: 'Renda Variavel', linha: 7 })
    expect(resultado.registros[1]?.provenancia).toEqual({ aba: 'Renda Variavel', linha: 8 })
  })

  it('cada registro pertence ao DocumentoFisico (hash dos bytes)', async () => {
    const bytes = await construirBtgSintetico({ incluirReceita: false })
    const resultado = await extrairPosicaoAcoesBtg(bytes)
    expect(resultado.documentoFisicoId).toMatch(/^[0-9a-f]{64}$/)
    expect(resultado.registros[0]?.documentoFisicoId).toBe(resultado.documentoFisicoId)
  })

  it('rejeita arquivo sem o bloco "Posição > Ações" em vez de extrair "melhor esforço"', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: true })
    await expect(extrairPosicaoAcoesBtg(bytes)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
  })
})
