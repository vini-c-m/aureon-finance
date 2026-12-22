import { describe, expect, it } from 'vitest'
import { detectarFormatoC6Extrato } from '../../../../app/ingestion/c6/detectar.js'
import { construirC6Sintetico } from './fixtures.js'

describe('detectarFormatoC6Extrato', () => {
  it('reconhece planilha com título e cabeçalho exatos (detector positivo)', async () => {
    const bytes = await construirC6Sintetico()
    const resultado = await detectarFormatoC6Extrato(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) expect(resultado.linhaCabecalho).toBe(9)
  })

  it('reconhece o cabeçalho mesmo com bloco de metadados de tamanho diferente (linha do cabeçalho não é fixa)', async () => {
    const bytes = await construirC6Sintetico({ linhaCabecalho: 12 })
    const resultado = await detectarFormatoC6Extrato(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) expect(resultado.linhaCabecalho).toBe(12)
  })

  it('rejeita quando a aba "Transaction" está ausente', async () => {
    const bytes = await construirC6Sintetico({ omitirAba: true })
    const resultado = await detectarFormatoC6Extrato(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita quando o título de conteúdo diverge (sem fallback permissivo)', async () => {
    const bytes = await construirC6Sintetico({ tituloExtrato: 'OUTRO EXTRATO QUALQUER' })
    const resultado = await detectarFormatoC6Extrato(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita quando o cabeçalho tem rótulos parecidos mas diferentes', async () => {
    const bytes = await construirC6Sintetico({
      cabecalho: ['Data', 'Data Contábil', 'Título', 'Descrição', 'Entrada(R$)', 'Saída(R$)', 'Saldo do Dia(R$)']
    })
    const resultado = await detectarFormatoC6Extrato(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita arquivo que não é um contêiner OOXML válido', async () => {
    const bytesInvalidos = new TextEncoder().encode('não é uma planilha')
    const resultado = await detectarFormatoC6Extrato(bytesInvalidos)
    expect(resultado.reconhecido).toBe(false)
  })
})
