import { describe, expect, it } from 'vitest'
import { extrairEscopoFaturaC6, periodoParcialDaAbaC6, vencimentoDerivadoC6 } from '../../../app/ingestion/c6-fatura/escopo.js'
import { extrairEscopoFaturaItau } from '../../../app/ingestion/itau-fatura/escopo.js'
import { extrairFaturaItau } from '../../../app/ingestion/itau-fatura/extrair.js'
import type { RegistroExtraidoFaturaC6 } from '../../../app/domain/registro-extraido.js'
import { CABECALHO_PADRAO, TITULO_CORRENTE, construirPaginasSinteticas, linhaPortador, linhaTransacao } from './itau-fatura/fixtures.js'

/**
 * Escopo das faturas (evidência por campo): Itaú declara Vencimento/Emissão/cartão de forma explícita e a compra só traz dd/mm;
 * C6 não declara período (só o nome da aba, sem ano) e o cartão só pelos quatro últimos dígitos. Nenhum ano/mês é atribuído
 * a compra nenhuma, e k/n, valor e nome de arquivo nunca são prova de competência.
 */
const bytes = new TextEncoder().encode('bytes-de-teste')

async function itau(cabecalho: string[][], compras: string[][]) {
  const paginas = construirPaginasSinteticas([
    { esquerda: cabecalho, direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE', '1111'), CABECALHO_PADRAO, ...compras] }
  ])
  const r = await extrairFaturaItau(bytes, paginas)
  return extrairEscopoFaturaItau(paginas, r.lancamentosCorrentes)
}

const SINAIS = [['Titular'], ['Cartão 1234.XXXX.XXXX.5678']]
const CAB_OK = [...SINAIS, ['Postagem: 02/03/2026'], ['Vencimento: 10/03/2026'], ['Emissão: 01/03/2026'], ['Previsão prox. Fechamento: 01/04/2026'], ['Vencimento 10/03/2026']]
const COMPRAS = [linhaTransacao('05/02', 'LOJA UM', '10,00'), linhaTransacao('06/02', 'LOJA DOIS', '20,00', '02/03')]

describe('escopo da fatura Itaú — evidência por campo', () => {
  it('período e cartão explícitos: registrado com vencimento, emissão e cartão; compras sem ano nem mês atribuídos', async () => {
    const e = await itau(CAB_OK, COMPRAS)
    expect(e).toMatchObject({
      instituicao: 'itau',
      estado: 'registrado',
      motivo: null,
      identidadeEvidencia: 'explicita',
      periodoEvidencia: 'explicita',
      periodoTipo: 'vencimento',
      periodoReferencia: '2026-03-10',
      emissaoDeclarada: '2026-03-01',
      cartoesBrutos: ['1234.5678'],
      itensQuantidade: 2,
      itensTotalCentavos: 3000
    })
    // A compra continua dd/mm: nenhum ano/mês foi inferido; a parcela k/n só entra no conteúdo, nunca no período.
    expect(e.itensMaterial!.some((m) => m.includes('05/02'))).toBe(true)
    expect(e.itensMaterial!.some((m) => m.includes('02/03'))).toBe(true)
    expect(JSON.stringify(e)).not.toMatch(/2025|competencia/)
  })

  it('virada de ano: vencimento em janeiro com compras de dezembro — a referência é o vencimento declarado; a compra segue sem ano', async () => {
    const cab = [...SINAIS, ['Vencimento: 10/01/2027'], ['Emissão: 28/12/2026']]
    const e = await itau(cab, [linhaTransacao('28/12', 'LOJA DEZ', '15,00')])
    expect(e).toMatchObject({ estado: 'registrado', periodoReferencia: '2027-01-10', emissaoDeclarada: '2026-12-28' })
    expect(e.itensMaterial![0]).toContain('28/12')
  })

  it('emissão depois do vencimento: bloqueado (datas incoerentes), nunca avaliado', async () => {
    const e = await itau([...SINAIS, ['Vencimento: 10/03/2026'], ['Emissão: 11/03/2026']], COMPRAS)
    expect(e).toMatchObject({ estado: 'bloqueado', motivo: 'datas-incoerentes', itensMaterial: null, periodoReferencia: null })
  })

  it('duas emissões distintas, dois vencimentos distintos, dois cartões distintos ou data inexistente: bloqueado', async () => {
    expect((await itau([...SINAIS, ['Vencimento: 10/03/2026'], ['Emissão: 01/03/2026'], ['Emissão: 02/03/2026']], COMPRAS)).motivo).toBe('emissao-ambigua')
    expect((await itau([...SINAIS, ['Vencimento: 10/03/2026'], ['Vencimento 11/03/2026'], ['Emissão: 01/03/2026']], COMPRAS)).motivo).toBe('vencimento-ambiguo')
    expect((await itau([['Titular'], ['Cartão 1234.XXXX.XXXX.5678'], ['Cartão 1234.XXXX.XXXX.9999'], ['Vencimento: 10/03/2026'], ['Emissão: 01/03/2026']], COMPRAS)).motivo).toBe('cartao-ambiguo')
    expect((await itau([...SINAIS, ['Vencimento: 31/02/2026'], ['Emissão: 01/03/2026']], COMPRAS)).motivo).toBe('vencimento-ambiguo')
  })

  it('sem vencimento: indeterminado (período ausente); sem cartão: indeterminado (identidade ausente) — nunca avaliados', async () => {
    const semVenc = await itau([...SINAIS, ['Emissão: 01/03/2026']], COMPRAS)
    expect(semVenc).toMatchObject({ estado: 'indeterminado', motivo: 'periodo-ausente', periodoReferencia: null, itensMaterial: null })
    // O detector exige o cartão no cabeçalho; o escopo é avaliado sobre páginas SEM a linha do cartão para provar o estado.
    const comCartao = construirPaginasSinteticas([{ esquerda: CAB_OK, direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE', '1111'), CABECALHO_PADRAO, ...COMPRAS] }])
    const { lancamentosCorrentes } = await extrairFaturaItau(bytes, comCartao)
    const semCartaoPaginas = construirPaginasSinteticas([{ esquerda: [['Titular'], ['Vencimento: 10/03/2026'], ['Emissão: 01/03/2026']], direita: [] }])
    const semCartao = extrairEscopoFaturaItau(semCartaoPaginas, lancamentosCorrentes)
    expect(semCartao).toMatchObject({ estado: 'indeterminado', motivo: 'identidade-ausente', identidadeEvidencia: 'ausente', itensMaterial: null })
  })

  it('finais de portador dos lançamentos corroboram a identidade parcial (só o final, em memória); sem portador, nenhum', async () => {
    expect((await itau(CAB_OK, COMPRAS)).portadoresBrutos).toEqual(['1111'])
    const paginas = construirPaginasSinteticas([{ esquerda: CAB_OK, direita: [[TITULO_CORRENTE], CABECALHO_PADRAO, ...COMPRAS] }])
    const r = await extrairFaturaItau(bytes, paginas)
    expect(extrairEscopoFaturaItau(paginas, r.lancamentosCorrentes).portadoresBrutos).toEqual([])
  })

  it('a mesma referência declarada não depende do valor, da descrição nem de k/n das compras', async () => {
    const a = await itau(CAB_OK, COMPRAS)
    const b = await itau(CAB_OK, [linhaTransacao('05/02', 'OUTRA LOJA', '99,99', '05/12')])
    expect([a.periodoReferencia, a.cartoesBrutos]).toEqual([b.periodoReferencia, b.cartoesBrutos])
  })
})

function registroC6(over: Partial<RegistroExtraidoFaturaC6> = {}): RegistroExtraidoFaturaC6 {
  return {
    documentoFisicoId: 'x',
    provenancia: { aba: 'a', linha: 3 },
    dataCompra: '2026-02-10',
    finalCartao: '1111',
    categoriaEmissor: null,
    descricao: 'LOJA',
    parcela: { tipo: 'unica', textoOriginal: 'Única' },
    valorDolares: 0,
    cotacaoReais: 0,
    internacional: false,
    valorReais: 50,
    sinalValor: 'Positivo',
    ...over
  }
}

describe('escopo da fatura C6 — evidência por campo', () => {
  it('nome da aba "dia de mês" é o vencimento: o ano sai das compras; o documento segue indeterminado porque a identidade do cartão é só parcial', () => {
    const e = extrairEscopoFaturaC6([registroC6(), registroC6({ finalCartao: '2222', valorReais: 25.5 })], '10 de Março')
    expect(e).toMatchObject({
      instituicao: 'c6',
      estado: 'indeterminado',
      motivo: 'identidade-insuficiente',
      periodoEvidencia: 'parcial',
      periodoParcial: '03-10',
      periodoTipo: 'vencimento',
      periodoReferencia: '2026-03-10',
      identidadeEvidencia: 'parcial',
      cartoesBrutos: ['1111', '2222'],
      itensQuantidade: 2,
      itensTotalCentavos: 7550,
      itensMaterial: null
    })
  })

  it('aba sem o padrão: período ausente', () => {
    expect(extrairEscopoFaturaC6([registroC6()], 'Planilha1')).toMatchObject({ estado: 'indeterminado', motivo: 'periodo-ausente', periodoParcial: null, periodoEvidencia: 'ausente' })
    expect(periodoParcialDaAbaC6('5 de Janeiro')).toBe('01-05')
    expect(periodoParcialDaAbaC6('31 de Fevereiro de 2026')).toBeNull()
  })

  it('virada de ano e parcelas: compras de anos anteriores e k/n não mudam o ano; ele vem da última compra', () => {
    const e = extrairEscopoFaturaC6(
      [
        registroC6({ dataCompra: '2025-12-30', parcela: { tipo: 'parcelada', parcelaAtual: 1, totalParcelas: 10, textoOriginal: '1/10' } }),
        registroC6({ dataCompra: '2025-09-15', parcela: { tipo: 'parcelada', parcelaAtual: 6, totalParcelas: 10, textoOriginal: '6/10' } }),
        registroC6({ dataCompra: '2026-01-02' })
      ],
      '05 de Janeiro'
    )
    expect(e).toMatchObject({ estado: 'indeterminado', periodoReferencia: '2026-01-05', periodoTipo: 'vencimento', periodoParcial: '01-05' })
  })

  it('vencimento em janeiro com a última compra em dezembro: o ano é o seguinte', () => {
    expect(vencimentoDerivadoC6('01-10', ['2025-11-20', '2025-12-28'])).toBe('2026-01-10')
  })

  it('ano ambíguo ou inconsistente mantém a competência indeterminada', () => {
    // compra depois do vencimento (em qualquer ano candidato a distância fica fora da janela)
    expect(vencimentoDerivadoC6('03-10', ['2026-03-20'])).toBeNull()
    // só parcelas antigas: a última compra está a mais de 45 dias do vencimento
    expect(vencimentoDerivadoC6('03-10', ['2025-06-15', '2025-09-01'])).toBeNull()
    // dia inexistente no ano candidato
    expect(vencimentoDerivadoC6('02-29', ['2026-02-10'])).toBeNull()
    expect(vencimentoDerivadoC6(null, ['2026-02-10'])).toBeNull()
    expect(vencimentoDerivadoC6('03-10', [])).toBeNull()
    expect(vencimentoDerivadoC6('03-10', ['2026-02-3x'])).toBeNull()
    const e = extrairEscopoFaturaC6([registroC6({ dataCompra: '2026-03-20' })], '10 de Março')
    expect(e).toMatchObject({ estado: 'indeterminado', motivo: 'periodo-sem-ano', periodoReferencia: null, periodoTipo: null })
  })

  it('final de cartão ilegível ou fatura sem lançamentos: bloqueado', () => {
    expect(extrairEscopoFaturaC6([registroC6({ finalCartao: '12' })], '10 de Março')).toMatchObject({ estado: 'bloqueado', motivo: 'cartao-ilegivel' })
    expect(extrairEscopoFaturaC6([], '10 de Março')).toMatchObject({ estado: 'bloqueado', motivo: 'sem-lancamentos' })
  })

  it('a extração não conhece nome de arquivo nem valor como prova: mesma entrada estrutural, mesmo escopo', () => {
    const a = extrairEscopoFaturaC6([registroC6({ valorReais: 10 })], '10 de Março')
    const b = extrairEscopoFaturaC6([registroC6({ valorReais: 10 })], '10 de Março')
    expect(a).toEqual(b)
  })
})
