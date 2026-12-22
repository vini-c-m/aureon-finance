import { describe, expect, it } from 'vitest'
import { CampoInesperadoBtgError, CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { derivarContaId, extrairEscopoContaCorrenteBtg } from '../../../../app/ingestion/btg/escopo-conta-corrente.js'
import { diasDescobertos, saldoAoFimDoDia, unirIntervalos } from '../../../../app/domain/escopo-extrato-conta.js'
import {
  CONTA_SINTETICA_A,
  construirBtgSintetico,
  linhasExtratoContaCorrente,
  type LinhaContaCorrenteSintetica,
  type MovimentoExtratoSintetico
} from './fixtures.js'

const CHAVE = new Uint8Array(32).fill(3)
const DIV = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const MOVS: MovimentoExtratoSintetico[] = [
  { data: '2026-05-05', descricao: DIV, valor: 10 },
  { data: '2026-05-05', descricao: DIV, valor: 10 },
  { data: '2026-05-08', descricao: 'LIQ BOLSA (Operacoes)- Pregão:07/05/2026', valor: -4.5 }
]

async function bytes(linhas: LinhaContaCorrenteSintetica[], capa = { ...CONTA_SINTETICA_A, periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }) {
  return construirBtgSintetico({ incluirReceita: false, incluirContaCorrente: true, linhasContaCorrente: linhas, capa })
}
const linhasOk = () => linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, MOVS)

