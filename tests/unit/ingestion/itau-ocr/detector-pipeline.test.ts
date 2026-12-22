import { describe, expect, it, vi } from 'vitest'
import { detectarPdfRaster } from '../../../../app/ingestion/itau-ocr/detectar-raster.js'
import {
  executarOcrItau,
  FalhaRenderizacaoOcrError,
  FormatoRasterNaoReconhecidoError,
  OcrCanceladoError,
  PaginaVaziaOcrError
} from '../../../../app/ingestion/itau-ocr/pipeline.js'
import { construirPdfA4Sintetico, pdfA4RasterNaoVazio, pdfA4Textual, pdfA4TextoSobreImagem } from './fixtures.js'

const reconhecedorVazio = { reconhecer: vi.fn().mockResolvedValue({ texto: '', confianca: 0, linhas: [] }) }

describe('detector físico e erros distintos do pipeline OCR', () => {
  it('preserva PDF textual e só encaminha A4 sem camada de texto ao OCR', async () => {
    await expect(detectarPdfRaster(pdfA4Textual())).resolves.toMatchObject({ tipo: 'textual' })
    await expect(detectarPdfRaster(construirPdfA4Sintetico())).resolves.toMatchObject({ tipo: 'candidato-raster-itau' })
  })

  it('Escaneado com camada de texto INVISÍVEL sobre a imagem da página → textual-sobre-imagem (nunca lido como textual)', async () => {
    await expect(detectarPdfRaster(pdfA4TextoSobreImagem())).resolves.toMatchObject({ tipo: 'textual-sobre-imagem', paginas: 1 })
    // texto visível junto, ou imagem que não cobre a página: continua textual (nada muda para PDFs digitais)
    await expect(detectarPdfRaster(pdfA4TextoSobreImagem({ visivel: true }))).resolves.toMatchObject({ tipo: 'textual' })
    await expect(detectarPdfRaster(pdfA4TextoSobreImagem({ imagemPequena: true }))).resolves.toMatchObject({ tipo: 'textual' })
  })

  it('O modo de renderização do texto faz parte do estado gráfico — Q restaura o modo salvo por q (texto visível depois de Q não vira invisível)', async () => {
    // modo 3 só DENTRO de q…Q; o texto seguinte, fora, volta ao modo 0 (visível): PDF digital com fundo de página inteira continua textual
    const restaurado = 'q BT 3 Tr /F1 12 Tf 1 0 0 1 50 790 Tm (CAMADA INVISIVEL) Tj ET Q\nBT /F1 12 Tf 1 0 0 1 50 700 Tm (TEXTO VISIVEL) Tj ET'
    await expect(detectarPdfRaster(pdfA4TextoSobreImagem({ camadaTexto: restaurado }))).resolves.toMatchObject({ tipo: 'textual' })
    // só texto visível, com o modo 3 definido e descartado dentro de q…Q antes dele
    const soVisivel = 'q 3 Tr Q\nBT /F1 12 Tf 1 0 0 1 50 700 Tm (TEXTO VISIVEL) Tj ET'
    await expect(detectarPdfRaster(pdfA4TextoSobreImagem({ camadaTexto: soVisivel }))).resolves.toMatchObject({ tipo: 'textual' })
    // modo 3 definido FORA de q…Q continua valendo depois de um q…Q: segue invisível
    const persistente = '3 Tr q 1 0 0 1 0 0 cm Q\nBT /F1 12 Tf 1 0 0 1 50 790 Tm (CAMADA INVISIVEL) Tj ET'
    await expect(detectarPdfRaster(pdfA4TextoSobreImagem({ camadaTexto: persistente }))).resolves.toMatchObject({ tipo: 'textual-sobre-imagem' })
  })

  it('rejeita raster desconhecido pela assinatura estrutural, sem fuzzy global', async () => {
    await expect(executarOcrItau(pdfA4RasterNaoVazio(), reconhecedorVazio)).rejects.toBeInstanceOf(FormatoRasterNaoReconhecidoError)
  })

  it('distingue cancelamento, página/documento vazio, falha de renderização e falha OCR', async () => {
    await expect(executarOcrItau(construirPdfA4Sintetico(), reconhecedorVazio, { cancelado: () => true })).rejects.toBeInstanceOf(OcrCanceladoError)
    await expect(executarOcrItau(construirPdfA4Sintetico(), reconhecedorVazio)).rejects.toBeInstanceOf(PaginaVaziaOcrError)
    await expect(executarOcrItau(new Uint8Array(Buffer.from('%PDF-invalido')), reconhecedorVazio)).rejects.toBeInstanceOf(FalhaRenderizacaoOcrError)
    await expect(executarOcrItau(pdfA4RasterNaoVazio(), { reconhecer: vi.fn().mockRejectedValue(new Error('motor')) })).rejects.toThrow('falha-ocr')
  })
})
