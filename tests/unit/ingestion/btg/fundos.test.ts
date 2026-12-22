import { describe, expect, it } from 'vitest'
import { CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { extrairPosicaoFundosBtg } from '../../../../app/ingestion/btg/fundos.js'
import { construirBtgSintetico, type LinhaFundoSintetica } from './fixtures.js'

const FUNDO_A: LinhaFundoSintetica = {
  nomeAtivo: 'FUNDO A - Classe CNPJ: 11.111.111/0001-11',
  dataReferencia: new Date(Date.UTC(2026, 2, 30)),
  saldoLiquidoAnterior: 1023.44,
  quantidadeCotas: 100,
  cotacaoAtual: 10.2907589,
  saldoBruto: 1029.08,
  provisaoIr: 3.65,
  provisaoIof: '-',
  saldoLiquido: 1025.43,
  variacaoNominal: 1.99
}

const FUNDO_B: LinhaFundoSintetica = {
  nomeAtivo: 'FUNDO B - Classe CNPJ: 22.222.222/0001-22',
  dataReferencia: new Date(Date.UTC(2026, 2, 30)),
  saldoLiquidoAnterior: 15196.7,
  quantidadeCotas: 10895.118,
  cotacaoAtual: 1.4156918,
  saldoBruto: 15424.13,
  provisaoIr: 53.13,
  provisaoIof: '-',
  saldoLiquido: 15371,
  variacaoNominal: 174.3
}

describe('extrairPosicaoFundosBtg', () => {
  it('extrai um único fundo, ignorando cabeçalho/banner/total', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true, linhasFundos: [FUNDO_A] })
    const resultado = await extrairPosicaoFundosBtg(bytes)

    expect(resultado.registros).toHaveLength(1)
    expect(resultado.registros[0]?.nomeAtivo).toBe('FUNDO A - Classe CNPJ: 11.111.111/0001-11')
    expect(resultado.registros.some((r) => r.nomeAtivo.toLowerCase().includes('total'))).toBe(false)
  })

  it('extrai múltiplos fundos (par nome/dados por fundo), como nos exemplares reais de titular A', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true, linhasFundos: [FUNDO_A, FUNDO_B] })
    const resultado = await extrairPosicaoFundosBtg(bytes)

    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros.map((r) => r.nomeAtivo)).toEqual([FUNDO_A.nomeAtivo, FUNDO_B.nomeAtivo])
  })

  it('"Data Referência" (data-base real por posição) vira ISO yyyy-mm-dd', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true, linhasFundos: [FUNDO_A] })
    const resultado = await extrairPosicaoFundosBtg(bytes)
    expect(resultado.registros[0]?.dataReferencia).toBe('2026-03-30')
  })

  it('cotação/quantidade de cotas preservam a precisão decimal — nunca arredondadas para 2 casas', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true, linhasFundos: [FUNDO_B] })
    const resultado = await extrairPosicaoFundosBtg(bytes)
    expect(resultado.registros[0]?.cotacaoAtual).toBe(1.4156918)
    expect(resultado.registros[0]?.quantidadeCotas).toBe(10895.118)
  })

  it('"-" em Provisão de IOF vira null, nunca 0', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true, linhasFundos: [FUNDO_A] })
    const resultado = await extrairPosicaoFundosBtg(bytes)
    expect(resultado.registros[0]?.provisaoIof).toBeNull()
    expect(resultado.registros[0]?.provisaoIr).toBe(3.65)
  })

  it('célula genuinamente vazia (nem mesmo "-") em Saldo Líquido anterior vira null, nunca 0 — comprovado no exemplar real de titular B Fev/2026 (fundo sem posição no mês anterior)', async () => {
    const fundoSemSaldoAnterior: LinhaFundoSintetica = { ...FUNDO_B, saldoLiquidoAnterior: null as unknown as number }
    const bytes = await construirBtgSintetico({ incluirFundos: true, linhasFundos: [fundoSemSaldoAnterior] })
    const resultado = await extrairPosicaoFundosBtg(bytes)
    expect(resultado.registros[0]?.saldoLiquidoAnterior).toBeNull()
    // Os demais campos da mesma linha continuam lidos normalmente — a célula vazia é local a UMA coluna.
    expect(resultado.registros[0]?.quantidadeCotas).toBe(FUNDO_B.quantidadeCotas)
  })

  it('preserva proveniência apontando para a linha do NOME do fundo (início do par)', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true, linhasFundos: [FUNDO_A, FUNDO_B] })
    const resultado = await extrairPosicaoFundosBtg(bytes)
    const linhas = resultado.registros.map((r) => r.provenancia.linha)
    expect(new Set(linhas).size).toBe(2) // proveniência única por registro
    expect(linhas[1]).toBeGreaterThan(linhas[0]!)
  })

  it('rejeita arquivo sem o bloco "Posição > Portfólio de fundos" em vez de extrair "melhor esforço"', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: false })
    await expect(extrairPosicaoFundosBtg(bytes)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
  })

  it('determinístico: duas execuções produzem exatamente o mesmo resultado', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true, linhasFundos: [FUNDO_A, FUNDO_B] })
    const a = await extrairPosicaoFundosBtg(bytes)
    const b = await extrairPosicaoFundosBtg(bytes)
    expect(a).toEqual(b)
  })
})
