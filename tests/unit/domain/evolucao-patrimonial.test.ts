import { describe, expect, it } from 'vitest'
import { calcularEvolucaoPatrimonial, resumirAnosPatrimonio, type PosicaoParaEvolucao } from '../../../app/domain/evolucao-patrimonial.js'

const pos = (o: Partial<PosicaoParaEvolucao> & { saldo: string }): PosicaoParaEvolucao => {
  const { saldo, ...resto } = o
  return {
    origem: 'Ativos',
    periodoAno: 2026,
    periodoMes: 3,
    titular: null,
    documentoFisicoId: 'd1',
    categoria: 'Renda Fixa',
    subcategoria: null,
    saldoBrutoTexto: saldo,
    ...resto
  }
}
const serie = (posicoes: PosicaoParaEvolucao[], fonte: 'Ativos' | 'XP' | 'BTG' = 'Ativos') => calcularEvolucaoPatrimonial(posicoes).series.find((s) => s.origem === fonte)!.pontos

describe('Evolução patrimonial — série por fonte e mês', () => {
  it('soma em centavos exatos por fonte/mês, ordena e calcula a variação entre meses adjacentes', () => {
    const p = serie([
      pos({ periodoMes: 4, documentoFisicoId: 'd2', saldo: '1100.10' }),
      pos({ periodoMes: 3, saldo: '600.05' }),
      pos({ periodoMes: 3, saldo: '399.95' })
    ])
    expect(p.map((x) => [x.mes, x.totalCentavos])).toEqual([
      [3, 100000],
      [4, 110010]
    ])
    expect(p[1]!.variacao!.centavos).toBe(10010)
    expect(p[1]!.variacao!.percentual).toBeCloseTo(10.01, 8)
  })

  it('mês sem posição é lacuna: sem ponto, sem zero, e a variação entre meses distantes não existe', () => {
    const p = serie([pos({ periodoMes: 1, saldo: '100.00' }), pos({ periodoMes: 4, documentoFisicoId: 'd2', saldo: '200.00' })])
    expect(p).toHaveLength(2)
    expect(p[1]).toMatchObject({ variacao: null, semVariacao: 'mes-anterior-ausente' })
  })

  it('posição sem período resolvido fica fora de qualquer mês e é contada à parte', () => {
    const r = calcularEvolucaoPatrimonial([pos({ saldo: '100.00' }), pos({ periodoAno: null, periodoMes: null, saldo: '999.00' })])
    expect(r.series[0]!.pontos[0]!.totalCentavos).toBe(10000)
    expect(r.semCompetencia).toEqual([{ origem: 'Ativos', quantidadePosicoes: 1 }])
  })

  it('só posições sem período: nenhuma série (a posição atual nunca vira histórico)', () => {
    const r = calcularEvolucaoPatrimonial([pos({ periodoAno: null, periodoMes: null, saldo: '100.00' })])
    expect(r.series).toEqual([])
    expect(r.semCompetencia).toHaveLength(1)
  })

  it('Ativos: dois documentos no mesmo mês é ambíguo — sem total e sem variação, em vez de escolher um', () => {
    const p = serie([pos({ periodoMes: 2, saldo: '50.00' }), pos({ periodoMes: 3, saldo: '100.00' }), pos({ periodoMes: 3, documentoFisicoId: 'd2', saldo: '120.00' })])
    expect(p[1]).toMatchObject({ estado: 'ambiguo', totalCentavos: null, variacao: null, semVariacao: 'ambiguo' })
  })

  it('Ativos: dois titulares IDENTIFICADOS em documentos distintos somam (mesma regra do Resumo); o mesmo titular em dois arquivos segue ambíguo', () => {
    const at = (titular: string | null, doc: string, saldo: string, mes = 3) => pos({ titular, documentoFisicoId: doc, saldo, periodoMes: mes })
    expect(serie([at('Ana', 'a', '10.00'), at('Beto', 'b', '20.00')])[0]).toMatchObject({ estado: 'ok', totalCentavos: 3000, titulares: ['Ana', 'Beto'] })
    expect(serie([at('Ana', 'a', '10.00'), at('Ana', 'b', '20.00')])[0]).toMatchObject({ estado: 'ambiguo', totalCentavos: null })
    expect(serie([at(null, 'a', '10.00'), at(null, 'b', '20.00')])[0]).toMatchObject({ estado: 'ambiguo', totalCentavos: null })
    const meses = serie([at('Ana', 'a', '10.00', 2), at('Beto', 'b', '20.00', 2), at('Ana', 'c', '12.00'), at('Beto', 'd', '24.00')])
    expect(meses[1]!.variacao).toEqual({ centavos: 600, percentual: 20 })
  })

  it('XP: titulares distintos no mesmo mês somam; o mesmo titular em dois documentos é ambíguo', () => {
    const xp = (titular: string, doc: string, saldo: string, mes = 3) => pos({ origem: 'XP', titular, documentoFisicoId: doc, saldo, periodoMes: mes })
    expect(serie([xp('Ana', 'a', '10.00'), xp('Beto', 'b', '20.00')], 'XP')[0]).toMatchObject({ estado: 'ok', totalCentavos: 3000, titulares: ['Ana', 'Beto'] })
    expect(serie([xp('Ana', 'a', '10.00'), xp('Ana', 'b', '20.00')], 'XP')[0]).toMatchObject({ estado: 'ambiguo', totalCentavos: null })
  })

  it('XP: mudança nos titulares com documento entre meses invalida a variação (cobertura diferente)', () => {
    const xp = (titular: string, doc: string, saldo: string, mes: number) => pos({ origem: 'XP', titular, documentoFisicoId: doc, saldo, periodoMes: mes })
    const p = serie([xp('Ana', 'a', '10.00', 2), xp('Ana', 'b', '10.00', 3), xp('Beto', 'c', '90.00', 3)], 'XP')
    expect(p[1]).toMatchObject({ variacao: null, semVariacao: 'cobertura-diferente' })
  })

  it('fontes nunca são somadas entre si', () => {
    const r = calcularEvolucaoPatrimonial([pos({ saldo: '100.00' }), pos({ origem: 'BTG', saldo: '50.00', documentoFisicoId: 'x' })])
    expect(r.series.map((s) => [s.origem, s.pontos[0]!.totalCentavos])).toEqual([
      ['Ativos', 10000],
      ['BTG', 5000]
    ])
  })

  it('base não positiva impede o percentual', () => {
    const p = serie([pos({ periodoMes: 2, saldo: '0.00' }), pos({ periodoMes: 3, documentoFisicoId: 'd2', saldo: '10.00' })])
    expect(p[1]).toMatchObject({ variacao: null, semVariacao: 'base-nao-positiva' })
  })

  it('composição por categoria soma por categoria/subcategoria e mantém "sem classificação" separada', () => {
    const p = serie([pos({ saldo: '10.00' }), pos({ saldo: '5.00' }), pos({ categoria: null, saldo: '1.00' })])
    expect(p[0]!.composicaoPorCategoria).toEqual([
      { categoria: 'Renda Fixa', subcategoria: null, centavos: 1500 },
      { categoria: null, subcategoria: null, centavos: 100 }
    ])
  })
})

