import { describe, expect, it } from 'vitest'
import { detectarFormatoFaturaC6 } from '../../../../app/ingestion/c6-fatura/detectar.js'
import { detectarFormatoC6Extrato } from '../../../../app/ingestion/c6/detectar.js'
import { construirFaturaC6Biff8Sintetica, construirFaturaC6Sintetica } from './fixtures.js'
import { construirC6Sintetico } from '../c6/fixtures.js'

describe('detectarFormatoFaturaC6', () => {
  it('reconhece planilha com título de titular e cabeçalho exatos (detector positivo)', async () => {
    const bytes = await construirFaturaC6Sintetica()
    const resultado = await detectarFormatoFaturaC6(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) {
      expect(resultado.aba).toBe('10 de Março')
      expect(resultado.linhaCabecalho).toBe(2)
      expect(resultado.variante).toBe('ooxml')
    }
  })

  it('reconhece BIFF8/OLE2 por bytes e estrutura, sem nome ou extensão de arquivo', async () => {
    const resultado = await detectarFormatoFaturaC6(construirFaturaC6Biff8Sintetica())
    expect(resultado).toEqual({ reconhecido: true, aba: '10 de Março', linhaCabecalho: 2, variante: 'biff8' })
  })

  it('reconhece independentemente do nome da aba (nome é derivado da data, não é constante)', async () => {
    const bytes = await construirFaturaC6Sintetica({ nomeAba: '8 de Abril' })
    const resultado = await detectarFormatoFaturaC6(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) expect(resultado.aba).toBe('8 de Abril')
  })

  it('reconhece independentemente do nome do titular (só exige o prefixo "Nome: ")', async () => {
    const bytes = await construirFaturaC6Sintetica({ tituloTitular: 'Nome: OUTRA PESSOA QUALQUER     Cartão X' })
    const resultado = await detectarFormatoFaturaC6(bytes)
    expect(resultado.reconhecido).toBe(true)
  })

  it('rejeita quando nenhuma aba tem título de titular', async () => {
    const bytes = await construirFaturaC6Sintetica({ tituloTitular: 'Extrato qualquer' })
    const resultado = await detectarFormatoFaturaC6(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita quando o cabeçalho diverge (coluna faltando)', async () => {
    const bytes = await construirFaturaC6Sintetica({
      cabecalho: ['Data de compra', 'Nome no cartão', 'Categoria', 'Descrição', 'Parcela', 'Valor (em US$)', 'Cotação (em R$)', 'Valor (em R$)']
    })
    const resultado = await detectarFormatoFaturaC6(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita arquivo que não é um contêiner OOXML válido', async () => {
    const bytesInvalidos = new TextEncoder().encode('não é uma planilha')
    const resultado = await detectarFormatoFaturaC6(bytesInvalidos)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita BIFF8 estruturalmente incompatível, sem aceitar qualquer OLE2 como fatura C6', async () => {
    const resultado = await detectarFormatoFaturaC6(construirFaturaC6Biff8Sintetica({ omitirAba: true }))
    expect(resultado.reconhecido).toBe(false)
  })

  it('um C6 Extrato sintético não é confundido com C6 Fatura', async () => {
    const bytesExtrato = await construirC6Sintetico()
    const deteccaoFatura = await detectarFormatoFaturaC6(bytesExtrato)
    expect(deteccaoFatura.reconhecido).toBe(false)
  })

  it('uma C6 Fatura sintética não é confundida com C6 Extrato', async () => {
    const bytesFatura = await construirFaturaC6Sintetica()
    const deteccaoExtrato = await detectarFormatoC6Extrato(bytesFatura)
    expect(deteccaoExtrato.reconhecido).toBe(false)
  })
})
