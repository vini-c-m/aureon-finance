import { describe, expect, it } from 'vitest'
import { detectarFormatoBtg } from '../../../../app/ingestion/btg/detectar.js'
import { CampoInesperadoBtgError, CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { extrairPosicaoPrevidenciaBtg } from '../../../../app/ingestion/btg/previdencia.js'
import { construirBtgSintetico, type PlanoPrevidenciaSintetico } from './fixtures.js'

const DATA = new Date(Date.UTC(2026, 2, 31))
const EXTERNO: PlanoPrevidenciaSintetico = { aba: 'Previdência Externa', certificado: '1000001', produto: 'PGBL', fundo: 'FUNDO PREV EXTERNO TESTE', dataReferencia: DATA, quantidadeCotas: 100, cotacaoAtual: 1.5, saldoBruto: 150 }
const INDIV_A: PlanoPrevidenciaSintetico = { aba: 'Previdência Individual', certificado: '2000001', produto: 'PGBL', fundo: 'FUNDO PREV INDIVIDUAL TESTE', cnpj: '00.000.000/0001-00', dataReferencia: DATA, quantidadeCotas: 200, cotacaoAtual: 2, saldoBruto: 400 }
const INDIV_B: PlanoPrevidenciaSintetico = { ...INDIV_A, certificado: '2000002', quantidadeCotas: 300, saldoBruto: 600 }

describe('extrairPosicaoPrevidenciaBtg', () => {
  it('extrai um registro por plano/fundo das duas abas, sem as linhas "Total" nem "Rentabilidade"', async () => {
    const bytes = await construirBtgSintetico({ planosPrevidencia: [EXTERNO, INDIV_A, INDIV_B] })
    const { registros } = await extrairPosicaoPrevidenciaBtg(bytes)
    expect(registros.map((r) => [r.origemAba, r.certificado, r.produto, r.saldoBruto])).toEqual([
      ['Previdência Externa', '1000001', 'PGBL', 150],
      ['Previdência Individual', '2000001', 'PGBL', 400],
      ['Previdência Individual', '2000002', 'PGBL', 600]
    ])
    expect(registros.some((r) => r.nomeAtivo.toLowerCase().startsWith('total') || r.nomeAtivo === 'Rentabilidade')).toBe(false)
  })

  it('CNPJ só existe na aba Individual; a Externa não o traz e fica null (nunca inventado)', async () => {
    const { registros } = await extrairPosicaoPrevidenciaBtg(await construirBtgSintetico({ planosPrevidencia: [EXTERNO, INDIV_A] }))
    expect(registros[0]!.cnpj).toBeNull()
    expect(registros[1]!.cnpj).toBe('00.000.000/0001-00')
  })

  it('"Data Referência" vira ISO e quantidade/cotação/saldo são os números do documento', async () => {
    const { registros } = await extrairPosicaoPrevidenciaBtg(await construirBtgSintetico({ planosPrevidencia: [INDIV_A] }))
    expect(registros[0]).toMatchObject({ dataReferencia: '2026-03-31', quantidadeCotas: 200, cotacaoAtual: 2, saldoBruto: 400 })
  })

  it('documento sem as abas não tem a capacidade (ausência declarada, não erro de leitura)', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: true })
    await expect(extrairPosicaoPrevidenciaBtg(bytes)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
    const det = await detectarFormatoBtg(bytes)
    expect(det.reconhecido && det.capacidades.includes('posicao-previdencia' as never)).toBe(false)
  })

  it('detecta a capacidade quando há plano, e só nesse caso', async () => {
    const det = await detectarFormatoBtg(await construirBtgSintetico({ incluirPosicao: true, incluirReceita: false, planosPrevidencia: [INDIV_A] }))
    expect(det.reconhecido && det.capacidades).toEqual(['posicao', 'posicao-previdencia'])
  })

  it('valor não numérico no saldo lança CampoInesperadoBtgError (nunca parcial silencioso)', async () => {
    const bytes = await construirBtgSintetico({ planosPrevidencia: [{ ...INDIV_A, saldoBruto: 'abc' as unknown as number }] })
    await expect(extrairPosicaoPrevidenciaBtg(bytes)).rejects.toBeInstanceOf(CampoInesperadoBtgError)
  })
})

describe('extrairPosicaoPrevidenciaBtg — bloco sem separador (pós-homologação 2027)', () => {
  async function semSeparador(planos: PlanoPrevidenciaSintetico[], linhaDoBanner: number, banner: string): Promise<Uint8Array> {
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load((await construirBtgSintetico({ planosPrevidencia: planos })) as never)
    const ws = wb.getWorksheet('Previdência Externa')!
    ws.getCell(linhaDoBanner, 2).value = banner // logo depois da linha do último fundo: sem linha vazia nem "Total"
    return new Uint8Array(await wb.xlsx.writeBuffer())
  }
  const EXT_B: PlanoPrevidenciaSintetico = { ...EXTERNO, certificado: '1000002', quantidadeCotas: 50, saldoBruto: 75 }

  it('dois planos, o último seguido direto por "Rentabilidade": lê os dois e a soma fecha', async () => {
    const { registros } = await extrairPosicaoPrevidenciaBtg(await semSeparador([EXTERNO, EXT_B], 24, 'Rentabilidade'))
    expect(registros.map((r) => [r.certificado, r.saldoBruto])).toEqual([['1000001', 150], ['1000002', 75]])
  })
  it('seguido direto por outro banner de plano ("Plano > …"): também termina o bloco', async () => {
    const { registros } = await extrairPosicaoPrevidenciaBtg(await semSeparador([EXTERNO], 14, 'Posições abertas por alíquota'))
    expect(registros).toHaveLength(1)
  })
  it('linha com dado PARCIAL (nome e data, sem números) continua erro estrutural: nunca silencioso', async () => {
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load((await construirBtgSintetico({ planosPrevidencia: [EXTERNO] })) as never)
    const ws = wb.getWorksheet('Previdência Externa')!
    ws.getCell(14, 2).value = 'OUTRO FUNDO'; ws.getCell(14, 3).value = DATA
    await expect(extrairPosicaoPrevidenciaBtg(new Uint8Array(await wb.xlsx.writeBuffer()))).rejects.toBeInstanceOf(CampoInesperadoBtgError)
  })
})
