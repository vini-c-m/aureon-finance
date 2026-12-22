import { describe, expect, it } from 'vitest'
import { calcularEvolucaoPatrimonial, type PosicaoParaEvolucao } from '../../app/domain/evolucao-patrimonial.js'

/**
 * Variação do saldo POR TITULAR: a série de um titular é calculada com as posições dele (filtradas ANTES do cálculo, como faz
 * `obterEvolucaoPatrimonial({ titular })`), com as mesmas regras de cobertura. Valores fictícios.
 */
const pos = (titular: string, mes: number, saldo: string, doc: string): PosicaoParaEvolucao => ({ origem: 'Ativos', periodoAno: 2026, periodoMes: mes, titular, documentoFisicoId: doc, contaId: null, identidadeAtivo: `${titular}-${saldo}`, dataBase: null, categoria: 'Renda Fixa', subcategoria: 'CDB', saldoBrutoTexto: saldo })
const POSICOES: PosicaoParaEvolucao[] = [
  pos('TITULAR A', 2, '1000.00', 'a-fev'), pos('TITULAR B', 2, '2000.00', 'b-fev'),
  pos('TITULAR A', 3, '900.00', 'a-mar'), pos('TITULAR B', 3, '2300.00', 'b-mar')
]
const variacaoEm = (posicoes: PosicaoParaEvolucao[], mes: number) => calcularEvolucaoPatrimonial(posicoes).series.find((s) => s.origem === 'Ativos')!.pontos.find((p) => p.mes === mes)!
const doTitular = (t: string) => POSICOES.filter((p) => p.titular === t)

describe('Evolução por titular', () => {
  it('cada titular tem a própria variação; a soma das variações dos titulares = a consolidada (mesma cobertura)', () => {
    const a = variacaoEm(doTitular('TITULAR A'), 3)
    const b = variacaoEm(doTitular('TITULAR B'), 3)
    const consolidado = variacaoEm(POSICOES, 3)
    expect(a.variacao?.centavos).toBe(-10000)
    expect(b.variacao?.centavos).toBe(30000)
    expect(consolidado.variacao?.centavos).toBe(20000)
    expect(a.variacao!.centavos + b.variacao!.centavos).toBe(consolidado.variacao!.centavos)
    expect(a.totalCentavos).toBe(90000)
  })
  it('titular sem posição no mês anterior → sem variação (motivo declarado), nunca a do consolidado', () => {
    const soMarco = [pos('TITULAR C', 3, '500.00', 'c-mar')]
    const ponto = variacaoEm(soMarco, 3)
    expect(ponto.variacao).toBeNull()
    expect(ponto.semVariacao).toBe('primeiro-ponto')
    const comLacuna = [pos('TITULAR C', 1, '400.00', 'c-jan'), pos('TITULAR C', 3, '500.00', 'c-mar')]
    expect(variacaoEm(comLacuna, 3).semVariacao).toBe('mes-anterior-ausente')
  })
})
