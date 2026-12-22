// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- entry point Node/legacy, sem globais de DOM.
import type * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjs as carregarPdfjs } from './shared/bibliotecas.js'

export interface ItemTextoPdf {
  x: number
  y: number
  texto: string
}

export interface PaginaTextoPdf {
  numero: number
  largura: number
  altura: number
  itens: ItemTextoPdf[]
}

export type ResultadoLeituraPdf =
  | { aberto: true; paginas: PaginaTextoPdf[] }
  | { aberto: false; motivo: 'protegido' | 'invalido' }

/**
 * Leitura posicional neutra de PDF sem senha. Diferente do extrator Itaú,
 * não impõe um corte de colunas específico de layout. O chamador só
 * recebe texto quando o container realmente abriu sem credencial.
 */
export async function lerPdfSemSenha(bytes: Uint8Array): Promise<ResultadoLeituraPdf> {
  let doc: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>
  try {
    doc = await carregarPdfjs().getDocument({ data: bytes.slice() }).promise
  } catch (erro) {
    const codigo = typeof erro === 'object' && erro !== null && 'code' in erro ? Number((erro as { code?: unknown }).code) : null
    const nome = erro instanceof Error ? erro.name : ''
    return { aberto: false, motivo: codigo === 1 || codigo === 2 || nome === 'PasswordException' ? 'protegido' : 'invalido' }
  }

  const paginas: PaginaTextoPdf[] = []
  try {
    for (let numero = 1; numero <= doc.numPages; numero++) {
      const page = await doc.getPage(numero)
      const viewport = page.getViewport({ scale: 1 })
      const content = await page.getTextContent()
      const itens: ItemTextoPdf[] = []
      for (const item of content.items) {
        if (!('str' in item) || !('transform' in item)) continue
        const texto = item.str
        if (typeof texto !== 'string' || texto.trim() === '') continue
        const transform = item.transform as number[]
        itens.push({ x: transform[4] ?? 0, y: transform[5] ?? 0, texto: texto.trim() })
      }
      paginas.push({ numero, largura: viewport.width, altura: viewport.height, itens })
    }
  } finally {
    await doc.cleanup()
  }
  return { aberto: true, paginas }
}
