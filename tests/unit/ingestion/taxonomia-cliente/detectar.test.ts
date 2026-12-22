import { describe, expect, it } from 'vitest'
import { detectarBancoDadosDespesas } from '../../../../app/ingestion/taxonomia-cliente/detectar.js'
import { detectarFormatoAtivos } from '../../../../app/ingestion/ativos/detectar.js'
import { construirAtivosOoxmlSintetico } from '../ativos/fixtures.js'
import { construirReferenciaDespesasSintetica, construirXlsxDesconhecido } from './fixtures.js'

describe('Banco de Dados Despesas — detector estrutural', () => {
  it('reconhece somente pelas três abas e cabeçalhos comprovados, sem filename', async () => {
    expect(await detectarBancoDadosDespesas(await construirReferenciaDespesasSintetica())).toEqual({ reconhecido: true })
  })

  it('rejeita cabeçalho divergente, aba adicional, XLSX desconhecido e bytes que não são OOXML', async () => {
    await expect(detectarBancoDadosDespesas(await construirReferenciaDespesasSintetica({ cabecalhoIncompativel: true }))).resolves.toEqual({ reconhecido: false })
    await expect(detectarBancoDadosDespesas(await construirReferenciaDespesasSintetica({ abaExtra: true }))).resolves.toEqual({ reconhecido: false })
    await expect(detectarBancoDadosDespesas(await construirXlsxDesconhecido())).resolves.toEqual({ reconhecido: false })
    await expect(detectarBancoDadosDespesas(new Uint8Array([1, 2, 3]))).resolves.toEqual({ reconhecido: false })
  })

  it('não confunde a planilha Ativos OOXML com a referência de Despesas, nem o inverso', async () => {
    const ativos = await construirAtivosOoxmlSintetico()
    const despesas = await construirReferenciaDespesasSintetica()
    expect((await detectarBancoDadosDespesas(ativos)).reconhecido).toBe(false)
    expect(detectarFormatoAtivos(despesas).reconhecido).toBe(false)
  })
})
