import { describe, expect, it } from 'vitest'
import { extrairFaturaItau } from '../../../../app/ingestion/itau-fatura/extrair.js'
import { itensDeLancamento } from '../../../../app/ingestion/itau-fatura/estrutura.js'
import { avaliarIntegridadeImportacao } from '../../../../app/application/integridade-importacao.js'
import type { ProcessarArquivoResult } from '../../../../app/application/ipc-contract.js'
import { CABECALHO_PADRAO, TITULO_CORRENTE, TITULO_PARCELADAS, construirPaginasSinteticas, linhaPortador, linhasSinaisDeteccao, linhaTransacao } from './fixtures.js'

/** A fatura Itaú nunca é declarada integral com lançamento não lido. Dados 100% sintéticos. */
const bytes = new TextEncoder().encode('bytes ficticios')
const total = (v: string) => ['L', 'Total dos lançamentos atuais', v]
async function ler(linhas: string[][], capa: string[][] = []) {
  return extrairFaturaItau(bytes, construirPaginasSinteticas([{ esquerda: [...linhasSinaisDeteccao(), ...capa], direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE'), CABECALHO_PADRAO, ...linhas] }]))
}
const nivel = (r: Awaited<ReturnType<typeof ler>>) =>
  avaliarIntegridadeImportacao({ reconhecido: true, modelo: 'fatura-itau', formato: 'F', lancamentosCorrentesPreparados: 1, parcelasFuturasIdentificadas: 0, portadoresIdentificados: 1, reaproveitado: false, conferencia: r.documento.conferencia } as ProcessarArquivoResult)

describe('Leitura segura da linha', () => {
  it('ícone à esquerda da data e data fundida ao nome são lidos, e não são engolidos pelo lançamento anterior', async () => {
    const r = await ler([linhaTransacao('10/02', 'LOJA UM', '100,00'), ['@', '11/02', 'LOJA DOIS', '200,00'], ['ALIMENTACAO .CIDADE'], ['12/02 LOJA TRES', '300,00'], ['13/02LOJA QUATRO', '01/03', '400,00'], total('1.000,00')])
    expect(r.lancamentosCorrentes.map((l) => [l.dataBruta, l.estabelecimento, l.valorReais, l.linhaComplementar, l.parcela?.textoOriginal ?? null])).toEqual([
      ['10/02', 'LOJA UM', 100, null, null],
      ['11/02', 'LOJA DOIS', 200, 'ALIMENTACAO .CIDADE', null],
      ['12/02', 'LOJA TRES', 300, null, null],
      ['13/02', 'LOJA QUATRO', 400, null, '01/03']
    ])
    expect(r.documento.conferencia).toEqual({ estado: 'exata', diferencaCentavos: 0, linhasNaoInterpretadas: 0, subtotaisDivergentes: 0 })
    expect(nivel(r)?.nivel).toBe('integral')
  })
  it('não adivinha: data inválida, número no lugar do nome, rótulo com dígito ou sem valor no fim', () => {
    expect(itensDeLancamento(['@', '45/13', 'LOJA', '1,00'])).toBeNull()
    expect(itensDeLancamento(['10/02/2026', 'LOJA', '1,00'])).toBeNull()
    expect(itensDeLancamento(['10/02 15', '1,00'])).toBeNull()
    expect(itensDeLancamento(['A1', '10/02', 'LOJA', '1,00'])).toBeNull()
    expect(itensDeLancamento(['10/02', 'LOJA', 'R$ 1,00'])).toBeNull()
    expect(itensDeLancamento(['10/02', 'LOJA', '- 1,00'])).toEqual(['10/02', 'LOJA', '- 1,00'])
  })
})

describe('Conferência com o documento', () => {
  it('forma não interpretável nunca vira integral: a diferença exata é declarada', async () => {
    for (const linha of [['11-02', 'LOJA DOIS', '200,00'], ['11 / 02', 'LOJA DOIS', '200,00'], ['LOJA DOIS', '200,00']]) {
      const r = await ler([linhaTransacao('10/02', 'LOJA UM', '100,00'), linha, total('300,00')])
      expect(r.lancamentosCorrentes).toHaveLength(1) // nada inventado
      expect(r.documento.conferencia).toMatchObject({ estado: 'divergente', diferencaCentavos: 20_000, linhasNaoInterpretadas: 1 })
      expect(nivel(r)).toMatchObject({ nivel: 'parcial', mensagem: expect.stringContaining('R$ 200,00 abaixo') })
    }
  })
  it('sem total impresso, o indício de linha não lida basta para não declarar integral', async () => {
    const r = await ler([linhaTransacao('10/02', 'LOJA UM', '100,00'), ['11-02', 'LOJA DOIS', '200,00']])
    expect(r.documento.conferencia).toMatchObject({ estado: 'nao-comprovada', diferencaCentavos: null, linhasNaoInterpretadas: 1 })
    expect(nivel(r)).toMatchObject({ nivel: 'parcial', mensagem: expect.stringContaining('1 linha parece ser lançamento') })
  })
  it('sem total impresso, o subtotal do cartão que não fecha também impede', async () => {
    const r = await ler([linhaTransacao('10/02', 'LOJA UM', '100,00'), ['Lançamentos no cartão (final 1111)', '300,00']])
    expect(r.documento.conferencia).toMatchObject({ estado: 'nao-comprovada', subtotaisDivergentes: 1 })
    expect(nivel(r)?.nivel).toBe('parcial')
  })
  it('sem total e sem nenhum indício, o comportamento anterior é preservado', async () => {
    const r = await ler([linhaTransacao('10/02', 'LOJA UM', '100,00'), ['ALIMENTACAO .CIDADE'], ['Lançamentos no cartão (final 1111)', '100,00']])
    expect(r.documento.conferencia?.estado).toBe('sem-total')
    expect(nivel(r)?.nivel).toBe('integral')
  })
  it('soma acima do impresso pede conferência', async () => {
    const r = await ler([linhaTransacao('10/02', 'LOJA UM', '100,00'), total('90,00')])
    expect(nivel(r)).toMatchObject({ nivel: 'exige-conferencia', mensagem: expect.stringContaining('R$ 10,00 acima') })
  })
  it('crédito, IOF e linhas internacionais de conversão entram na conta sem falso indício', async () => {
    const r = await ler([
      linhaTransacao('10/02', 'LOJA UM', '100,00'),
      linhaTransacao('11/02', 'ESTORNO LOJA', '- 5,00'),
      ['Lançamentos internacionais'],
      linhaPortador('PESSOA TESTE'),
      linhaTransacao('12/02', 'SHOP NY', '50,00'),
      ['NEW YORK', '10,00', 'USD', '10,00'],
      ['Dólar de Conversão R$', '5,00'],
      ['Total transações inter. em R$', '50,00'],
      ['Repasse de IOF em R$ 1,75'],
      ['Total lançamentos inter. em R$', '51,75'],
      total('146,75')
    ])
    expect(r.documento.conferencia).toEqual({ estado: 'exata', diferencaCentavos: 0, linhasNaoInterpretadas: 0, subtotaisDivergentes: 0 })
  })
  it('usa os lançamentos atuais, nunca o total a pagar; saldo anterior, pagamento e limites não contam', async () => {
    const r = await ler(
      [linhaTransacao('10/02', 'LOJA UM', '100,00'), total('100,00'), ['Limite total de crédito', '90.000,00'], [TITULO_PARCELADAS], CABECALHO_PADRAO, linhaTransacao('10/03', 'PARCELADA', '50,00'), ['Próxima fatura', '50,00']],
      [['Total da fatura anterior', '500,00'], ['Pagamento efetuado em 01/02/2026', '- 400,00'], ['Saldo financiado', '100,00'], ['Lançamentos atuais', '100,00'], ['=', 'Total desta fatura', '200,00']]
    )
    expect(r.documento).toMatchObject({ totalFaturaCentavos: 20_000, conferencia: { estado: 'exata', linhasNaoInterpretadas: 0 } })
  })
  it('totais impressos que se contradizem não servem de prova', async () => {
    const r = await ler([linhaTransacao('10/02', 'LOJA UM', '100,00'), total('130,00'), total('140,00')])
    expect(r.documento.conferencia).toMatchObject({ estado: 'nao-comprovada', diferencaCentavos: null })
    expect(nivel(r)).toMatchObject({ nivel: 'parcial', mensagem: expect.stringContaining('se contradizem') })
    // o total do detalhamento prevalece sobre o da capa; a capa só serve na falta dele
    expect((await ler([linhaTransacao('10/02', 'LOJA UM', '100,00'), total('100,00')], [['Lançamentos atuais', '130,00']])).documento.conferencia?.estado).toBe('exata')
    expect((await ler([linhaTransacao('10/02', 'LOJA UM', '100,00')], [['Lançamentos atuais', '130,00']])).documento.conferencia).toMatchObject({ estado: 'divergente', diferencaCentavos: 3000 })
  })
})