describe('Evolução patrimonial — BTG: a mesma posição em dois documentos nunca soma', () => {
  const btg = (o: { doc: string; conta?: string | null; saldo: string; ativo?: string; dataBase?: string | null; mes?: number }) =>
    pos({
      origem: 'BTG',
      documentoFisicoId: o.doc,
      contaId: o.conta === undefined ? 'conta-a' : o.conta,
      identidadeAtivo: o.ativo ?? 'fundo alfa',
      dataBase: o.dataBase === undefined ? '2026-03-31' : o.dataBase,
      saldo: o.saldo,
      periodoMes: o.mes ?? 3
    })

  it('mesma conta, mesmo fundo e mesma data-base com saldos divergentes (R$ 1.015 × R$ 1.016): mês ambíguo, R$ 2.031 nunca é total', () => {
    const p = serie([btg({ doc: 'emissao-1', saldo: '1015.00' }), btg({ doc: 'emissao-2', saldo: '1016.00' })], 'BTG')
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ estado: 'ambiguo', totalCentavos: null, composicaoPorCategoria: [], variacao: null })
    expect(JSON.stringify(p)).not.toContain('203100')
  })

  it('conta desconhecida em qualquer dos documentos: sem critério seguro → ambíguo', () => {
    expect(serie([btg({ doc: 'a', conta: null, saldo: '1015.00' }), btg({ doc: 'b', conta: null, saldo: '1016.00' })], 'BTG')[0]).toMatchObject({ estado: 'ambiguo', totalCentavos: null })
    expect(serie([btg({ doc: 'a', conta: 'conta-a', saldo: '1015.00' }), btg({ doc: 'b', conta: null, saldo: '1016.00' })], 'BTG')[0]).toMatchObject({ estado: 'ambiguo', totalCentavos: null })
  })

  it('contas DIFERENTES provadas pelos documentos com o mesmo fundo e data-base: carteiras distintas, somam', () => {
    const p = serie([btg({ doc: 'a', conta: 'conta-a', saldo: '1015.00' }), btg({ doc: 'b', conta: 'conta-b', saldo: '1016.00' })], 'BTG')
    expect(p[0]).toMatchObject({ estado: 'ok', totalCentavos: 203100 })
  })

  it('fundos diferentes no mesmo mês (sem sobreposição) continuam somando; data-base diferente do mesmo ativo também é sobreposição de mês e fica ambígua só se a data coincidir', () => {
    expect(serie([btg({ doc: 'a', saldo: '10.00', ativo: 'fundo a' }), btg({ doc: 'b', saldo: '20.00', ativo: 'fundo b' })], 'BTG')[0]).toMatchObject({ estado: 'ok', totalCentavos: 3000 })
    expect(serie([btg({ doc: 'a', saldo: '10.00', dataBase: '2026-03-15' }), btg({ doc: 'b', saldo: '20.00', dataBase: '2026-03-31' })], 'BTG')[0]).toMatchObject({ estado: 'ok', totalCentavos: 3000 })
  })

  it('duas posições do mesmo ativo DENTRO do mesmo documento não são sobreposição (cada linha é fato distinto)', () => {
    expect(serie([btg({ doc: 'a', saldo: '10.00' }), btg({ doc: 'a', saldo: '10.00' })], 'BTG')[0]).toMatchObject({ estado: 'ok', totalCentavos: 2000 })
  })

  it('BTG: uma conta em fevereiro e duas em março NÃO é valorização — cobertura diferente, sem variação (caso real +138,7%)', () => {
    const p = serie(
      [
        btg({ doc: 'fev', conta: 'conta-b', saldo: '100.00', mes: 2, dataBase: '2026-02-28' }),
        btg({ doc: 'mar-a', conta: 'conta-a', saldo: '90.00', ativo: 'fundo a' }),
        btg({ doc: 'mar-b', conta: 'conta-b', saldo: '150.00', ativo: 'fundo b' })
      ],
      'BTG'
    )
    expect(p[1]).toMatchObject({ estado: 'ok', totalCentavos: 24000, variacao: null, semVariacao: 'cobertura-diferente' })
    expect(p[1]!.contas).toEqual(['conta-a', 'conta-b'])
  })

  it('BTG: as MESMAS contas nos dois meses calculam a variação; conta desconhecida em qualquer lado não compara', () => {
    const doisMeses = (contaFev: string | null) =>
      serie([btg({ doc: 'fev', conta: contaFev, saldo: '100.00', mes: 2, dataBase: '2026-02-28' }), btg({ doc: 'mar', conta: 'conta-b', saldo: '110.00' })], 'BTG')[1]!
    expect(doisMeses('conta-b')).toMatchObject({ variacao: { centavos: 1000, percentual: 10 }, semVariacao: null })
    expect(doisMeses(null)).toMatchObject({ variacao: null, semVariacao: 'cobertura-diferente' })
  })

  it('o mês ambíguo bloqueia a variação do mês seguinte e do anterior (nunca compara com um total inválido)', () => {
    const p = serie(
      [btg({ doc: 'm2', saldo: '900.00', mes: 2, dataBase: '2026-02-28' }), btg({ doc: 'a', saldo: '1015.00' }), btg({ doc: 'b', saldo: '1016.00' }), btg({ doc: 'm4', saldo: '1100.00', mes: 4, dataBase: '2026-04-30' })],
      'BTG'
    )
    expect(p.map((x) => x.estado)).toEqual(['ok', 'ambiguo', 'ok'])
    expect(p[1]!.semVariacao).toBe('ambiguo')
    expect(p[2]!.semVariacao).toBe('ambiguo')
  })
})

