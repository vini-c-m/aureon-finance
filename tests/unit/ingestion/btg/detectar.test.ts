import { describe, expect, it } from 'vitest'
import { detectarFormatoBtg } from '../../../../app/ingestion/btg/detectar.js'
import { construirBtgSintetico } from './fixtures.js'

describe('detectarFormatoBtg', () => {
  it('reconhece documento com as duas capacidades (detector positivo)', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: true, incluirReceita: true })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) {
      expect(resultado.capacidades.sort()).toEqual(['posicao', 'receita'])
    }
  })

  it('detecta só a capacidade posicao quando receita está estruturalmente ausente', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: true, incluirReceita: false })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) expect(resultado.capacidades).toEqual(['posicao'])
  })

  it('detecta só a capacidade receita quando posicao está estruturalmente ausente', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: true })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) expect(resultado.capacidades).toEqual(['receita'])
  })

  it('rejeita quando a aba "Renda Variavel" está ausente (detector negativo)', async () => {
    const bytes = await construirBtgSintetico({ omitirAbaRendaVariavel: true, incluirReceita: false })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita quando o título de conteúdo da aba diverge (sem fallback permissivo)', async () => {
    const bytes = await construirBtgSintetico({ tituloRendaVariavel: 'Outro Relatório' })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita arquivo que não é um contêiner OOXML válido', async () => {
    const bytesInvalidos = new TextEncoder().encode('não é uma planilha')
    const resultado = await detectarFormatoBtg(bytesInvalidos)
    expect(resultado.reconhecido).toBe(false)
  })

  it('rejeita quando nenhuma capacidade suportada é encontrada, mesmo com título correto', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(false)
  })

  it('Fase 3: detecta posicao-renda-fixa e posicao-fundos quando as abas estão presentes', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: true, incluirReceita: false, incluirRendaFixa: true, incluirFundos: true })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) {
      expect(resultado.capacidades.sort()).toEqual(['posicao', 'posicao-fundos', 'posicao-renda-fixa'])
    }
  })

  it('Fase 3: posicao-renda-fixa/posicao-fundos nunca aparecem quando as abas estão ausentes (comportamento padrão inalterado)', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: true, incluirReceita: true })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) {
      expect(resultado.capacidades).not.toContain('posicao-renda-fixa')
      expect(resultado.capacidades).not.toContain('posicao-fundos')
    }
  })

  it('Fase 3: rejeita a aba Renda Fixa quando o título de conteúdo diverge, sem fallback permissivo', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: true, incluirRendaFixa: true, tituloRendaFixa: 'Outro Relatório' })
    const resultado = await detectarFormatoBtg(bytes)
    expect(resultado.reconhecido).toBe(true)
    if (resultado.reconhecido) expect(resultado.capacidades).not.toContain('posicao-renda-fixa')
  })
})