describe('extrairEscopoContaCorrenteBtg', () => {
  it('lê conta (só HMAC), período, emissão, saldos e resumo por dia, sem bloqueios nem alertas', async () => {
    const e = await extrairEscopoContaCorrenteBtg(await bytes(linhasOk()), CHAVE)
    expect(e.contaId).toBe(derivarContaId(CHAVE, CONTA_SINTETICA_A.agencia, CONTA_SINTETICA_A.conta))
    expect(e).toMatchObject({ periodoInicio: '2026-05-01', periodoFim: '2026-05-31', emitidoEm: '2026-06-01 09:00', saldoAberturaCentavos: 10000, saldoFechamentoCentavos: 11550 })
    expect(e.integridade).toEqual({ bloqueantes: [], alertas: [] })
    expect(e.dias.map((d) => [d.data, d.quantidade, d.liquidoCentavos])).toEqual([
      ['2026-05-05', 2, 2000],
      ['2026-05-08', 1, -450]
    ])
    expect(JSON.stringify(e)).not.toContain(CONTA_SINTETICA_A.conta)
  })

  it('identidade da conta: normaliza espaços/caixa, depende da chave e distingue contas', () => {
    const a = derivarContaId(CHAVE, ' ag ', 'c1')
    expect(derivarContaId(CHAVE, 'AG', 'C1')).toBe(a)
    expect(derivarContaId(new Uint8Array(32).fill(4), 'AG', 'C1')).not.toBe(a)
    expect(derivarContaId(CHAVE, 'AG', 'C2')).not.toBe(a) // conta diferente
    expect(derivarContaId(CHAVE, 'AG2', 'C1')).not.toBe(a) // mesmo número de conta em agência diferente
    expect(derivarContaId(CHAVE, 'A', 'GC1')).not.toBe(derivarContaId(CHAVE, 'AG', 'C1')) // sem ambiguidade de concatenação
  })

  it('mesma agência + conta controle com grafias diferentes do campo Banco (e titular diferente) → MESMA identidade; nome de arquivo nem existe no contrato', async () => {
    const capa = (banco: string, titular?: string) => ({ ...CONTA_SINTETICA_A, banco, titular, periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' })
    const ids = new Set<string>()
    for (const c of [capa('BTG Pactual'), capa('BANCO BTG PACTUAL S.A.'), capa('outra grafia qualquer'), capa('BTG Pactual', 'TITULAR SINTETICO UM'), capa('BTG Pactual', 'TITULAR SINTETICO DOIS')]) {
      ids.add((await extrairEscopoContaCorrenteBtg(await bytes(linhasOk(), c), CHAVE)).contaId)
    }
    expect(ids.size).toBe(1)
    expect(extrairEscopoContaCorrenteBtg.length).toBe(2) // (bytes, chave): nenhum parâmetro de nome de arquivo/titular
  })

  it('contas diferentes e mesma conta em agência diferente produzem identidades diferentes; reabertura com a mesma chave é estável', async () => {
    const base = { ...CONTA_SINTETICA_A, periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }
    const id = async (c: typeof base, chave = CHAVE) => (await extrairEscopoContaCorrenteBtg(await bytes(linhasOk(), c), chave)).contaId
    const a = await id(base)
    expect(await id(base)).toBe(a) // estável
    expect(await id({ ...base, conta: 'CT-SINT-OUTRA' })).not.toBe(a)
    expect(await id({ ...base, agencia: 'AG-SINT-OUTRA' })).not.toBe(a)
    expect(await id(base, new Uint8Array(32).fill(5))).not.toBe(a)
  })

  it('agência ou conta controle ausentes, vazias ou ambíguas na Capa: erro explícito, sem fallback', async () => {
    const wb = async (mut: (capa: import('exceljs').Worksheet) => void) => {
      const ExcelJS = (await import('exceljs')).default
      const wbk = new ExcelJS.Workbook()
      const buf = await bytes(linhasOk())
      await wbk.xlsx.load(Buffer.from(buf) as never)
      mut(wbk.getWorksheet('Capa')!)
      return new Uint8Array(await wbk.xlsx.writeBuffer())
    }
    const semAgencia = await wb((c) => { c.getCell('C22').value = null })
    await expect(extrairEscopoContaCorrenteBtg(semAgencia, CHAVE)).rejects.toBeInstanceOf(CampoInesperadoBtgError)
    const contaVazia = await wb((c) => { c.getCell('C23').value = 'Conta Controle:  ' })
    await expect(extrairEscopoContaCorrenteBtg(contaVazia, CHAVE)).rejects.toBeInstanceOf(CampoInesperadoBtgError)
    const contaDuplicada = await wb((c) => { c.getCell('C30').value = 'Conta Controle: CT-OUTRA' })
    await expect(extrairEscopoContaCorrenteBtg(contaDuplicada, CHAVE)).rejects.toBeInstanceOf(CampoInesperadoBtgError)
  })

  it('o campo Banco pode faltar sem afetar a identidade (não participa)', async () => {
    const ExcelJS = (await import('exceljs')).default
    const wbk = new ExcelJS.Workbook()
    await wbk.xlsx.load(Buffer.from(await bytes(linhasOk())) as never)
    wbk.getWorksheet('Capa')!.getCell('C21').value = null
    const semBanco = new Uint8Array(await wbk.xlsx.writeBuffer())
    const com = await extrairEscopoContaCorrenteBtg(await bytes(linhasOk()), CHAVE)
    expect((await extrairEscopoContaCorrenteBtg(semBanco, CHAVE)).contaId).toBe(com.contaId)
  })

  it('a corrente de saldo vale na ordem do arquivo, mesmo fora de ordem de data; o resumo por dia independe da ordem', async () => {
    const ordenado = linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, MOVS)
    const embaralhado = linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [MOVS[2]!, MOVS[0]!, MOVS[1]!])
    const a = await extrairEscopoContaCorrenteBtg(await bytes(ordenado), CHAVE)
    const b = await extrairEscopoContaCorrenteBtg(await bytes(embaralhado), CHAVE)
    expect(b.integridade.bloqueantes).toEqual([])
    expect(b.dias).toEqual(a.dias)
    expect(b.saldoFechamentoCentavos).toBe(a.saldoFechamentoCentavos)
  })

  it('digest do dia distingue multiconjuntos diferentes com o mesmo líquido', async () => {
    const x = await extrairEscopoContaCorrenteBtg(await bytes(linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 0, [{ data: '2026-05-05', descricao: 'A', valor: 5 }, { data: '2026-05-05', descricao: 'B', valor: 5 }])), CHAVE)
    const y = await extrairEscopoContaCorrenteBtg(await bytes(linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 0, [{ data: '2026-05-05', descricao: 'A', valor: 7 }, { data: '2026-05-05', descricao: 'B', valor: 3 }])), CHAVE)
    expect(x.dias[0]!.liquidoCentavos).toBe(y.dias[0]!.liquidoCentavos)
    expect(x.dias[0]!.digestValores).not.toBe(y.dias[0]!.digestValores)
  })

  it('violações de integridade viram bloqueantes (não erro)', async () => {
    const quebrada = linhasOk().map((l, i) => (i === 2 ? { ...l, saldo: 1 } : l))
    expect((await extrairEscopoContaCorrenteBtg(await bytes(quebrada), CHAVE)).integridade.bloqueantes).toContain('corrente-de-saldo-quebrada')

    const semSaldoFinal = linhasOk().slice(0, -1)
    expect((await extrairEscopoContaCorrenteBtg(await bytes(semSaldoFinal), CHAVE)).integridade.bloqueantes).toContain('ultima-linha-nao-e-saldo-final')

    const semSaldoAnterior = linhasOk().slice(1)
    expect((await extrairEscopoContaCorrenteBtg(await bytes(semSaldoAnterior), CHAVE)).integridade.bloqueantes).toContain('primeira-linha-nao-e-saldo-anterior')

    const periodoDiverge = await bytes(linhasOk(), { ...CONTA_SINTETICA_A, periodoInicio: '01/05/26', periodoFim: '30/05/26', emitidoEm: '01/06/26 09:00' })
    expect((await extrairEscopoContaCorrenteBtg(periodoDiverge, CHAVE)).integridade.bloqueantes).toContain('ultima-data-diverge-do-periodo')

    const emissaoAntes = await bytes(linhasOk(), { ...CONTA_SINTETICA_A, periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '15/05/26 09:00' })
    expect((await extrairEscopoContaCorrenteBtg(emissaoAntes, CHAVE)).integridade.bloqueantes).toContain('emissao-anterior-ao-fim-do-periodo')
  })

  it('totais líquidos divergentes e rendimento provisionado geram só alerta', async () => {
    const provisionado = linhasOk().map((l, i, todas) => (i === todas.length - 1 ? { ...l, saldo: (l.saldo ?? 0) + 0.5 } : l))
    const e = await extrairEscopoContaCorrenteBtg(await bytes(provisionado), CHAVE)
    expect(e.integridade.bloqueantes).toEqual([])
    expect(e.integridade.alertas).toContain('rendimento-provisionado-diferente-de-zero')
  })

  it('Capa ausente, ambígua ou ilegível levanta erro explícito (nunca deriva conta de nome de arquivo)', async () => {
    const semCapa = await construirBtgSintetico({ incluirReceita: false, incluirContaCorrente: true, linhasContaCorrente: linhasOk() })
    await expect(extrairEscopoContaCorrenteBtg(semCapa, CHAVE)).rejects.toBeInstanceOf(CampoInesperadoBtgError)
    const semAba = await construirBtgSintetico({})
    await expect(extrairEscopoContaCorrenteBtg(semAba, CHAVE)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
    await expect(extrairEscopoContaCorrenteBtg(await bytes(linhasOk()), new Uint8Array(4))).rejects.toThrow(/chave/)
  })
})

