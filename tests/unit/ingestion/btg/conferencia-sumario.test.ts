import { describe, expect, it } from 'vitest'
import { detectarFormatoBtg } from '../../../../app/ingestion/btg/detectar.js'
import { CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { extrairConferenciaSumarioBtg } from '../../../../app/ingestion/btg/conferencia-sumario.js'
import { construirBtgSintetico, type SumarioSintetico } from './fixtures.js'

const D = (m: number, d: number) => new Date(Date.UTC(2026, m - 1, d))
const SUMARIO: SumarioSintetico = {
  datas: ['28/02/26', '31/03/26'],
  mercados: [
    ['Renda Variável', [100, 99.5, 110.25, 110]],
    ['Valores em Trânsito', [10, 10, 15, 15]],
    ['Conta Corrente', [5, 5, 0.65, 0.65]],
    ['Derivativos', [-20, -20, -25, -25]]
  ]
}
const base = {
  incluirPosicao: false,
  sumario: SUMARIO,
  linhasTransito: [
    { data: D(3, 2), descricao: 'DIVIDENDOS - EMPRESA TESTE ON NM', valor: 20 },
    { data: D(3, 2), descricao: 'JUROS S/ CAPITAL - EMPRESA TESTE ON NM', valor: 4.5 },
    { data: D(3, 2), descricao: 'COMPRA - TESTM300', valor: -10 },
    { data: D(3, 3), descricao: 'Corretagem BTC - TEST3', valor: -0.4 },
    { data: 'N/D' as const, descricao: 'JUROS S/ CAPITAL - OUTRA ON', valor: 1.5 },
    { data: D(3, 4), descricao: 'RENDIMENTOS - XYZ', valor: 0.5 }
  ],
  incluirContaCorrente: true,
  saldoPosicaoContaCorrente: { data: D(3, 31), valor: 0.65 },
  linhasContaCorrente: [
    { data: D(2, 28), descricao: 'Saldo Anterior', valor: null, saldo: 5 },
    { data: D(3, 2), descricao: 'DIVIDENDOS - À VISTA s/ TESTE - TEST3', valor: 10, saldo: 15 },
    { data: D(3, 31), descricao: 'Saldo Final + Rendimento Provisionado de Saldo Remunerado', valor: '-', saldo: 0.65 }
  ],
  aluguel: [
    { codigo: 'TEST3', qtde: 500, posicao: 'Doador' as const, valorContratado: 11445, resultado: 0.5 },
    { codigo: 'XYZW4', qtde: 100, posicao: 'Doador' as const, valorContratado: 2000, resultado: 0.63 }
  ]
}

describe('extrairConferenciaSumarioBtg', () => {
  it('Sumário completo: as duas colunas de data, bruto e líquido, e os totais por data', async () => {
    const { sumario } = await extrairConferenciaSumarioBtg(await construirBtgSintetico(base))
    expect(sumario.datas).toEqual(['2026-02-28', '2026-03-31'])
    expect(sumario.mercados.map((m) => m.mercado)).toEqual(['Renda Variável', 'Valores em Trânsito', 'Conta Corrente', 'Derivativos'])
    expect(sumario.mercados[0]!.porData).toEqual({ '2026-02-28': { saldoBruto: 100, saldoLiquido: 99.5 }, '2026-03-31': { saldoBruto: 110.25, saldoLiquido: 110 } })
    expect(sumario.totais['2026-03-31']!.bruto).toBe(100.9)
  })

  it('Valores em Trânsito: todas as linhas com o sinal do documento, cada uma com a natureza por regra estrutural, e a soma fecha com o total impresso', async () => {
    const { transito } = await extrairConferenciaSumarioBtg(await construirBtgSintetico(base))
    expect(transito.lancamentos.map((l) => [l.descricao.split(' - ')[0], l.valor, l.natureza])).toEqual([
      ['DIVIDENDOS', 20, 'provento-a-receber'],
      ['JUROS S/ CAPITAL', 4.5, 'provento-a-receber'],
      ['COMPRA', -10, 'liquidacao-de-negociacao'],
      ['Corretagem BTC', -0.4, 'aluguel-de-acoes'],
      ['JUROS S/ CAPITAL', 1.5, 'provento-a-receber'],
      ['RENDIMENTOS', 0.5, 'rendimento-a-receber']
    ])
    expect(transito.lancamentos[4]!.dataLiquidacao).toBeNull() // "N/D" nunca vira data
    const soma = Math.round(transito.lancamentos.reduce((t, l) => t + l.valor, 0) * 100)
    expect(soma).toBe(Math.round(transito.total!.totalImpresso * 100))
  })

  it('Conta Corrente: o saldo do bloco "Posição" é lido à parte do saldo anterior e dos totais do extrato (saldo ≠ fluxo)', async () => {
    const { saldoContaCorrente: s } = await extrairConferenciaSumarioBtg(await construirBtgSintetico(base))
    expect(s).toMatchObject({ dataPosicao: '2026-03-31', saldoPosicao: 0.65, dataSaldoAnterior: '2026-02-28', saldoAnterior: 5, totalCreditos: 10, totalDebitos: 0 })
  })

  it('aluguel: o resultado acumulado líquido (não o valor contratado) é o que o Sumário soma; total impresso conferido', async () => {
    const { aluguel } = await extrairConferenciaSumarioBtg(await construirBtgSintetico(base))
    expect(aluguel.linhas.map((l) => [l.codigo, l.posicao, l.resultadoAcumuladoLiquido])).toEqual([
      ['TEST3', 'Doador', 0.5],
      ['XYZW4', 'Doador', 0.63]
    ])
    expect(aluguel.total).toMatchObject({ valorContratadoImpresso: 13445, resultadoAcumuladoImpresso: 1.13 })
  })

  it('"-" no resultado do aluguel vira ausência (null), nunca zero inventado', async () => {
    const { aluguel } = await extrairConferenciaSumarioBtg(await construirBtgSintetico({ ...base, aluguel: [{ codigo: 'TEST3', qtde: 1, posicao: 'Doador', valorContratado: 10, resultado: '-' }] }))
    expect(aluguel.linhas[0]!.resultadoAcumuladoLiquido).toBeNull()
  })

  it('sem a aba Sumário não há capacidade (ausência declarada); com ela, é detectada', async () => {
    const sem = await construirBtgSintetico({ incluirPosicao: true })
    await expect(extrairConferenciaSumarioBtg(sem)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
    const det = await detectarFormatoBtg(await construirBtgSintetico({ incluirPosicao: true, incluirReceita: false, sumario: SUMARIO }))
    expect(det.reconhecido && det.capacidades).toEqual(['posicao', 'conferencia-sumario'])
  })
})
