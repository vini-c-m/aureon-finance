// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- build Node/legacy do pdfjs-dist, sem globais de DOM.
import type * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjs as carregarPdfjs } from '../shared/bibliotecas.js'
import { BANNER_EXTRATO_SANTANDER } from './estrutura.js'

export type DeteccaoSantander = { reconhecido: true } | { reconhecido: false }

/** Detector estrutural: banner "EXTRATO CONSOLIDADO INTELIGENTE" reconstruído (sem espaço) na primeira página. PDF não protegido — nunca usa o nome do arquivo. */
export async function detectarFormatoSantander(bytes: Uint8Array): Promise<DeteccaoSantander> {
  let doc
  try {
    doc = await carregarPdfjs().getDocument({ data: bytes.slice() }).promise
  } catch {
    return { reconhecido: false }
  }

  try {
    const page = await doc.getPage(1)
    const content = await page.getTextContent()
    const textos: string[] = []
    for (const item of content.items) {
      if ('str' in item && typeof item.str === 'string') textos.push(item.str)
    }
    const semEspacos = textos.join('').replace(/\s+/g, '').toUpperCase()
    return { reconhecido: semEspacos.includes(BANNER_EXTRATO_SANTANDER) }
  } finally {
    await doc.cleanup()
  }
}
