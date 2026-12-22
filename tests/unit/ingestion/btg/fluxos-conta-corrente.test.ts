import { describe, expect, it } from 'vitest'
import { CampoInesperadoBtgError, CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { detectarFormatoBtg } from '../../../../app/ingestion/btg/detectar.js'
import { classificarDescricaoFluxo, extrairFluxosContaCorrenteBtg } from '../../../../app/ingestion/btg/fluxos-conta-corrente.js'
import { construirBtgSintetico, type LinhaContaCorrenteSintetica } from './fixtures.js'

/** Fixtures 100% sintéticas: nomes de contraparte e fundos fictícios. */
const DIA = (d: number) => new Date(Date.UTC(2026, 2, d))
const PIX = 'TRANSFERÊNCIA A CRÉDITO VIA PIX - CONTRAPARTE FICTICIA 00000000000 BANCO TESTE'
const CIP = 'DÉBITO EM C/C VIA CIP - CONTRAPARTE FICTICIA 00000000000 BANCO TESTE'
const ENVIO = 'ENVIO TRANSFERÊNCIA - CONTRAPARTE FICTICIA'
const RECEBIMENTO = 'RECEBIMENTO TRANSFERÊNCIA - CONTRAPARTE FICTICIA'
const APLICACAO = '000000001 - AQUISICAO DE COTAS NO FUNDO TESTE CONF FI'
const RESGATE = '000000001 - RESGATE DE COTAS NO FUNDO TESTE CONF FI'
const EMISSAO = 'EMISSAO - LCA BANCO TESTE S.A. - VENC: 2027-03-02 XX0000000000'
const DIVIDENDO = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'

async function extrair(linhas: LinhaContaCorrenteSintetica[]) {
  const bytes = await construirBtgSintetico({ incluirContaCorrente: true, linhasContaCorrente: linhas })
  return extrairFluxosContaCorrenteBtg(bytes)
}

const linha = (dia: number, descricao: string, valor: number | string | null): LinhaContaCorrenteSintetica => ({
  data: DIA(dia),
  descricao,
  valor,
  saldo: 0
})

describe('classificação estrutural da descrição de fluxos de fronteira', () => {
  it.each([
    [PIX, 'pix'],
    [CIP, 'cip'],
    [ENVIO, 'transferencia-btg-envio'],
    [RECEBIMENTO, 'transferencia-btg-recebimento'],
    [APLICACAO, 'fundo-aplicacao'],
    [RESGATE, 'fundo-resgate'],
    [EMISSAO, 'renda-fixa-emissao']
  ])('forma documental fechada: %s', (descricao, meio) => {
    expect(classificarDescricaoFluxo(descricao)).toEqual({ situacao: 'fluxo', meio })
  })

  it('rendimento do saldo remunerado, proventos, bolsa e taxas são irrelevantes (nunca fluxo de fronteira)', () => {
    for (const d of ['CONTA REMUNERADA - RESGATE REMUNERAÇÃO DO SALDO', DIVIDENDO, 'LIQ BOLSA (Operacoes)- 01/03', 'TAXA REMUNERAÇÃO - BTC', 'Saldo Anterior']) {
      expect(classificarDescricaoFluxo(d)).toEqual({ situacao: 'irrelevante' })
    }
  })

  it('forma com aparência de fluxo mas não observada vira ignorada com motivo (nunca promovida em silêncio)', () => {
    expect(classificarDescricaoFluxo('TED RECEBIDA DE FULANO')).toEqual({ situacao: 'ignorada', motivo: 'forma-fluxo-nao-reconhecida' })
    expect(classificarDescricaoFluxo('TRANSFERÊNCIA A DÉBITO VIA PIX - X')).toEqual({ situacao: 'ignorada', motivo: 'forma-fluxo-nao-reconhecida' })
    expect(classificarDescricaoFluxo('RESGATE CDB BANCO TESTE')).toEqual({ situacao: 'ignorada', motivo: 'forma-renda-fixa-nao-observada' })
  })

  it('é ancorada no início: texto que apenas contém a forma nunca vira fluxo (no máximo ignorada, com motivo)', () => {
    expect(classificarDescricaoFluxo('PAGAMENTO COM SALDO - ENVIO TRANSFERÊNCIA - X').situacao).not.toBe('fluxo')
    expect(classificarDescricaoFluxo('ESTORNO 000000001 - AQUISICAO DE COTAS NO FUNDO X').situacao).not.toBe('fluxo')
  })
})

describe('extração dos fluxos de fronteira da Conta Corrente BTG', () => {
  it('extrai evidência documental: meio, data, sentido pelo sinal e valor absoluto, com proveniência; sem classificação', async () => {
    const r = await extrair([
      linha(1, 'Saldo Anterior', null),
      linha(2, PIX, 1500.5),
      linha(3, CIP, -300),
      linha(4, DIVIDENDO, 10),
      linha(5, APLICACAO, -20000),
      linha(6, RESGATE, 1493.54),
      linha(7, 'Saldo Final + Rendimento Provisionado de Saldo Remunerado', '-')
    ])
    expect(r.ignorados).toEqual([])
    expect(r.registros.map((x) => [x.meio, x.data, x.sentido, x.valor])).toEqual([
      ['pix', '2026-03-02', 'entrada', 1500.5],
      ['cip', '2026-03-03', 'saida', 300],
      ['fundo-aplicacao', '2026-03-05', 'saida', 20000],
      ['fundo-resgate', '2026-03-06', 'entrada', 1493.54]
    ])
    expect(r.registros.every((x) => x.provenancia.aba === 'Conta Corrente' && x.provenancia.linha > 0)).toBe(true)
    expect(r.registros[0]).not.toHaveProperty('titular')
    expect(r.registros[0]).not.toHaveProperty('classificacao')
  })

  it('nunca expõe a descrição verbatim: PIX/CIP/transferência não levam texto da contraparte; fundo e emissão levam só o ativo', async () => {
    const r = await extrair([
      linha(2, PIX, 100),
      linha(3, CIP, -100),
      linha(4, ENVIO, -100),
      linha(5, APLICACAO, -200),
      linha(6, RESGATE, 200),
      linha(7, EMISSAO, -300)
    ])
    expect(r.registros.map((x) => x.detalheAtivo)).toEqual([
      null,
      null,
      null,
      'TESTE CONF FI',
      'TESTE CONF FI',
      'LCA BANCO TESTE S.A. - VENC: 2027-03-02 XX0000000000'
    ])
    expect(JSON.stringify(r.registros)).not.toContain('CONTRAPARTE')
    expect(r.registros[0]).not.toHaveProperty('descricaoOriginal')
  })

  it('valores iguais e datas iguais seguem como fatos distintos (identidade posicional, sem deduplicação)', async () => {
    const r = await extrair([linha(2, PIX, 100), linha(2, PIX, 100)])
    expect(r.registros).toHaveLength(2)
    expect(new Set(r.registros.map((x) => x.provenancia.linha)).size).toBe(2)
  })

  it('o resultado não depende de nome de arquivo (a função só recebe bytes) e é determinístico', async () => {
    // Mesmos bytes (o gerador de xlsx grava metadados de criação, então duas gerações podem diferir em hash).
    const bytes = await construirBtgSintetico({ incluirContaCorrente: true, linhasContaCorrente: [linha(2, PIX, 100), linha(3, ENVIO, -50)] })
    expect(await extrairFluxosContaCorrenteBtg(bytes)).toEqual(await extrairFluxosContaCorrenteBtg(bytes))
  })

  it('valor ausente, zero ou não numérico em linha de fluxo é erro estrutural, nunca zero inventado', async () => {
    await expect(extrair([linha(2, PIX, 0)])).rejects.toBeInstanceOf(CampoInesperadoBtgError)
    await expect(extrair([linha(2, PIX, null)])).rejects.toBeInstanceOf(CampoInesperadoBtgError)
    await expect(extrair([linha(2, PIX, '-')])).rejects.toBeInstanceOf(CampoInesperadoBtgError)
  })

  it('sem a aba ou sem o bloco Movimentações: capacidade não encontrada', async () => {
    const semAba = await construirBtgSintetico({})
    await expect(extrairFluxosContaCorrenteBtg(semAba)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
    const semBloco = await construirBtgSintetico({ incluirContaCorrente: true, omitirBlocoMovimentacoes: true })
    await expect(extrairFluxosContaCorrenteBtg(semBloco)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
  })

  it('linha ignorada informa só motivo e proveniência (nunca valor)', async () => {
    const r = await extrair([linha(2, 'TED RECEBIDA DE FULANO', 999)])
    expect(r.registros).toEqual([])
    expect(r.ignorados).toEqual([{ provenancia: { aba: 'Conta Corrente', linha: expect.any(Number) }, motivo: 'forma-fluxo-nao-reconhecida' }])
  })
})

describe('detecção da capacidade fluxos-conta', () => {
  it('é detectada junto de renda-recebida (mesma estrutura) e ausente sem o bloco de movimentações', async () => {
    const com = await detectarFormatoBtg(await construirBtgSintetico({ incluirContaCorrente: true }))
    expect(com.reconhecido && com.capacidades.includes('fluxos-conta') && com.capacidades.includes('renda-recebida')).toBe(true)
    const sem = await detectarFormatoBtg(await construirBtgSintetico({ incluirContaCorrente: true, omitirBlocoMovimentacoes: true }))
    expect(sem.reconhecido && sem.capacidades.includes('fluxos-conta')).toBe(false)
  })
})
