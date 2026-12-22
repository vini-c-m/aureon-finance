import type * as PdfjsTipos from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjs as carregarPdfjs } from '../shared/bibliotecas.js'

export type DeteccaoPdfRaster =
  | { tipo: 'nao-pdf' | 'textual' | 'raster-desconhecido'; paginas?: number }
  /** Página escaneada (imagem cobrindo a página) com texto INVISÍVEL por cima (camada OCR de terceiros, modo de renderização 3). Não é confiável. */
  | { tipo: 'textual-sobre-imagem'; paginas: number }
  | { tipo: 'candidato-raster-itau'; paginas: number }
  | { tipo: 'falha-renderizacao'; paginas?: number }

/**
 * Pré-detector físico. Não classifica banco por filename, metadata ou fuzzy:
 * apenas separa PDF textual (que permanece no pipeline existente) de um A4
 * raster pequeno que pode ser submetido ao detector estrutural OCR estrito.
 */
export async function detectarPdfRaster(bytes: Uint8Array): Promise<DeteccaoPdfRaster> {
  if (bytes.length < 5 || String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') return { tipo: 'nao-pdf' }
  const loadingTask = carregarPdfjs().getDocument({ data: new Uint8Array(bytes) })
  try {
    const documento = await loadingTask.promise
    if (documento.numPages < 1 || documento.numPages > 10) return { tipo: 'raster-desconhecido', paginas: documento.numPages }
    let itensTexto = 0
    let paginasA4 = 0
    let paginasComTexto = 0
    let paginasTextoSobreImagem = 0
    for (let numero = 1; numero <= documento.numPages; numero++) {
      const pagina = await documento.getPage(numero)
      const texto = await pagina.getTextContent()
      itensTexto += texto.items.length
      const largura = pagina.view[2]!
      const altura = pagina.view[3]!
      if (largura > 570 && largura < 620 && altura > 815 && altura < 870) paginasA4++
      if (texto.items.length > 0) {
        paginasComTexto++
        if (await textoInvisivelSobreImagem(pagina, largura, altura)) paginasTextoSobreImagem++
      }
    }
    // Todo o texto do documento é uma camada INVISÍVEL sobre a imagem da página → não vale como PDF textual
    if (itensTexto > 0 && paginasComTexto > 0 && paginasTextoSobreImagem === paginasComTexto) return { tipo: 'textual-sobre-imagem', paginas: documento.numPages }
    if (itensTexto > 0) return { tipo: 'textual', paginas: documento.numPages }
    return paginasA4 === documento.numPages
      ? { tipo: 'candidato-raster-itau', paginas: documento.numPages }
      : { tipo: 'raster-desconhecido', paginas: documento.numPages }
  } catch {
    return { tipo: 'falha-renderizacao' }
  } finally {
    await loadingTask.destroy().catch(() => undefined)
  }
}

type Matriz = [number, number, number, number, number, number]
const multiplicar = (m: Matriz, n: Matriz): Matriz => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
]

/**
 * A página é uma IMAGEM que cobre (≥ 90%) a página E todo o texto dela é desenhado no modo de renderização 3 (invisível) — a assinatura de um escaneado
 * com camada OCR gerada por terceiros. Só operadores do PDF (nada de conteúdo, nome de arquivo ou metadado). Qualquer texto visível → falso.
 */
async function textoInvisivelSobreImagem(pagina: { getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }> }, largura: number, altura: number): Promise<boolean> {
  const OPS = (carregarPdfjs() as unknown as { OPS: Record<string, number> }).OPS
  let lista
  try {
    lista = await pagina.getOperatorList()
  } catch {
    return false
  }
  // O modo de renderização do texto (Tr) faz parte do estado gráfico (ISO 32000-1 §8.4.1): `q` o salva junto com a CTM e `Q` restaura os dois. O fim de
  // um Form XObject restaura o estado do início dele (o pdf.js emite paintFormXObjectBegin/End com save/restore implícitos).
  const pilha: Array<{ ctm: Matriz; modoTexto: number }> = []
  let ctm: Matriz = [1, 0, 0, 1, 0, 0]
  let modoTexto = 0
  let imagemCobre = false
  let textoInvisivel = false
  let textoVisivel = false
  const imagens = new Set([OPS['paintImageXObject'], OPS['paintInlineImageXObject'], OPS['paintImageXObjectRepeat'], OPS['paintImageMaskXObject']].filter((x): x is number => x !== undefined))
  const textos = new Set([OPS['showText'], OPS['showSpacedText'], OPS['nextLineShowText'], OPS['nextLineSetSpacingShowText']].filter((x): x is number => x !== undefined))
  for (let i = 0; i < lista.fnArray.length; i++) {
    const fn = lista.fnArray[i]!
    const args = lista.argsArray[i] ?? []
    if (fn === OPS['save']) pilha.push({ ctm, modoTexto })
    else if (fn === OPS['restore'] || fn === OPS['paintFormXObjectEnd']) {
      const anterior = pilha.pop()
      ctm = anterior?.ctm ?? [1, 0, 0, 1, 0, 0]
      modoTexto = anterior?.modoTexto ?? 0
    } else if (fn === OPS['paintFormXObjectBegin']) {
      pilha.push({ ctm, modoTexto })
      const matriz = args[0]
      if (Array.isArray(matriz) && matriz.length === 6 && matriz.every((x) => typeof x === 'number')) ctm = multiplicar(ctm, matriz as Matriz)
    } else if (fn === OPS['transform']) ctm = multiplicar(ctm, args as unknown as Matriz)
    else if (fn === OPS['setTextRenderingMode']) modoTexto = Number(args[0])
    else if (imagens.has(fn)) {
      const w = Math.hypot(ctm[0], ctm[1])
      const h = Math.hypot(ctm[2], ctm[3])
      if (w >= largura * 0.9 && h >= altura * 0.9) imagemCobre = true
    } else if (textos.has(fn)) {
      if (modoTexto === 3) textoInvisivel = true
      else textoVisivel = true
    }
  }
  return imagemCobre && textoInvisivel && !textoVisivel
}