describe('Resumo anual do patrimônio — encerramento em dezembro, crescimento contra dezembro anterior', () => {
  const dez = (ano: number, saldo: string, extra: Partial<PosicaoParaEvolucao> = {}) => pos({ periodoAno: ano, periodoMes: 12, saldo, ...extra })
  const anos = (posicoes: PosicaoParaEvolucao[], fonte: 'Ativos' | 'XP' | 'BTG' = 'Ativos') =>
    resumirAnosPatrimonio(calcularEvolucaoPatrimonial(posicoes)).find((f) => f.origem === fonte)!.anos

  it('crescimento em R$ e % = dezembro(Y) − dezembro(Y−1), em centavos exatos; meses intermediários não entram', () => {
    const r = anos([dez(2024, '1000.00'), pos({ periodoAno: 2025, periodoMes: 6, saldo: '99999.00' }), dez(2025, '1100.10')])
    expect(r[1]).toMatchObject({ ano: 2025, encerramento: 'fechado', encerramentoCentavos: 110010, mesesComPosicao: 2 })
    expect(r[1]!.crescimento!.centavos).toBe(10010)
    expect(r[1]!.crescimento!.percentual).toBeCloseTo(10.01, 8)
    expect(r[0]).toMatchObject({ ano: 2024, crescimento: null, semCrescimento: 'ano-anterior-sem-encerramento' })
  })

  it('ano sem dezembro: sem encerramento, sem crescimento e sem usar o último mês como base; o último mês é só referência', () => {
    const r = anos([dez(2025, '1000.00'), pos({ periodoAno: 2026, periodoMes: 8, saldo: '2000.00' })])
    expect(r[1]).toMatchObject({ ano: 2026, encerramento: 'sem-dezembro', encerramentoCentavos: null, ultimoMesComPosicao: 8, crescimento: null, semCrescimento: 'encerramento-indisponivel' })
  })

  it('dezembro anterior ausente (ano intermediário faltando) não é tratado como zero nem comparado a dois anos antes', () => {
    const r = anos([dez(2023, '1000.00'), dez(2025, '3000.00')])
    expect(r[1]).toMatchObject({ ano: 2025, crescimento: null, semCrescimento: 'ano-anterior-sem-encerramento' })
  })

  it('dezembro ambíguo (dois documentos Ativos) em qualquer dos anos: sem total e sem crescimento', () => {
    const r = anos([dez(2024, '1000.00'), dez(2025, '10.00'), dez(2025, '20.00', { documentoFisicoId: 'd2' })])
    expect(r[1]).toMatchObject({ encerramento: 'ambiguo', encerramentoCentavos: null, crescimento: null, semCrescimento: 'ambiguo' })
    const s = anos([dez(2024, '10.00'), dez(2024, '20.00', { documentoFisicoId: 'd2' }), dez(2025, '1000.00')])
    expect(s[1]).toMatchObject({ encerramento: 'fechado', crescimento: null, semCrescimento: 'ambiguo' })
  })

  it('titulares diferentes entre os dois dezembros: comparação recusada', () => {
    const xp = (ano: number, titular: string, doc: string, saldo: string) => dez(ano, saldo, { origem: 'XP', titular, documentoFisicoId: doc })
    const r = anos([xp(2024, 'Ana', 'a', '100.00'), xp(2025, 'Ana', 'b', '100.00'), xp(2025, 'Beto', 'c', '100.00')], 'XP')
    expect(r[1]).toMatchObject({ crescimento: null, semCrescimento: 'cobertura-diferente' })
  })

  it('BTG: contas diferentes entre os dois dezembros: comparação recusada', () => {
    const b = (ano: number, conta: string, doc: string) => dez(ano, '100.00', { origem: 'BTG', contaId: conta, documentoFisicoId: doc, identidadeAtivo: doc })
    const r = anos([b(2024, 'c1', 'a'), b(2025, 'c1', 'b'), b(2025, 'c2', 'c')], 'BTG')
    expect(r[1]).toMatchObject({ crescimento: null, semCrescimento: 'cobertura-diferente' })
  })

  it('base não positiva recusa o percentual; queda é crescimento negativo', () => {
    expect(anos([dez(2024, '0.00'), dez(2025, '10.00')])[1]).toMatchObject({ crescimento: null, semCrescimento: 'base-nao-positiva' })
    const r = anos([dez(2024, '200.00'), dez(2025, '150.00')])
    expect(r[1]!.crescimento).toEqual({ centavos: -5000, percentual: -25 })
  })

  it('fontes são resumidas separadamente e nunca somadas', () => {
    const r = resumirAnosPatrimonio(calcularEvolucaoPatrimonial([dez(2025, '10.00'), dez(2025, '20.00', { origem: 'BTG', documentoFisicoId: 'b' })]))
    expect(r.map((f) => [f.origem, f.anos[0]!.encerramentoCentavos])).toEqual([['Ativos', 1000], ['BTG', 2000]])
  })
})

describe('A composição da Evolução também junta grafias equivalentes', () => {
  it('Pós-Fixada e Pós-fixada viram uma fatia; o total do ponto é o mesmo', () => {
    const p = serie([pos({ subcategoria: 'Pós-Fixada', saldo: '100.00' }), pos({ subcategoria: 'Pós-Fixada', saldo: '50.00' }), pos({ subcategoria: 'Pós-fixada', saldo: '25.00' })])
    expect(p[0]!.totalCentavos).toBe(17500)
    expect(p[0]!.composicaoPorCategoria).toEqual([{ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada', centavos: 17500 }])
  })
})
