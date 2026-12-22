import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executarOcrItau, type LinhaReconhecidaOcr, type ReconhecedorOcr } from '../../../../app/ingestion/itau-ocr/pipeline.js'
import { pdfA4RasterNaoVazio } from './fixtures.js'

const grade = vi.hoisted(() => ({ presente: true }))

vi.mock('../../../../app/ingestion/itau-ocr/preprocessamento.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../app/ingestion/itau-ocr/preprocessamento.js')>(),
  localizarIntervalosPorLinhas: (_canvas: unknown, inicio: number, fim: number) => grade.presente && inicio < 1000
    ? [{ x: inicio, y: 818, largura: fim - inicio, altura: 71 }] : []
}))

function coluna(documental: boolean, futuras = false, dataColuna = '123/99'): LinhaReconhecidaOcr[] {
  const palavra = (texto: string, x0: number) => ({ texto, confianca: 0, bbox: { x0, x1: x0 + 70, y0: 824, y1: 848 } })
  return [
    { texto: futuras ? 'Compras parceladas proximas faturas' : 'Lancamentos: compras e saques', confianca: 90, bbox: { x0: 0, x1: 850, y0: 702, y1: 730 }, palavras: [] },
    { texto: documental ? `${dataColuna} DESCRICAO SINTETICA 12345` : dataColuna === '123/99' ? 'REGRA SINTETICA' : dataColuna, confianca: 0,
      bbox: { x0: 30, x1: 850, y0: 824, y1: 848 },
      palavras: documental ? [palavra(dataColuna, 30), palavra('DESCRICAO SINTETICA', 180), palavra('12345', 770)]
        : dataColuna === '123/99' ? [palavra('REGRA', 180)] : [palavra(dataColuna, 30)] }
  ]
}

function reconhecedor(documental: boolean, futuras = false, dataColuna = '123/99'): ReconhecedorOcr {
  return { reconhecer: vi.fn(async (_imagem, opcoes) => {
    if (opcoes.psm === 'auto') return { texto: 'Banco Itau Lancamentos: compras e saques', confianca: 90, linhas: [] }
    if (opcoes.psm === 'coluna') return { texto: '', confianca: 0, linhas: coluna(documental, futuras, dataColuna) }
    return { texto: opcoes.whitelist ? '?' : futuras ? '' : 'DESCRICAO SINTETICA', confianca: 0, linhas: [] }
  }) }
}

beforeEach(() => { grade.presente = true })

describe('inventário assistido de região estrutural com OCR inconclusivo', () => {
  it('preserva a região e leituras como C, sem reconstruir data, valor ou sinal', async () => {
    const resultado = await executarOcrItau(pdfA4RasterNaoVazio(), reconhecedor(true))
    expect(resultado.linhasDocumentais).toBe(1)
    expect(resultado.classificacoes).toEqual({ A: 0, B: 0, C: 1 })
    expect(resultado.linhas[0]).toMatchObject({ pagina: 1, secao: 'lancamentos-atuais', classificacao: 'C',
      bbox: { y: 818, altura: 71 }, motivoRetencao: 'campo-critico-invalido',
      sugestao: { data: null, valorReais: null, sinal: null } })
    for (const campo of ['data', 'valor']) {
      expect(resultado.linhas[0]!.evidencias.find(e => e.campo === campo)).toMatchObject({
        origem: 'ocr', textoEscolhido: null, leituras: [{ texto: '?' }, { texto: '?' }, { texto: '?' }]
      })
    }
    expect(resultado.linhas[0]!.recortePng.length).toBeGreaterThan(0)
  })

  it('não transforma grade de regra/ruído sem células documentais em evidência', async () => {
    const resultado = await executarOcrItau(pdfA4RasterNaoVazio(), reconhecedor(false))
    expect(resultado.linhasDocumentais).toBe(0)
    expect(resultado.linhas).toEqual([])
  })

  it.each([false, true])('não preserva data isolada em seção ativa e posição válida (grade=%s)', async (presente) => {
    grade.presente = presente
    const resultado = await executarOcrItau(pdfA4RasterNaoVazio(), reconhecedor(false, false, '05/02'))
    expect(resultado.linhas).toEqual([])
    expect(resultado.classificacoes).toEqual({ A: 0, B: 0, C: 0 })
  })

  it('o caminho de palavra de data retém C quando as três células estão alinhadas, sem depender da grade', async () => {
    grade.presente = false
    const resultado = await executarOcrItau(pdfA4RasterNaoVazio(), reconhecedor(true, false, '05/02'))
    expect(resultado.linhas).toHaveLength(2) // Uma linha por coluna reconhecida, sem grade.
    for (const linha of resultado.linhas) {
      expect(linha).toMatchObject({ pagina: 1, secao: 'lancamentos-atuais', classificacao: 'C',
        sugestao: { data: null, valorReais: null, sinal: null } })
      expect(linha.evidencias.find(e => e.campo === 'data')!.leituras).toHaveLength(3)
    }
  })

  it('preserva também região de parcelas futuras mesmo com todos os campos inconclusivos', async () => {
    const resultado = await executarOcrItau(pdfA4RasterNaoVazio(), reconhecedor(true, true))
    expect(resultado.linhasDocumentais).toBe(1)
    expect(resultado.lancamentosAtuais).toBe(0)
    expect(resultado.linhas[0]).toMatchObject({ secao: 'parcelas-futuras', classificacao: 'C',
      sugestao: { data: null, descricao: null, valorReais: null, sinal: null } })
  })
})
