import { describe, expect, it } from 'vitest'
import { detectarPdfRaster } from '../../../app/ingestion/itau-ocr/detectar-raster.js'
import { avisoPdfHibrido, MENSAGEM_TEXTO_SOBRE_IMAGEM } from '../../../app/application/aviso-pdf-escaneado.js'
import { construirPdfA4Sintetico, pdfA4Textual, pdfA4TextoSobreImagem } from '../ingestion/itau-ocr/fixtures.js'

/**
 * O ponto de entrada trata o PDF HÍBRIDO (imagem escaneada + texto invisível de terceiros) como o escaneado — aviso e escolha explícita —, sem nunca
 * recusar um PDF digital legítimo. Detector REAL sobre PDFs 100% sintéticos; nenhum documento do usuário.
 */
const avisoDe = async (pdf: Uint8Array, autorizar?: boolean) => avisoPdfHibrido(await detectarPdfRaster(pdf), autorizar)

describe('Aviso de PDF híbrido na entrada da importação', () => {
  it('híbrido sem confirmação: interrompe com o aviso existente (exigeConfirmacaoOcr), sem ser recusa seca', async () => {
    const aviso = await avisoDe(pdfA4TextoSobreImagem())
    expect(aviso).toEqual({ reconhecido: false, mensagem: MENSAGEM_TEXTO_SOBRE_IMAGEM, exigeConfirmacaoOcr: { paginas: 1 } })
    expect(await avisoDe(pdfA4TextoSobreImagem(), false)).toEqual(aviso)
  })

  it('híbrido com continuação explícita: o aviso deixa de interromper (segue o pipeline normal e suas verificações)', async () => {
    expect(await avisoDe(pdfA4TextoSobreImagem(), true)).toBeNull()
  })

  it('PDF digital legítimo nunca recebe o aviso: texto visível, imagem pequena ou texto visível restaurado por q/Q', async () => {
    expect(await avisoDe(pdfA4Textual())).toBeNull()
    expect(await avisoDe(pdfA4TextoSobreImagem({ visivel: true }))).toBeNull()
    expect(await avisoDe(pdfA4TextoSobreImagem({ imagemPequena: true }))).toBeNull()
    const restaurado = 'q BT 3 Tr /F1 12 Tf 1 0 0 1 50 790 Tm (CAMADA INVISIVEL) Tj ET Q\nBT /F1 12 Tf 1 0 0 1 50 700 Tm (TEXTO VISIVEL) Tj ET'
    expect(await avisoDe(pdfA4TextoSobreImagem({ camadaTexto: restaurado }))).toBeNull()
    const soVisivel = 'q 3 Tr Q\nBT /F1 12 Tf 1 0 0 1 50 700 Tm (TEXTO VISIVEL) Tj ET'
    expect(await avisoDe(pdfA4TextoSobreImagem({ camadaTexto: soVisivel }))).toBeNull()
  })

  it('o escaneado SEM camada de texto segue o fluxo próprio (aviso do OCR no main); aqui não há interrupção nem para não-PDF', async () => {
    expect((await detectarPdfRaster(construirPdfA4Sintetico())).tipo).toBe('candidato-raster-itau')
    expect(await avisoDe(construirPdfA4Sintetico())).toBeNull()
    expect(await avisoDe(new Uint8Array(Buffer.from('nao e pdf')))).toBeNull()
  })
})
