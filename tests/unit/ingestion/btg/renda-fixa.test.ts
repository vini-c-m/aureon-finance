import { describe, expect, it } from 'vitest'
import { CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { extrairPosicaoRendaFixaBtg } from '../../../../app/ingestion/btg/renda-fixa.js'
import { construirBtgSintetico, type LinhaRendaFixaSintetica } from './fixtures.js'

const DEBENTURE: LinhaRendaFixaSintetica = {
  classeAtivo: 'Debênture',
  emissor: 'EMISSOR TESTE S.A',
  ativo: 'DEB-TEST01',
  emissao: new Date(Date.UTC(2023, 4, 14)),
  vencimento: new Date(Date.UTC(2043, 4, 14)),
  liquidez: 'Não',
  diasCarenciaLiquidez: '-',
  dataInicialLiquidez: '-',
  taxa: 'IPCA + 8,20%',
  quantidade: 20,
  preco: 1316.63,
  saldoBruto: 26332.6
}

const LCA: LinhaRendaFixaSintetica = {
  classeAtivo: 'LCA',
  emissor: 'BANCO TESTE S A',
  ativo: 'LCA-TEST02',
  emissao: new Date(Date.UTC(2026, 2, 1)),
  vencimento: new Date(Date.UTC(2027, 2, 1)),
  liquidez: 'Não',
  diasCarenciaLiquidez: '-',
  dataInicialLiquidez: '-',
  taxa: '90,00% do CDI',
  quantidade: 20,
  preco: 1010.41,
  saldoBruto: 20208.17
}

describe('extrairPosicaoRendaFixaBtg', () => {
  it('extrai posições de um único bloco de classe, ignorando cabeçalho/banner/total', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: true, linhasRendaFixa: [DEBENTURE] })
    const resultado = await extrairPosicaoRendaFixaBtg(bytes)

    expect(resultado.registros).toHaveLength(1)
    expect(resultado.registros[0]?.classeAtivo).toBe('Debênture')
    expect(resultado.registros[0]?.nomeAtivo).toBe('EMISSOR TESTE S.A')
    expect(resultado.registros[0]?.codigoAtivo).toBe('DEB-TEST01')
    expect(resultado.registros.some((r) => r.nomeAtivo.toLowerCase().includes('total'))).toBe(false)
  })

  it('classe do ativo vem do banner do bloco ("Posição > {classe}") — nunca inferida do nome/código', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: true, linhasRendaFixa: [DEBENTURE, LCA] })
    const resultado = await extrairPosicaoRendaFixaBtg(bytes)

    expect(resultado.registros).toHaveLength(2)
    const porClasse = new Map(resultado.registros.map((r) => [r.codigoAtivo, r.classeAtivo]))
    expect(porClasse.get('DEB-TEST01')).toBe('Debênture')
    expect(porClasse.get('LCA-TEST02')).toBe('LCA')
  })

  it('extrai múltiplos blocos de classes diferentes na mesma aba (Debênture + LCA, como no exemplar real de titular A)', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: true, linhasRendaFixa: [DEBENTURE, LCA] })
    const resultado = await extrairPosicaoRendaFixaBtg(bytes)
    expect(resultado.registros.map((r) => r.classeAtivo).sort()).toEqual(['Debênture', 'LCA'])
  })

  it('datas nativas (Emissão/Vencimento) viram ISO yyyy-mm-dd', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: true, linhasRendaFixa: [DEBENTURE] })
    const resultado = await extrairPosicaoRendaFixaBtg(bytes)
    expect(resultado.registros[0]?.dataEmissao).toBe('2023-05-14')
    expect(resultado.registros[0]?.dataVencimento).toBe('2043-05-14')
  })

  it('"-" em Dias de carência/Data inicial de liquidez vira null, nunca 0 ou data inventada', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: true, linhasRendaFixa: [DEBENTURE] })
    const resultado = await extrairPosicaoRendaFixaBtg(bytes)
    expect(resultado.registros[0]?.diasCarenciaLiquidez).toBeNull()
    expect(resultado.registros[0]?.dataInicialLiquidez).toBeNull()
  })

  it('Taxa Média Ponderada preserva o texto bruto, nunca decompõe índice/spread', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: true, linhasRendaFixa: [DEBENTURE, LCA] })
    const resultado = await extrairPosicaoRendaFixaBtg(bytes)
    const taxas = resultado.registros.map((r) => r.taxa).sort()
    expect(taxas).toEqual(['90,00% do CDI', 'IPCA + 8,20%'])
  })

  it('preserva proveniência estrutural (aba + linha)', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: true, linhasRendaFixa: [DEBENTURE] })
    const resultado = await extrairPosicaoRendaFixaBtg(bytes)
    expect(resultado.registros[0]?.provenancia.aba).toBe('Renda Fixa')
    expect(resultado.registros[0]?.provenancia.linha).toBeGreaterThan(0)
  })

  it('rejeita arquivo sem nenhum bloco "Posição > {Classe}" em vez de extrair "melhor esforço"', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: false })
    await expect(extrairPosicaoRendaFixaBtg(bytes)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
  })

  it('determinístico: duas execuções produzem exatamente o mesmo resultado', async () => {
    const bytes = await construirBtgSintetico({ incluirRendaFixa: true, linhasRendaFixa: [DEBENTURE, LCA] })
    const a = await extrairPosicaoRendaFixaBtg(bytes)
    const b = await extrairPosicaoRendaFixaBtg(bytes)
    expect(a).toEqual(b)
  })
})
