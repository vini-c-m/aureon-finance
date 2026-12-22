import { describe, expect, it } from 'vitest'
import { detectarFormatoBtg } from '../../../../app/ingestion/btg/detectar.js'
import { CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { extrairRetornoFundosBtg } from '../../../../app/ingestion/btg/retorno-fundos.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, type CapaSintetica, type LinhaFundoSintetica } from './fixtures.js'

const CHAVE = new Uint8Array(32).fill(9)

const CAPA: CapaSintetica = {
  banco: CONTA_SINTETICA_A.banco,
  titular: 'TITULAR SINTETICO UM',
  agencia: CONTA_SINTETICA_A.agencia,
  conta: CONTA_SINTETICA_A.conta,
  periodoInicio: '01/03/26',
  periodoFim: '31/03/26',
  emitidoEm: '02/04/26 08:30'
}

function posicao(nome: string, anterior: number | '-', variacao: number, liquido: number): LinhaFundoSintetica {
  return {
    nomeAtivo: nome,
    dataReferencia: new Date(Date.UTC(2026, 2, 31)),
    saldoLiquidoAnterior: anterior,
    quantidadeCotas: 100,
    cotacaoAtual: 10,
    saldoBruto: liquido + 5,
    provisaoIr: 5,
    provisaoIof: '-',
    saldoLiquido: liquido,
    variacaoNominal: variacao
  }
}

async function base(opcoes: { capa?: CapaSintetica | undefined } = {}) {
  return construirBtgSintetico({
    incluirFundos: true,
    capa: 'capa' in opcoes ? opcoes.capa : CAPA,
    linhasFundos: [
      posicao('FUNDO ALFA CP - Classe CNPJ: 11.111.111/0001-11', 1000, 12.5, 1010),
      posicao('FUNDO BETA MM - Classe CNPJ: 22.222.222/0001-22', '-', 3, 2003)
    ],
    retornosFundos: [
      { fundo: 'FUNDO ALFA CP', benchmark: 'CDI', mes: [1.09, 1.05], ano: [4.66, 4.54], dozeMeses: [15.42, 14.83], movimentacoes: { aplicacoes: '-', resgates: 500 } },
      { fundo: 'FUNDO BETA MM', benchmark: '-', mes: [0.8, '-'], ano: [3.1, '-'], dozeMeses: ['-', '-'] }
    ]
  })
}

describe('extrairRetornoFundosBtg', () => {
  it('detecta a capacidade retorno-fundos pelo bloco Rentabilidade', async () => {
    const d = await detectarFormatoBtg(await base())
    expect(d.reconhecido && d.capacidades).toContain('retorno-fundos')
  })

  it('não detecta quando a aba Fundos não tem Rentabilidade', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true })
    const d = await detectarFormatoBtg(bytes)
    expect(d.reconhecido && d.capacidades).not.toContain('retorno-fundos')
  })

  it('extrai retornos publicados, benchmark e ausências declaradas (— ≠ zero)', async () => {
    const r = await extrairRetornoFundosBtg(await base(), CHAVE)
    expect(r.fundos).toHaveLength(2)
    const [alfa, beta] = r.fundos
    expect(alfa).toMatchObject({ benchmark: 'CDI', mes: { fundo: 1.09, benchmark: 1.05 }, dozeMeses: { fundo: 15.42, benchmark: 14.83 } })
    expect(beta?.benchmark).toBeNull()
    expect(beta?.mes).toEqual({ fundo: 0.8, benchmark: null })
    expect(beta?.dozeMeses).toEqual({ fundo: null, benchmark: null })
  })

  it('casa Posição e Movimentações por prefixo de nome; sem movimentação fica null (nunca zero)', async () => {
    const r = await extrairRetornoFundosBtg(await base(), CHAVE)
    const [alfa, beta] = r.fundos
    expect(alfa?.posicao).toMatchObject({ saldoAnterior: 1000, variacaoNominal: 12.5, saldoLiquido: 1010, dataReferencia: '2026-03-31' })
    expect(alfa?.aplicacoesLiquidas).toBeNull() // "-" declarado
    expect(alfa?.resgatesLiquidos).toBe(500)
    expect(beta?.posicao?.saldoAnterior).toBeNull()
    expect(beta?.aplicacoesLiquidas).toBeNull()
    expect(beta?.resgatesLiquidos).toBeNull()
  })

  it('não casa quando o prefixo é ambíguo (dois candidatos)', async () => {
    const bytes = await construirBtgSintetico({
      incluirFundos: true,
      capa: CAPA,
      linhasFundos: [posicao('FUNDO X A - Classe', 1, 1, 10), posicao('FUNDO X B - Classe', 1, 1, 20)],
      retornosFundos: [{ fundo: 'FUNDO X', benchmark: '-', mes: [1, '-'], ano: [1, '-'], dozeMeses: [1, '-'] }]
    })
    const r = await extrairRetornoFundosBtg(bytes, CHAVE)
    expect(r.fundos[0]?.posicao).toBeNull()
  })

  it('lê período, emissão e identidade opaca/mascarada da conta', async () => {
    const r = await extrairRetornoFundosBtg(await base(), CHAVE)
    expect(r.documento).toMatchObject({
      periodoInicio: '2026-03-01',
      periodoFim: '2026-03-31',
      emitidoEm: '2026-04-02 08:30'
    })
    expect(r.documento.contaId).toMatch(/^[0-9a-f]{64}$/)
    expect(r.documento.contaMascarada).toBe('•••223')
    const serializado = JSON.stringify(r.documento)
    expect(serializado).not.toContain(CONTA_SINTETICA_A.conta)
    expect(serializado).not.toContain(CONTA_SINTETICA_A.agencia)
  })

  it('nunca lê nem expõe o nome do titular da Capa (só identidade opaca/mascarada)', async () => {
    const r = await extrairRetornoFundosBtg(await base(), CHAVE)
    expect(Object.keys(r.documento).some((k) => /titular/i.test(k))).toBe(false)
    expect(JSON.stringify(r)).not.toContain('TITULAR SINTETICO UM')
  })

  it('percentual não numérico é erro explícito', async () => {
    const bytes = await construirBtgSintetico({
      incluirFundos: true,
      capa: CAPA,
      linhasFundos: [posicao('FUNDO A', 1, 1, 10)],
      retornosFundos: [{ fundo: 'FUNDO A', benchmark: '-', mes: ['abc' as unknown as number, '-'], ano: [1, '-'], dozeMeses: [1, '-'] }]
    })
    await expect(extrairRetornoFundosBtg(bytes, CHAVE)).rejects.toThrow()
  })

  it('sem Rentabilidade → CapacidadeNaoEncontradaError', async () => {
    const bytes = await construirBtgSintetico({ incluirFundos: true, capa: CAPA })
    await expect(extrairRetornoFundosBtg(bytes, CHAVE)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
  })
})
