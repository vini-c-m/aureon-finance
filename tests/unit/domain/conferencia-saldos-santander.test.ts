import { describe, expect, it } from 'vitest'
import { conferirSaldosDiarios, type PontoSaldoImpresso } from '../../../app/domain/conferencia-saldos-santander.js'

/**
 * Conferência obrigatória do extrato contra os saldos diários impressos. Dados 100% sintéticos (centavos inteiros).
 * Cenário: saldo de abertura implícito 1.000,00; três dias.
 *  dia 1: +500,00 -200,00            -> saldo impresso 1.300,00 (primeiro ponto: define a abertura implícita)
 *  dia 2: -50,00 -10,00 +5,00        -> saldo impresso 1.245,00
 *  dia 3: -245,00                    -> saldo impresso 1.000,00
 */
const valores = [50000, -20000, -5000, -1000, 500, -24500]
const datas = ['2026-03-02', '2026-03-02', '2026-03-03', '2026-03-03', '2026-03-03', '2026-03-04']
const pontos: PontoSaldoImpresso[] = [
  { indiceRegistro: 1, data: '2026-03-02', saldoCentavos: 130000 },
  { indiceRegistro: 4, data: '2026-03-03', saldoCentavos: 124500 },
  { indiceRegistro: 5, data: '2026-03-04', saldoCentavos: 100000 }
]

describe('conferirSaldosDiarios', () => {
  it('extrato completo fecha com todos os saldos impressos', () => {
    const r = conferirSaldosDiarios(valores, pontos, datas)
    expect(r).toEqual({ estado: 'conferida', pontosVerificados: 2, linhasAntesDoPrimeiroSaldo: 2, aberturaImplicitaCentavos: 100000, fechamentoCentavos: 100000 })
  })

  it('NEGATIVO: um lançamento perdido no meio do extrato faz o dia divergir, com a diferença exata em centavos', () => {
    // o lançamento de -10,00 (índice 3) foi perdido pela leitura
    const lidos = [50000, -20000, -5000, 500, -24500]
    const datasLidas = ['2026-03-02', '2026-03-02', '2026-03-03', '2026-03-03', '2026-03-04']
    const pontosLidos: PontoSaldoImpresso[] = [
      { indiceRegistro: 1, data: '2026-03-02', saldoCentavos: 130000 },
      { indiceRegistro: 3, data: '2026-03-03', saldoCentavos: 124500 },
      { indiceRegistro: 4, data: '2026-03-04', saldoCentavos: 100000 }
    ]
    const r = conferirSaldosDiarios(lidos, pontosLidos, datasLidas)
    expect(r.estado).toBe('divergente')
    if (r.estado !== 'divergente') return
    expect(r.divergencias).toEqual([{ data: '2026-03-03', indiceRegistro: 3, esperadoCentavos: 125500, impressoCentavos: 124500, diferencaCentavos: -1000 }])
  })

  it('NEGATIVO: lançamento com sinal ou valor errado diverge', () => {
    const errados = [...valores]
    errados[2] = 5000 // sinal invertido
    expect(conferirSaldosDiarios(errados, pontos, datas).estado).toBe('divergente')
    const valorErrado = [...valores]
    valorErrado[0] = 50001
    // o primeiro dia só define a abertura implícita (não verificável); o erro aparece quando afeta uma diferença entre saldos
    const erradoNoMeio = [...valores]
    erradoNoMeio[3] = -1100
    const r = conferirSaldosDiarios(erradoNoMeio, pontos, datas)
    expect(r.estado).toBe('divergente')
  })

  it('NEGATIVO: lançamento duplicado também diverge (nunca só perda)', () => {
    const dup = [...valores.slice(0, 4), -1000, ...valores.slice(4)]
    const datasDup = [...datas.slice(0, 4), '2026-03-03', ...datas.slice(4)]
    const pontosDup: PontoSaldoImpresso[] = [pontos[0]!, { ...pontos[1]!, indiceRegistro: 5 }, { ...pontos[2]!, indiceRegistro: 6 }]
    expect(conferirSaldosDiarios(dup, pontosDup, datasDup).estado).toBe('divergente')
  })

  it('NEGATIVO: menos de dois saldos impressos NÃO é conferência (nunca aprovado por falta de prova)', () => {
    expect(conferirSaldosDiarios(valores, [pontos[2]!], datas)).toEqual({ estado: 'nao-conferivel', motivo: 'menos-de-dois-saldos-impressos' })
    expect(conferirSaldosDiarios(valores, [], datas)).toEqual({ estado: 'nao-conferivel', motivo: 'menos-de-dois-saldos-impressos' })
  })

  it('NEGATIVO: lançamentos depois do último saldo impresso não têm prova e não passam', () => {
    expect(conferirSaldosDiarios([...valores, -100], pontos, [...datas, '2026-03-05'])).toEqual({ estado: 'nao-conferivel', motivo: 'lancamentos-apos-o-ultimo-saldo' })
  })

  it('NEGATIVO: sem lançamentos não há o que conferir', () => {
    expect(conferirSaldosDiarios([], [], [])).toEqual({ estado: 'nao-conferivel', motivo: 'sem-lancamentos' })
  })

  it('saldo negativo (conta devedora) é conferido como qualquer outro', () => {
    const r = conferirSaldosDiarios([-30000, 10000, -5000], [{ indiceRegistro: 0, data: 'a', saldoCentavos: -26697 }, { indiceRegistro: 2, data: 'b', saldoCentavos: -21697 }], ['a', 'b', 'b'])
    expect(r.estado).toBe('conferida')
  })
})
