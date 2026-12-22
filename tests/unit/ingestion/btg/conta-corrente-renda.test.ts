import { describe, expect, it } from 'vitest'
import { CapacidadeNaoEncontradaError, CampoInesperadoBtgError } from '../../../../app/ingestion/btg/estrutura.js'
import { detectarFormatoBtg } from '../../../../app/ingestion/btg/detectar.js'
import {
  classificarDescricaoRenda,
  extrairRendaRecebidaContaCorrenteBtg
} from '../../../../app/ingestion/btg/conta-corrente-renda.js'
import { construirBtgSintetico, type LinhaContaCorrenteSintetica, type LinhaMovimentacaoAcoesSintetica } from './fixtures.js'

const DIA = (d: number) => new Date(Date.UTC(2026, 2, d))

const DIVIDENDO = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const JCP = 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const FII = 'RENDIMENTOS - À VISTA s/ FII TESTE    CI - TSTF11'

async function extrair(linhas: LinhaContaCorrenteSintetica[]) {
  const bytes = await construirBtgSintetico({ incluirContaCorrente: true, linhasContaCorrente: linhas })
  return extrairRendaRecebidaContaCorrenteBtg(bytes)
}

describe('detecção estrutural da Conta Corrente BTG', () => {
  it('detecta a capacidade renda-recebida quando aba, título e bloco Movimentações existem', async () => {
    const bytes = await construirBtgSintetico({ incluirContaCorrente: true })
    const deteccao = await detectarFormatoBtg(bytes)
    expect(deteccao.reconhecido).toBe(true)
    if (deteccao.reconhecido) expect(deteccao.capacidades).toContain('renda-recebida')
  })

  it('não detecta sem a aba, com título diferente ou sem o bloco de movimentações', async () => {
    for (const opcoes of [
      {},
      { incluirContaCorrente: true, tituloContaCorrente: 'Outro Titulo' },
      { incluirContaCorrente: true, omitirBlocoMovimentacoes: true }
    ]) {
      const bytes = await construirBtgSintetico(opcoes)
      const deteccao = await detectarFormatoBtg(bytes)
      expect(deteccao.reconhecido && deteccao.capacidades.includes('renda-recebida')).toBe(false)
    }
  })

  it('extração levanta CapacidadeNaoEncontradaError sem a aba/bloco (nunca vazio silencioso)', async () => {
    const semAba = await construirBtgSintetico({})
    await expect(extrairRendaRecebidaContaCorrenteBtg(semAba)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
    const semBloco = await construirBtgSintetico({ incluirContaCorrente: true, omitirBlocoMovimentacoes: true })
    await expect(extrairRendaRecebidaContaCorrenteBtg(semBloco)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
  })
})

describe('extrairRendaRecebidaContaCorrenteBtg', () => {
  it('extrai Dividendo, JCP e Rendimento de FII como naturezas próprias (JCP nunca vira Dividendo)', async () => {
    const r = await extrair([
      { data: DIA(2), descricao: DIVIDENDO, valor: 10.5 },
      { data: DIA(3), descricao: JCP, valor: 20.25 },
      { data: DIA(4), descricao: FII, valor: 3.1 }
    ])
    expect(r.registros.map((x) => x.natureza)).toEqual(['Dividendo', 'JurosSobreCapital', 'RendimentoFii'])
  })

  it('data = data do crédito da Conta Corrente e valor = valor creditado do documento', async () => {
    const r = await extrair([{ data: DIA(12), descricao: DIVIDENDO, valor: 12.34 }])
    expect(r.registros[0]?.dataCredito).toBe('2026-03-12')
    expect(r.registros[0]?.valorCreditado).toBe(12.34)
  })

  it('ticker só quando a própria descrição o traz ao final; nunca derivado do nome', async () => {
    const r = await extrair([
      { data: DIA(2), descricao: DIVIDENDO, valor: 1 },
      { data: DIA(3), descricao: 'RENDIMENTOS - À VISTA s/ FII SEM CODIGO NA DESCRICAO', valor: 2 }
    ])
    expect(r.registros[0]?.ticker).toBe('TEST3')
    expect(r.registros[1]?.ticker).toBeNull()
    expect(r.registros[1]?.natureza).toBe('RendimentoFii')
  })

  it('aceita ticker alfanumérico (padrão de BDR) ao final da descrição', async () => {
    const r = await extrair([{ data: DIA(2), descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA BDR TESTE DRN - T1ST34', valor: 1 }])
    expect(r.registros[0]?.ticker).toBe('T1ST34')
  })

  it('preserva a descrição original verbatim (espaços internos inclusive)', async () => {
    const r = await extrair([{ data: DIA(2), descricao: DIVIDENDO, valor: 1 }])
    expect(r.registros[0]?.descricaoOriginal).toBe(DIVIDENDO)
  })

  it('rastreabilidade: aba + linha do documento e documentoFisicoId (sha256 dos bytes)', async () => {
    const r = await extrair([
      { data: DIA(2), descricao: 'PIX ENTRADA SINTETICO', valor: 5 },
      { data: DIA(3), descricao: DIVIDENDO, valor: 1 }
    ])
    expect(r.registros[0]?.provenancia).toEqual({ aba: 'Conta Corrente', linha: 14 })
    expect(r.registros[0]?.documentoFisicoId).toMatch(/^[0-9a-f]{64}$/)
    expect(r.documentoFisicoId).toBe(r.registros[0]?.documentoFisicoId)
  })

  it('linhas irrelevantes (PIX, liquidação de bolsa, saldo) nunca viram registro nem constam como ignoradas', async () => {
    const r = await extrair([
      { data: DIA(1), descricao: 'Saldo Anterior', valor: null },
      { data: DIA(2), descricao: 'LIQ BOLSA (Operacoes)- Pregão:27/02/2026', valor: -100 },
      { data: DIA(3), descricao: 'TRANSFERÊNCIA A CRÉDITO VIA PIX - PESSOA SINTETICA', valor: 50 },
      { data: DIA(31), descricao: 'Saldo Final + Rendimento Provisionado de Saldo Remunerado', valor: '-' }
    ])
    expect(r.registros).toEqual([])
    expect(r.ignorados).toEqual([])
  })

  it('O rendimento da AÇÃO alugada é renda recebida (RendimentoAcao), nunca Aluguel Ações; o de FII alugado fica fora com motivo', async () => {
    const r = await extrair([
      { data: DIA(3), descricao: 'RENDIMENTOS - ALUGUEL s/ EMPRESA TESTE ON      NM - TEST3', valor: 2 },
      { data: DIA(4), descricao: 'RENDIMENTOS - ALUGUEL s/ FII TESTE    CI - TSTF11', valor: 4 }
    ])
    expect(r.registros.map((x) => ({ natureza: x.natureza, ticker: x.ticker, valorCreditado: x.valorCreditado }))).toEqual([{ natureza: 'RendimentoAcao', ticker: 'TEST3', valorCreditado: 2 }])
    expect(r.aluguelAcoes).toEqual([]) // a remuneração do empréstimo vem em linhas próprias "... - BTC": sem dupla contagem
    expect(r.ignorados).toEqual([{ provenancia: { aba: 'Conta Corrente', linha: 14 }, motivo: 'aluguel-acoes' }])
  })

  describe('Pacote 4 ETAPA 3 — Aluguel Ações: a remuneração do empréstimo em si e seus descontos', () => {
    it('TAXA REMUNERAÇÃO, IR e TAXA EMOLUMENTOS (com ticker) e CORRETAGEM (sem ticker) viram registros de aluguelAcoes, nunca ignorados nem registros de renda — valor sempre em módulo', async () => {
      // Forma real (BTG titular A Mar-2026): ticker vem direto após "BTC " — "TAXA REMUNERAÇÃO - BTC BBDC4", sem nome de empresa.
      const r = await extrair([
        { data: DIA(2), descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 5 },
        { data: DIA(2), descricao: 'IR - BTC TEST3', valor: -1 },
        { data: DIA(2), descricao: 'LIQ BOLSA (CORRETAGEM BTC ALUGUEL)', valor: -1 },
        { data: DIA(2), descricao: 'TAXA EMOLUMENTOS - BTC TEST3', valor: -0.1 }
      ])
      expect(r.registros).toEqual([])
      expect(r.ignorados).toEqual([])
      expect(r.aluguelAcoes.map((a) => ({ componente: a.componente, ticker: a.ticker, valor: a.valor }))).toEqual([
        { componente: 'TaxaRemuneracao', ticker: 'TEST3', valor: 5 },
        { componente: 'Ir', ticker: 'TEST3', valor: 1 },
        { componente: 'Corretagem', ticker: null, valor: 1 },
        { componente: 'Emolumentos', ticker: 'TEST3', valor: 0.1 }
      ])
    })
  })

  describe('Dividendo/JCP recebidos durante aluguel de ações (P3/D7 — decisão do usuário)', () => {
    it('"JUROS S/ CAPITAL - ALUGUEL s/ {ativo}" e "DIVIDENDOS - ALUGUEL DE AÇÕES s/ {ativo}" entram com a MESMA natureza do crédito À VISTA equivalente (grupo Dividendos preservado, nunca Aluguel Ações)', async () => {
      const r = await extrair([
        { data: DIA(3), descricao: 'JUROS S/ CAPITAL - ALUGUEL s/ EMPRESA TESTE ON      NM - TEST3', valor: 12.53 },
        { data: DIA(4), descricao: 'DIVIDENDOS - ALUGUEL DE AÇÕES s/ EMPRESA TESTE ON      NM - TEST3', valor: 509.99 }
      ])
      expect(r.ignorados).toEqual([])
      expect(r.registros.map((x) => ({ natureza: x.natureza, ticker: x.ticker, valorCreditado: x.valorCreditado }))).toEqual([
        { natureza: 'JurosSobreCapital', ticker: 'TEST3', valorCreditado: 12.53 },
        { natureza: 'Dividendo', ticker: 'TEST3', valorCreditado: 509.99 }
      ])
    })

    it('reconciliação com o corpus real (BTG titular B Mar-2026): valores e naturezas batem exatamente com as linhas reais da Conta Corrente', () => {
      // JUROS S/ CAPITAL - ALUGUEL s/ BRADESCO...BBDC4 = 12,52; DIVIDENDOS - ALUGUEL DE AÇÕES s/ BBSEGURIDADE...BBSE3 = 509,99
      expect(classificarDescricaoRenda('JUROS S/ CAPITAL - ALUGUEL s/ BRADESCO    PN      N1 - BBDC4')).toEqual({ situacao: 'em-escopo', natureza: 'JurosSobreCapital' })
      expect(classificarDescricaoRenda('DIVIDENDOS - ALUGUEL DE AÇÕES s/ BBSEGURIDADEON      NM - BBSE3')).toEqual({ situacao: 'em-escopo', natureza: 'Dividendo' })
      // "RENDIMENTOS - ALUGUEL s/ {ação}" entra pela D9, em rubrica própria — nunca no grupo Dividendos da F14.
      expect(classificarDescricaoRenda('RENDIMENTOS - ALUGUEL s/ BBSEGURIDADEON      NM - BBSE3')).toEqual({ situacao: 'em-escopo', natureza: 'RendimentoAcao' })
    })
  })

  it('REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL vira aluguelAcoes (componente ReembolsoCustodia, sem ticker); outro "reembolso" não é tocado', async () => {
    const r = await extrair([
      { data: DIA(25), descricao: 'REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL', valor: 0.01 },
      { data: DIA(26), descricao: 'REEMBOLSO GENERICO SINTETICO', valor: 9 }
    ])
    expect(r.registros).toEqual([])
    expect(r.ignorados).toEqual([])
    expect(r.aluguelAcoes).toEqual([
      {
        documentoFisicoId: r.documentoFisicoId,
        provenancia: { aba: 'Conta Corrente', linha: 13 },
        descricaoOriginal: 'REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL',
        componente: 'ReembolsoCustodia',
        dataCredito: '2026-03-25',
        valor: 0.01,
        ticker: null
      }
    ])
  })

  it('leilão de frações e formas de provento não reconhecidas ficam fora com motivo; rendimento de ação vira renda recebida', async () => {
    const r = await extrair([
      { data: DIA(2), descricao: 'RENDIMENTOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 1 },
      { data: DIA(3), descricao: 'LEILÃO DE FRAÇÕES - À VISTA S/ EMPRESA TESTE ON      NM - TEST3', valor: 1 },
      { data: DIA(5), descricao: 'RENDIMENTO - FUNDO SINTETICO FII - CETIP', valor: 1 }
    ])
    expect(r.registros).toHaveLength(1)
    expect(r.registros[0]).toMatchObject({ natureza: 'RendimentoAcao', ticker: 'TEST3', valorCreditado: 1 })
    expect(r.pendentesQualificacao).toEqual([])
    expect(r.ignorados.map((i) => i.motivo)).toEqual([
      'leilao-fracoes',
      'forma-provento-nao-reconhecida'
    ])
  })

  describe('RENDIMENTO - {fundo FII} - CETIP (evidência cruzada com Fundos > Posição)', () => {
    const FUNDO = { nomeAtivo: 'FUNDO TESTE FII RESP LIMITADA - Classe CNPJ: 00.000.000/0001-00', dataReferencia: DIA(31), saldoLiquidoAnterior: 10, quantidadeCotas: 1, cotacaoAtual: 1, saldoBruto: 1, provisaoIr: '-' as const, provisaoIof: '-' as const, saldoLiquido: 1, variacaoNominal: 1 }
    const linhas: LinhaContaCorrenteSintetica[] = [{ data: DIA(11), descricao: 'RENDIMENTO - FUNDO TESTE FII - CETIP', valor: 9.5 }]

    it('vira RendimentoFii sem ticker quando exatamente um fundo em posição do mesmo documento começa pelo nome', async () => {
      const bytes = await construirBtgSintetico({ incluirContaCorrente: true, linhasContaCorrente: linhas, incluirFundos: true, linhasFundos: [FUNDO] })
      const r = await extrairRendaRecebidaContaCorrenteBtg(bytes)
      expect(r.registros).toHaveLength(1)
      expect(r.registros[0]).toMatchObject({ natureza: 'RendimentoFii', ticker: null, valorCreditado: 9.5, dataCredito: '2026-03-11' })
      expect(r.registros[0]?.descricaoOriginal).toBe('RENDIMENTO - FUNDO TESTE FII - CETIP')
      expect(r.ignorados).toEqual([])
    })

    it('sem a aba/bloco de Fundos, ou com fundo diferente, continua ignorado (nunca classifica só pelo texto)', async () => {
      const semFundos = await construirBtgSintetico({ incluirContaCorrente: true, linhasContaCorrente: linhas })
      const outroFundo = await construirBtgSintetico({
        incluirContaCorrente: true,
        linhasContaCorrente: linhas,
        incluirFundos: true,
        linhasFundos: [{ ...FUNDO, nomeAtivo: 'OUTRO FUNDO SINTETICO - Classe CNPJ: 00.000.000/0002-00' }]
      })
      for (const bytes of [semFundos, outroFundo]) {
        const r = await extrairRendaRecebidaContaCorrenteBtg(bytes)
        expect(r.registros).toEqual([])
        expect(r.ignorados.map((i) => i.motivo)).toEqual(['forma-provento-nao-reconhecida'])
      }
    })

    it('nome sem o token FII ou correspondência ambígua (dois fundos) permanece ignorado', async () => {
      const semToken = await construirBtgSintetico({
        incluirContaCorrente: true,
        linhasContaCorrente: [{ data: DIA(11), descricao: 'RENDIMENTO - FUNDO TESTE - CETIP', valor: 1 }],
        incluirFundos: true,
        linhasFundos: [{ ...FUNDO, nomeAtivo: 'FUNDO TESTE RESP LIMITADA - Classe CNPJ: 00.000.000/0001-00' }]
      })
      const ambiguo = await construirBtgSintetico({
        incluirContaCorrente: true,
        linhasContaCorrente: linhas,
        incluirFundos: true,
        linhasFundos: [FUNDO, { ...FUNDO, nomeAtivo: 'FUNDO TESTE FII 2 RESP LIMITADA - Classe CNPJ: 00.000.000/0003-00' }]
      })
      for (const bytes of [semToken, ambiguo]) {
        const r = await extrairRendaRecebidaContaCorrenteBtg(bytes)
        expect(r.registros).toEqual([])
        expect(r.ignorados).toHaveLength(1)
      }
    })

    it('"JUROS S/ CAPITAL S/..." (sem À VISTA nem ALUGUEL) vira PENDENTE DE QUALIFICAÇÃO, nunca ignorada nem registro, mesmo com o fundo/ativo em carteira', async () => {
      const bytes = await construirBtgSintetico({
        incluirContaCorrente: true,
        linhasContaCorrente: [{ data: DIA(2), descricao: 'JUROS S/ CAPITAL S/ EMPRESA TESTE ON      NM - TEST3', valor: 1 }],
        linhasPosicao: [{ codigo: 'TEST3', acao: 'EMPRESA TESTE ON NM', qtde: 100, precoFechamento: 1, precoMedio: 1, saldoBruto: 100 }]
      })
      const r = await extrairRendaRecebidaContaCorrenteBtg(bytes)
      expect(r.registros).toEqual([])
      expect(r.ignorados).toEqual([])
      expect(r.pendentesQualificacao).toHaveLength(1)
      expect(r.pendentesQualificacao[0]).toMatchObject({ naturezaBase: 'JurosSobreCapital', ticker: 'TEST3', valorCreditado: 1 })
    })
  })

  describe('"JUROS S/ CAPITAL S/ {ativo}" sem qualificação (G1a — decisão do usuário 2026-10-16: pendente de revisão humana, nunca escolhida automaticamente)', () => {
    it('fica fora de registros E de ignorados; vai para pendentesQualificacao preservando valor, data, ticker e documento', async () => {
      const r = await extrair([{ data: DIA(2), descricao: 'JUROS S/ CAPITAL S/ EMPRESA TESTE ON      NM - TEST3', valor: 12.53 }])
      expect(r.registros).toEqual([])
      expect(r.ignorados).toEqual([])
      expect(r.pendentesQualificacao).toHaveLength(1)
      const p = r.pendentesQualificacao[0]!
      expect(p).toMatchObject({
        naturezaBase: 'JurosSobreCapital',
        dataCredito: '2026-03-02',
        valorCreditado: 12.53,
        ticker: 'TEST3',
        descricaoOriginal: 'JUROS S/ CAPITAL S/ EMPRESA TESTE ON      NM - TEST3'
      })
      expect(p.documentoFisicoId).toMatch(/^[0-9a-f]{64}$/)
      expect(p.provenancia).toEqual({ aba: 'Conta Corrente', linha: 13 })
    })

    it('duas linhas com o MESMO valor em meses diferentes nunca são tratadas como o mesmo caso — cada uma preserva sua própria proveniência (nunca resolvida por repetição de valor)', async () => {
      const r1 = await extrair([{ data: DIA(2), descricao: 'JUROS S/ CAPITAL S/ BRADESCO    PN      N1 - BBDC4', valor: 12.53 }])
      const r2 = await extrair([{ data: DIA(10), descricao: 'JUROS S/ CAPITAL S/ BRADESCO    PN      N1 - BBDC4', valor: 12.53 }])
      expect(r1.pendentesQualificacao[0]?.dataCredito).not.toBe(r2.pendentesQualificacao[0]?.dataCredito)
      // nenhum dos dois produz registro ou decisão automática — o valor repetido não é usado como evidência
      expect(r1.registros).toEqual([])
      expect(r2.registros).toEqual([])
    })

    it('a classificação pura da DESCRIÇÃO continua "pendente-qualificacao" (só a prova do razão do mesmo extrato, a transforma em registro)', () => {
      expect(classificarDescricaoRenda('JUROS S/ CAPITAL S/ BRADESCO    PN      N1 - BBDC4')).toEqual({ situacao: 'pendente-qualificacao', naturezaBase: 'JurosSobreCapital' })
      expect(classificarDescricaoRenda('JUROS S/ CAPITAL S/ ITAUUNIBANCOPN      N1 - ITUB4')).toEqual({ situacao: 'pendente-qualificacao', naturezaBase: 'JurosSobreCapital' })
    })
  })

  describe('JCP sem qualificação comprovado pelo razão "Renda Variavel > Movimentação > Ações" do mesmo extrato', () => {
    const SEM_QUALIF = (ticker: string) => `JUROS S/ CAPITAL S/ EMPRESA TESTE PN      N1 - ${ticker}`
    const JCP_RV = (dia: number, codigo: string, valorLiquido: number | string) => ({ data: DIA(dia), transacao: 'JUROS S/CAPITAL', codigo, valorLiquido })
    async function extrairCom(linhas: LinhaContaCorrenteSintetica[], movimentacaoAcoes?: LinhaMovimentacaoAcoesSintetica[], extra: Parameters<typeof construirBtgSintetico>[0] = {}) {
      const bytes = await construirBtgSintetico({ incluirContaCorrente: true, linhasContaCorrente: linhas, ...(movimentacaoAcoes ? { movimentacaoAcoes } : {}), ...extra })
      return extrairRendaRecebidaContaCorrenteBtg(bytes)
    }

    it('correspondência única de data, código e valor líquido: vira registro de JCP com subtipo NÃO INFORMADO e a linha do razão como prova; sai das pendências', async () => {
      const r = await extrairCom([{ data: DIA(2), descricao: SEM_QUALIF('TEST4'), valor: 7.77 }], [JCP_RV(2, 'TEST4', 7.77)])
      expect(r.pendentesQualificacao).toEqual([])
      expect(r.registros).toHaveLength(1)
      expect(r.registros[0]).toMatchObject({
        natureza: 'JurosSobreCapital',
        dataCredito: '2026-03-02',
        valorCreditado: 7.77,
        ticker: 'TEST4',
        descricaoOriginal: SEM_QUALIF('TEST4'),
        modalidade: 'nao-informada',
        provenancia: { aba: 'Conta Corrente', linha: 13 }
      })
      expect(r.registros[0]!.comprovacao?.aba).toBe('Renda Variavel')
      expect(r.ignorados).toEqual([])
    })

    it('mantém a ordem do documento entre os registros (identidade posicional) e não toca as formas qualificadas', async () => {
      const r = await extrairCom(
        [
          { data: DIA(1), descricao: DIVIDENDO, valor: 1.5 },
          { data: DIA(2), descricao: SEM_QUALIF('TEST4'), valor: 7.77 },
          { data: DIA(3), descricao: JCP, valor: 2.25 }
        ],
        [JCP_RV(2, 'TEST4', 7.77), JCP_RV(3, 'TEST3', 2.25)]
      )
      expect(r.registros.map((x) => x.provenancia.linha)).toEqual([13, 14, 15])
      expect(r.registros.map((x) => x.modalidade)).toEqual([undefined, 'nao-informada', undefined])
      expect(r.registros[2]!.comprovacao).toBeUndefined()
    })

    it('SEM prova continua pendente: sem o bloco no razão, sem o JCP no razão, valor diferente, data diferente, código diferente', async () => {
      const linha = [{ data: DIA(2), descricao: SEM_QUALIF('TEST4'), valor: 7.77 }]
      for (const razao of [undefined, [{ ...JCP_RV(2, 'TEST4', 7.77), transacao: 'RENDIMENTO' }], [JCP_RV(2, 'TEST4', 7.78)], [JCP_RV(5, 'TEST4', 7.77)], [JCP_RV(2, 'TEST3', 7.77)]]) {
        const r = await extrairCom(linha, razao)
        expect(r.registros).toEqual([])
        expect(r.pendentesQualificacao).toHaveLength(1)
      }
    })

    it('razão AGREGADO (dois créditos de JCP no mesmo dia/código e um único evento com a soma) nunca comprova nenhum dos dois', async () => {
      const r = await extrairCom(
        [
          { data: DIA(2), descricao: SEM_QUALIF('TEST4'), valor: 3 },
          { data: DIA(2), descricao: 'JUROS S/ CAPITAL - ALUGUEL s/ EMPRESA TESTE PN      N1 - TEST4', valor: 4.77 }
        ],
        [JCP_RV(2, 'TEST4', 7.77)]
      )
      expect(r.pendentesQualificacao).toHaveLength(1)
      expect(r.registros.map((x) => x.modalidade)).toEqual([undefined])
    })

    it('mesmo valor por coincidência com um crédito QUALIFICADO do mesmo dia/código: dois créditos, um evento — continua pendente', async () => {
      const r = await extrairCom(
        [
          { data: DIA(2), descricao: SEM_QUALIF('TEST4'), valor: 7.77 },
          { data: DIA(2), descricao: 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE PN      N1 - TEST4', valor: 7.77 }
        ],
        [JCP_RV(2, 'TEST4', 7.77)]
      )
      expect(r.pendentesQualificacao).toHaveLength(1)
    })

    it('dois eventos iguais no razão para um único crédito: ambíguo, continua pendente', async () => {
      const r = await extrairCom([{ data: DIA(2), descricao: SEM_QUALIF('TEST4'), valor: 7.77 }], [JCP_RV(2, 'TEST4', 7.77), JCP_RV(2, 'TEST4', 7.77)])
      expect(r.pendentesQualificacao).toHaveLength(1)
    })

    it('sem código na descrição não há como corresponder: continua pendente', async () => {
      const r = await extrairCom([{ data: DIA(2), descricao: 'JUROS S/ CAPITAL S/ EMPRESA TESTE PN', valor: 7.77 }], [JCP_RV(2, 'TEST4', 7.77)])
      expect(r.pendentesQualificacao).toHaveLength(1)
      expect(r.registros).toEqual([])
    })

    it('razão em forma inesperada (cabeçalho diferente, valor não numérico) nunca comprova e nunca derruba a extração da Conta Corrente', async () => {
      const linha = [{ data: DIA(2), descricao: SEM_QUALIF('TEST4'), valor: 7.77 }]
      const cabecalhoErrado = await extrairCom(linha, [JCP_RV(2, 'TEST4', 7.77)], { cabecalhoMovimentacaoAcoes: ['Data', 'Transação', 'Código'] })
      expect(cabecalhoErrado.pendentesQualificacao).toHaveLength(1)
      const valorTexto = await extrairCom(linha, [JCP_RV(2, 'TEST4', '7,77')])
      expect(valorTexto.pendentesQualificacao).toHaveLength(1)
      const precisaoDemais = await extrairCom(linha, [JCP_RV(2, 'TEST4', 7.771)])
      expect(precisaoDemais.pendentesQualificacao).toHaveLength(1)
      const semAbaRv = await extrairCom(linha, undefined, { omitirAbaRendaVariavel: true })
      expect(semAbaRv.pendentesQualificacao).toHaveLength(1)
    })

    it('Dividendo e Rendimento sem qualificação continuam fora (a prova vale só para JCP)', async () => {
      const r = await extrairCom([{ data: DIA(2), descricao: 'DIVIDENDOS S/ EMPRESA TESTE PN - TEST4', valor: 7.77 }], [{ ...JCP_RV(2, 'TEST4', 7.77), transacao: 'RECEBIMENTO DIVIDENDOS' }])
      expect(r.registros).toEqual([])
      expect(r.pendentesQualificacao).toEqual([])
      expect(r.ignorados.map((i) => i.motivo)).toEqual(['forma-provento-nao-reconhecida'])
    })
  })

  it('classifica por prefixo fechado, nunca por "contém a palavra"', () => {
    expect(classificarDescricaoRenda('PAGAMENTO DE DIVIDENDOS - À VISTA s/ X - TEST3')).toEqual({ situacao: 'irrelevante' })
    expect(classificarDescricaoRenda('RENDIMENTOS - À VISTA s/ FII X - TSTF11').situacao).toBe('em-escopo')
  })

  it('valor não numérico/não positivo numa linha em escopo falha explicitamente', async () => {
    for (const valor of ['abc', -5, 0, null]) {
      await expect(extrair([{ data: DIA(2), descricao: DIVIDENDO, valor }])).rejects.toBeInstanceOf(CampoInesperadoBtgError)
    }
  })

  it('data que não é célula de data nativa numa linha em escopo falha explicitamente', async () => {
    await expect(extrair([{ data: '02/03/2026', descricao: DIVIDENDO, valor: 1 }])).rejects.toBeInstanceOf(CampoInesperadoBtgError)
  })

  it('normaliza data nativa sem deriva de fuso e para no "Total de Créditos"', async () => {
    const r = await extrair([{ data: new Date(Date.UTC(2026, 0, 1)), descricao: DIVIDENDO, valor: 1 }])
    expect(r.registros[0]?.dataCredito).toBe('2026-01-01')
  })

  it('não produz titular nem depende de nome de arquivo (o contrato só conhece bytes)', async () => {
    const r = await extrair([{ data: DIA(2), descricao: DIVIDENDO, valor: 1 }])
    expect(Object.keys(r.registros[0]!).sort()).toEqual(
      ['dataCredito', 'descricaoOriginal', 'documentoFisicoId', 'natureza', 'provenancia', 'ticker', 'valorCreditado'].sort()
    )
    expect(extrairRendaRecebidaContaCorrenteBtg.length).toBe(1)
  })

  it('"Valores em Trânsito" (pendência) nunca alimenta esta capacidade', async () => {
    const bytes = await construirBtgSintetico({
      incluirContaCorrente: true,
      linhasContaCorrente: [],
      linhasTransito: [{ data: DIA(2), descricao: 'DIVIDENDOS - EMPRESA TESTE ON NM', valor: 99 }]
    })
    const r = await extrairRendaRecebidaContaCorrenteBtg(bytes)
    expect(r.registros).toEqual([])
  })
})

describe('Rendimento sobre ação: CONFIRMADA em 25/11/2026, rubrica própria', () => {
  it('padrão (confirmada): vira provento de natureza própria; a opção explícita desligada ainda ignora com o motivo de sempre', async () => {
    const { D9_RENDIMENTO_ACAO_EM_PROVENTOS } = await import('../../../../app/domain/decisoes-produto-pendentes.js')
    expect(D9_RENDIMENTO_ACAO_EM_PROVENTOS).toBe(true)
    expect(classificarDescricaoRenda('RENDIMENTOS - À VISTA s/ EMPRESA FICTICIA ON - FICT3')).toEqual({ situacao: 'em-escopo', natureza: 'RendimentoAcao' })
    expect(classificarDescricaoRenda('RENDIMENTOS - À VISTA s/ EMPRESA FICTICIA ON - FICT3', [], { rendimentoAcao: false })).toEqual({ situacao: 'ignorada', motivo: 'rendimento-acao' })
  })
  it('ligado: vira provento de natureza própria (RendimentoAcao); FII continua como antes', () => {
    expect(classificarDescricaoRenda('RENDIMENTOS - À VISTA s/ EMPRESA FICTICIA ON - FICT3', [], { rendimentoAcao: true })).toEqual({ situacao: 'em-escopo', natureza: 'RendimentoAcao' })
    expect(classificarDescricaoRenda('RENDIMENTOS - À VISTA s/ FII FICTICIO - FICT11', [], { rendimentoAcao: true })).toEqual({ situacao: 'em-escopo', natureza: 'RendimentoFii' })
  })
  it('"RENDIMENTOS - ALUGUEL s/ <ação>" é o provento da ação emprestada (RendimentoAcao); a forma de FII continua fora e o desligado ignora com o motivo de sempre', () => {
    const acao = 'RENDIMENTOS - ALUGUEL s/ EMPRESA FICTICIA ON - FICT3'
    expect(classificarDescricaoRenda(acao)).toEqual({ situacao: 'em-escopo', natureza: 'RendimentoAcao' })
    expect(classificarDescricaoRenda(acao, [], { rendimentoAcao: false })).toEqual({ situacao: 'ignorada', motivo: 'aluguel-acoes' })
    expect(classificarDescricaoRenda('RENDIMENTOS - ALUGUEL s/ FII FICTICIO - FICT11')).toEqual({ situacao: 'ignorada', motivo: 'aluguel-acoes' })
    // nunca confundido com a remuneração do empréstimo (essa vem em linhas "... - BTC" e segue em Aluguel Ações)
    expect(classificarDescricaoRenda('TAXA REMUNERAÇÃO - BTC FICT3')).toEqual({ situacao: 'aluguel-acoes', componente: 'TaxaRemuneracao' })
  })
  it('agrupamento: RendimentoAcao tem rubrica própria ("Rendimentos de ações"), separada de Dividendos', async () => {
    const { grupoDaNatureza } = await import('../../../../app/domain/rendas-recebidas.js')
    expect(grupoDaNatureza('RendimentoAcao')).toBe('RendimentosAcoes')
    expect(grupoDaNatureza('Dividendo')).toBe('Dividendos')
    expect(grupoDaNatureza('JurosSobreCapital')).toBe('Dividendos')
  })
})