describe('domínio de escopo de extrato', () => {
  it('une intervalos sobrepostos e adjacentes, mas não os separados por lacuna', () => {
    expect(unirIntervalos([{ inicio: '2026-05-01', fim: '2026-05-31' }, { inicio: '2026-06-01', fim: '2026-06-30' }, { inicio: '2026-08-01', fim: '2026-08-10' }])).toEqual([
      { inicio: '2026-05-01', fim: '2026-06-30' },
      { inicio: '2026-08-01', fim: '2026-08-10' }
    ])
  })

  it('dias descobertos de um intervalo dada uma cobertura', () => {
    expect(diasDescobertos({ inicio: '2026-05-01', fim: '2026-05-31' }, [{ inicio: '2026-05-17', fim: '2026-05-30' }])).toEqual([
      { inicio: '2026-05-01', fim: '2026-05-16' },
      { inicio: '2026-05-31', fim: '2026-05-31' }
    ])
  })

  it('saldo ao fim do dia é recalculado pelos movimentos e indefinido fora da cobertura', () => {
    const escopo = {
      periodoInicio: '2026-05-01',
      periodoFim: '2026-05-31',
      saldoAberturaCentavos: 1000,
      dias: [
        { data: '2026-05-05', quantidade: 1, liquidoCentavos: 200, digestValores: 'x' },
        { data: '2026-05-10', quantidade: 1, liquidoCentavos: -50, digestValores: 'y' }
      ]
    }
    expect(saldoAoFimDoDia(escopo, '2026-04-30')).toBe(1000)
    expect(saldoAoFimDoDia(escopo, '2026-05-04')).toBe(1000)
    expect(saldoAoFimDoDia(escopo, '2026-05-05')).toBe(1200)
    expect(saldoAoFimDoDia(escopo, '2026-05-31')).toBe(1150)
    expect(saldoAoFimDoDia(escopo, '2026-04-29')).toBeNull()
    expect(saldoAoFimDoDia(escopo, '2026-06-01')).toBeNull()
  })
})
