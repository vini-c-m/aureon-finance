import { describe, expect, it } from 'vitest'
import { detectarFormatoBancoA } from '../../../../app/ingestion/banco-a/detectar.js'
import {
  construirBancoASintetico,
  LINHA_MOVIMENTO_1,
  LINHA_SALDO_ANTERIOR
} from './fixtures.js'

describe('detectarFormatoBancoA', () => {
  it('reconhece planilha com aba e cabeçalho exatos (detector positivo)', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const resultado = await detectarFormatoBancoA(bytes)
    expect(resultado.reconhecido).toBe(true)
  })

  it('rejeita quando a aba tem nome diferente do esperado', async () => {
    const bytes = await construirBancoASintetico([LINHA_MOVIMENTO_1], { aba: 'Extrato' })
    const resultado = await detectarFormatoBancoA(bytes)
    expect(resultado.reconhecido).toBe(false)
    if (!resultado.reconhecido) expect(resultado.motivo).toMatch(/aba/i)
  })

  it('rejeita quando o cabeçalho diverge (coluna faltando)', async () => {
    const bytes = await construirBancoASintetico([LINHA_MOVIMENTO_1], {
      cabecalho: ['Data', 'Lançamento', 'Detalhes', 'Valor', 'Tipo Lançamento']
    })
    const resultado = await detectarFormatoBancoA(bytes)
    expect(resultado.reconhecido).toBe(false)
    if (!resultado.reconhecido) expect(resultado.motivo).toMatch(/cabeçalho/i)
  })

  it('rejeita quando o cabeçalho tem rótulos parecidos mas diferentes (sem fallback permissivo)', async () => {
    const bytes = await construirBancoASintetico([LINHA_MOVIMENTO_1], {
      cabecalho: ['Data', 'Histórico', 'Detalhes', 'Documento', 'Valor', 'Tipo']
    })
    const resultado = await detectarFormatoBancoA(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita arquivo que não é um contêiner OOXML válido (detector negativo — arquivo incompatível)', async () => {
    const bytesInvalidos = new TextEncoder().encode('<html><body>não é uma planilha</body></html>')
    const resultado = await detectarFormatoBancoA(bytesInvalidos)
    expect(resultado.reconhecido).toBe(false)
    if (!resultado.reconhecido) expect(resultado.motivo).toMatch(/OOXML/i)
  })

  it('rejeita bytes arbitrários sem lançar exceção não tratada', async () => {
    const bytesAleatorios = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    await expect(detectarFormatoBancoA(bytesAleatorios)).resolves.toEqual(
      expect.objectContaining({ reconhecido: false })
    )
  })
})
