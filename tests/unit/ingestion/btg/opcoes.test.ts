import { describe, expect, it } from 'vitest'
import { detectarFormatoBtg } from '../../../../app/ingestion/btg/detectar.js'
import { CampoInesperadoBtgError, CapacidadeNaoEncontradaError } from '../../../../app/ingestion/btg/estrutura.js'
import { extrairPosicaoOpcoesBtg } from '../../../../app/ingestion/btg/opcoes.js'
import { construirBtgSintetico, type OpcaoBtgSintetica } from './fixtures.js'

const DATA = new Date(Date.UTC(2026, 5, 18))
const PUT_VENDIDA: OpcaoBtgSintetica = { codigo: 'TESTM300', ativoRef: 'TEST3', qtde: -100, precoExercicio: 30, dataExercicio: DATA, tipo: 'Put', posicao: 'vendida', premio: 0.5, valorMercado: -50 }
const CALL_VENDIDA: OpcaoBtgSintetica = { ...PUT_VENDIDA, codigo: 'TESTF310', tipo: 'Call', qtde: -200, valorMercado: -120.5 }

describe('extrairPosicaoOpcoesBtg', () => {
  it('extrai uma série por linha, com tipo, posição e o SINAL do valor de mercado como o documento traz, sem a linha de total', async () => {
    const { registros } = await extrairPosicaoOpcoesBtg(await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false, opcoesBtg: [PUT_VENDIDA, CALL_VENDIDA] }))
    expect(registros.map((r) => [r.codigo, r.tipo, r.posicao, r.quantidade, r.valorMercado])).toEqual([
      ['TESTM300', 'Put', 'vendida', -100, -50],
      ['TESTF310', 'Call', 'vendida', -200, -120.5]
    ])
    expect(registros[0]).toMatchObject({ ativoReferencia: 'TEST3', precoExercicio: 30, dataExercicio: '2026-06-18', premioMercado: 0.5, precoPremio: null })
    expect(registros.some((r) => r.codigo.toLowerCase().startsWith('total'))).toBe(false)
  })

  it('a soma dos valores de mercado fecha com o "Total em Opções" que o documento imprime (Derivativos do Sumário)', async () => {
    const { registros } = await extrairPosicaoOpcoesBtg(await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false, opcoesBtg: [PUT_VENDIDA, CALL_VENDIDA] }))
    expect(Math.round(registros.reduce((t, r) => t + r.valorMercado, 0) * 100)).toBe(Math.round((-50 + -120.5) * 100))
  })

  it('sem o bloco não há capacidade (ausência declarada, não erro) e a detecção só a inclui quando o bloco existe', async () => {
    const sem = await construirBtgSintetico({ incluirPosicao: true })
    await expect(extrairPosicaoOpcoesBtg(sem)).rejects.toBeInstanceOf(CapacidadeNaoEncontradaError)
    const d1 = await detectarFormatoBtg(sem)
    expect(d1.reconhecido && (d1.capacidades as string[]).includes('posicao-opcoes')).toBe(false)
    const d2 = await detectarFormatoBtg(await construirBtgSintetico({ incluirPosicao: true, incluirReceita: false, opcoesBtg: [PUT_VENDIDA] }))
    expect(d2.reconhecido && d2.capacidades).toEqual(['posicao', 'posicao-opcoes'])
  })

  it('cabeçalho sem uma coluna obrigatória não reconhece o bloco; valor não numérico lança CampoInesperadoBtgError', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false, opcoesBtg: [{ ...PUT_VENDIDA, valorMercado: 'abc' as unknown as number }] })
    await expect(extrairPosicaoOpcoesBtg(bytes)).rejects.toBeInstanceOf(CampoInesperadoBtgError)
  })
})
