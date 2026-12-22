import { describe, expect, it } from 'vitest'
import { CampoInesperadoErrorFaturaC6, FormatoNaoReconhecidoErrorFaturaC6 } from '../../../../app/ingestion/c6-fatura/estrutura.js'
import { extrairFaturaC6 } from '../../../../app/ingestion/c6-fatura/extrair.js'
import {
  construirFaturaC6Sintetica,
  construirFaturaC6Biff8Sintetica,
  LINHA_INTERNACIONAL,
  LINHA_PARCELADA,
  LINHA_SEM_CATEGORIA,
  LINHA_UNICA
} from './fixtures.js'

describe('extrairFaturaC6', () => {
  it('extrai lançamentos preservando data, categoria e descrição', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA, LINHA_PARCELADA] })
    const resultado = await extrairFaturaC6(bytes, bytes)

    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros[0]?.dataCompra).toBe('2026-03-10')
    expect(resultado.registros[0]?.categoriaEmissor).toBe('Categoria A')
    expect(resultado.registros[0]?.descricao).toBe('LOJA A')
  })

  it('parcelamento "Única" vira tipo unica preservando o texto original', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const resultado = await extrairFaturaC6(bytes, bytes)
    expect(resultado.registros[0]?.parcela).toEqual({ tipo: 'unica', textoOriginal: 'Única' })
  })

  it('parcelamento fracionado "N/M" vira tipo parcelada com números determinísticos', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_PARCELADA] })
    const resultado = await extrairFaturaC6(bytes, bytes)
    expect(resultado.registros[0]?.parcela).toEqual({
      tipo: 'parcelada',
      parcelaAtual: 2,
      totalParcelas: 10,
      textoOriginal: '2/10'
    })
  })

  it('rejeita texto de parcela em formato nunca observado', async () => {
    const linhaInvalida = { ...LINHA_UNICA, parcela: 'meio a meio' }
    const bytes = await construirFaturaC6Sintetica({ linhas: [linhaInvalida] })
    await expect(extrairFaturaC6(bytes, bytes)).rejects.toBeInstanceOf(CampoInesperadoErrorFaturaC6)
  })

  it('operação internacional: valor em dólares e cotação preservados separadamente, sem conversão própria', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_INTERNACIONAL] })
    const resultado = await extrairFaturaC6(bytes, bytes)
    const registro = resultado.registros[0]!
    expect(registro.internacional).toBe(true)
    expect(registro.valorDolares).toBe(20)
    expect(registro.cotacaoReais).toBe(5.1)
    expect(registro.valorReais).toBe(102) // valor da fatura preservado como veio — nenhum cálculo de câmbio próprio
  })

  it('ausência de operação internacional: valor em dólares e cotação zerados, internacional=false', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const resultado = await extrairFaturaC6(bytes, bytes)
    const registro = resultado.registros[0]!
    expect(registro.internacional).toBe(false)
    expect(registro.valorDolares).toBe(0)
  })

  it('categoria "-" do emissor vira null — nunca string vazia nem Categoria Aureon inventada', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_SEM_CATEGORIA] })
    const resultado = await extrairFaturaC6(bytes, bytes)
    expect(resultado.registros[0]?.categoriaEmissor).toBeNull()
  })

  it('valor positivo recebe sinalValor "Positivo"', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const resultado = await extrairFaturaC6(bytes, bytes)
    expect(resultado.registros[0]?.sinalValor).toBe('Positivo')
  })

  it('valor negativo recebe sinalValor "Negativo", sem inferir "estorno"/"pagamento" pela descrição', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_SEM_CATEGORIA] })
    const resultado = await extrairFaturaC6(bytes, bytes)
    expect(resultado.registros[0]?.sinalValor).toBe('Negativo')
    expect(resultado.registros[0]?.valorReais).toBeLessThan(0)
  })

  it('preserva proveniência estrutural (aba + linha)', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA, LINHA_PARCELADA] })
    const resultado = await extrairFaturaC6(bytes, bytes)
    expect(resultado.registros[0]?.provenancia).toEqual({ aba: '10 de Março', linha: 3 })
    expect(resultado.registros[1]?.provenancia).toEqual({ aba: '10 de Março', linha: 4 })
  })

  it('DocumentoFisico é calculado a partir dos bytes protegidos originais, não dos decifrados', async () => {
    const bytesDecifrados = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const bytesProtegidosFalsos = new TextEncoder().encode('bytes completamente diferentes, simulando o protegido original')

    const resultado = await extrairFaturaC6(bytesProtegidosFalsos, bytesDecifrados)

    const { identificarDocumentoFisico } = await import('../../../../app/domain/documento-fisico.js')
    expect(resultado.documentoFisicoId).toBe(identificarDocumentoFisico(bytesProtegidosFalsos).id)
  })

  it('rejeita arquivo estruturalmente incompatível em vez de extrair "melhor esforço"', async () => {
    const bytes = await construirFaturaC6Sintetica({ omitirAba: true })
    await expect(extrairFaturaC6(bytes, bytes)).rejects.toBeInstanceOf(FormatoNaoReconhecidoErrorFaturaC6)
  })

  it('determinístico: duas execuções produzem exatamente o mesmo resultado', async () => {
    const bytes = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA, LINHA_PARCELADA, LINHA_INTERNACIONAL] })
    const a = await extrairFaturaC6(bytes, bytes)
    const b = await extrairFaturaC6(bytes, bytes)
    expect(a).toEqual(b)
  })

  it('BIFF8 reutiliza a mesma normalização de nove colunas, incluindo data nativa, números, vazios e parcela', async () => {
    const dataNativa = new Date(2026, 3, 8)
    const linha = { ...LINHA_PARCELADA, dataCompra: dataNativa, categoria: '' }
    const bytes = construirFaturaC6Biff8Sintetica({ linhas: [linha, LINHA_INTERNACIONAL] })
    const resultado = await extrairFaturaC6(bytes, bytes)

    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros[0]).toMatchObject({
      dataCompra: '2026-04-08',
      categoriaEmissor: null,
      parcela: { tipo: 'parcelada', parcelaAtual: 2, totalParcelas: 10, textoOriginal: '2/10' },
      valorDolares: 0,
      cotacaoReais: 0,
      valorReais: 30
    })
    expect(resultado.registros[1]).toMatchObject({ internacional: true, valorDolares: 20, cotacaoReais: 5.1, valorReais: 102 })
  })

  it('OOXML e BIFF8 convergem para o mesmo contrato lógico C6', async () => {
    const linhas = [LINHA_UNICA, LINHA_PARCELADA, LINHA_INTERNACIONAL]
    const ooxml = await construirFaturaC6Sintetica({ linhas })
    const biff8 = construirFaturaC6Biff8Sintetica({ linhas })
    const normalizarComparacao = (registro: (Awaited<ReturnType<typeof extrairFaturaC6>>)['registros'][number]) => ({
      ...registro,
      documentoFisicoId: '<documento>',
      provenancia: { ...registro.provenancia, aba: '<aba>' }
    })
    const resultadoOoxml = (await extrairFaturaC6(ooxml, ooxml)).registros.map(normalizarComparacao)
    const resultadoBiff8 = (await extrairFaturaC6(biff8, biff8)).registros.map(normalizarComparacao)
    expect(resultadoBiff8).toEqual(resultadoOoxml)
  })
})
