import { createWorker, OEM, PSM, type Worker as TesseractWorker } from 'tesseract.js'
import type { CaminhosRecursosOcr } from '../../main/ocr-recursos.js'
import type { LeitorOcrSantander } from './leitura-imagem.js'

export interface LeitorOcrSantanderEncerravel extends LeitorOcrSantander {
  encerrar(): Promise<void>
}

/**
 * Leitor OCR local (Tesseract, português, sem rede) para a leitura por imagem da fatura Santander. O worker é criado na primeira leitura e
 * encerrado por `encerrar()`; modo `coluna` lê a coluna inteira (300 dpi), modo `linha` lê uma faixa de linha única (200 dpi).
 */
export function criarLeitorTesseractSantander(recursos: CaminhosRecursosOcr): LeitorOcrSantanderEncerravel {
  let worker: TesseractWorker | null = null
  let modoAtual: 'coluna' | 'linha' | null = null
  return {
    async reconhecer(png, modo) {
      worker ??= await createWorker('por', OEM.LSTM_ONLY, {
        workerPath: recursos.workerPath,
        corePath: recursos.corePath,
        langPath: recursos.langPath,
        gzip: true,
        cacheMethod: 'none',
        logger: () => undefined,
        errorHandler: () => undefined
      })
      if (modoAtual !== modo) {
        await worker.setParameters(
          modo === 'coluna'
            ? { tessedit_pageseg_mode: PSM.SINGLE_COLUMN, user_defined_dpi: '300', preserve_interword_spaces: '1' }
            : { tessedit_pageseg_mode: PSM.SINGLE_LINE, user_defined_dpi: '0', preserve_interword_spaces: '1' }
        )
        modoAtual = modo
      }
      const resultado = await worker.recognize(Buffer.from(png), {}, { text: true, blocks: true })
      const linhas = (resultado.data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)).map((l) => ({
        texto: l.text.trim(),
        bbox: l.bbox,
        palavras: l.words.map((w) => ({ texto: w.text, bbox: w.bbox }))
      }))
      return { linhas }
    },
    async encerrar() {
      const w = worker
      worker = null
      modoAtual = null
      if (w) await w.terminate()
    }
  }
}
