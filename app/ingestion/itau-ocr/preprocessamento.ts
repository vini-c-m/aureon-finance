import type { Canvas, Image } from '@napi-rs/canvas'
import { canvas as carregarCanvas } from '../shared/bibliotecas.js'
import type { BoundingBoxOcr, VariantePreProcessamento } from './contrato.js'

export interface ImagemPreparada {
  png: Buffer
  largura: number
  altura: number
}

/**
 * Decodifica o PNG da página UMA vez por buffer. Antes, cada célula (centenas por página) decodificava a página inteira de novo (~35 MB), o que
 * esgotava a memória em máquinas modestas (falha de renderização). A chave é o próprio buffer: o cache some quando a página é descartada.
 */
const IMAGENS_DECODIFICADAS = new WeakMap<Uint8Array, Promise<Image>>()
function carregarPagina(paginaPng: Uint8Array): Promise<Image> {
  let imagem = IMAGENS_DECODIFICADAS.get(paginaPng)
  if (!imagem) {
    imagem = carregarCanvas().loadImage(Buffer.from(paginaPng.buffer, paginaPng.byteOffset, paginaPng.byteLength))
    IMAGENS_DECODIFICADAS.set(paginaPng, imagem)
  }
  return imagem
}

/** Detecta somente tinta na faixa reservada anterior à data; não lê nem guarda texto. */
export async function detectarIconeNaFaixa(paginaPng: Uint8Array, linha: BoundingBoxOcr): Promise<boolean> {
  const imagem = await carregarPagina(paginaPng)
  const x = Math.max(0, Math.floor(linha.x))
  const y = Math.max(0, Math.floor(linha.y))
  const largura = Math.min(60, imagem.width - x)
  const altura = Math.min(Math.max(1, Math.ceil(linha.altura)), imagem.height - y)
  if (largura <= 0 || altura <= 0) return false
  const canvas = carregarCanvas().createCanvas(largura, altura)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(imagem, x, y, largura, altura, 0, 0, largura, altura)
  const pixels = ctx.getImageData(0, 0, largura, altura).data
  let escuros = 0
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! < 185) escuros++
  // O ícone é uma mancha densa; texto de data não entra nesta faixa.
  return escuros / (largura * altura) >= 0.08
}

function limitar(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)))
}

function limiarOtsu(cinza: Uint8ClampedArray): number {
  const hist = new Uint32Array(256)
  for (let i = 0; i < cinza.length; i += 4) {
    const tom = cinza[i]!
    hist[tom] = hist[tom]! + 1
  }
  const total = cinza.length / 4
  let soma = 0
  for (let i = 0; i < 256; i++) soma += i * hist[i]!
  let pesoFundo = 0
  let somaFundo = 0
  let melhor = 127
  let melhorVariancia = -1
  for (let i = 0; i < 256; i++) {
    pesoFundo += hist[i]!
    if (pesoFundo === 0) continue
    const pesoFrente = total - pesoFundo
    if (pesoFrente === 0) break
    somaFundo += i * hist[i]!
    const mediaFundo = somaFundo / pesoFundo
    const mediaFrente = (soma - somaFundo) / pesoFrente
    const variancia = pesoFundo * pesoFrente * (mediaFundo - mediaFrente) ** 2
    if (variancia > melhorVariancia) {
      melhorVariancia = variancia
      melhor = i
    }
  }
  return melhor
}

function aplicarCinzaContraste(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const y = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!
    const contrastado = limitar((y - 128) * 1.35 + 128)
    data[i] = contrastado
    data[i + 1] = contrastado
    data[i + 2] = contrastado
  }
}

function aplicarOtsu(data: Uint8ClampedArray): void {
  const limiar = limiarOtsu(data)
  for (let i = 0; i < data.length; i += 4) {
    const v = data[i]! <= limiar ? 0 : 255
    data[i] = v
    data[i + 1] = v
    data[i + 2] = v
  }
}

function aplicarAdaptativo(data: Uint8ClampedArray, largura: number, altura: number): void {
  const origem = new Uint8ClampedArray(data)
  const integral = new Uint32Array((largura + 1) * (altura + 1))
  for (let y = 1; y <= altura; y++) {
    let somaLinha = 0
    for (let x = 1; x <= largura; x++) {
      somaLinha += origem[((y - 1) * largura + (x - 1)) * 4]!
      integral[y * (largura + 1) + x] = integral[(y - 1) * (largura + 1) + x]! + somaLinha
    }
  }
  const raio = 16
  for (let y = 0; y < altura; y++) {
    for (let x = 0; x < largura; x++) {
      const x0 = Math.max(0, x - raio)
      const y0 = Math.max(0, y - raio)
      const x1 = Math.min(largura - 1, x + raio)
      const y1 = Math.min(altura - 1, y + raio)
      const passo = largura + 1
      const soma = integral[(y1 + 1) * passo + (x1 + 1)]! - integral[y0 * passo + (x1 + 1)]! - integral[(y1 + 1) * passo + x0]! + integral[y0 * passo + x0]!
      const media = soma / ((x1 - x0 + 1) * (y1 - y0 + 1))
      const i = (y * largura + x) * 4
      const v = origem[i]! < media - 12 ? 0 : 255
      data[i] = v
      data[i + 1] = v
      data[i + 2] = v
    }
  }
}

export async function prepararCelula(
  paginaPng: Uint8Array,
  bbox: BoundingBoxOcr,
  variante: VariantePreProcessamento,
  opcoes: { padding?: number; upscale?: number; removerIcone?: boolean } = {}
): Promise<ImagemPreparada> {
  const imagem = await carregarPagina(paginaPng)
  const padding = opcoes.padding ?? 12
  const escala = opcoes.upscale ?? 1
  const x = Math.max(0, Math.floor(bbox.x - padding))
  const y = Math.max(0, Math.floor(bbox.y - padding))
  const larguraOrigem = Math.min(imagem.width - x, Math.ceil(bbox.largura + padding * 2))
  const alturaOrigem = Math.min(imagem.height - y, Math.ceil(bbox.altura + padding * 2))
  const canvas = carregarCanvas().createCanvas(Math.max(1, larguraOrigem * escala), Math.max(1, alturaOrigem * escala))
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(imagem, x, y, larguraOrigem, alturaOrigem, 0, 0, canvas.width, canvas.height)
  if (opcoes.removerIcone) {
    ctx.fillStyle = '#fff'
    // A faixa reservada fica antes da data; a remoção é física (pixels
    // brancos), nunca uma substituição textual do resultado.
    const inicioFaixa = Math.min(canvas.width - 1, padding * escala)
    const fimFaixa = Math.min(canvas.width, (padding + 60) * escala)
    const faixa = ctx.getImageData(inicioFaixa, 0, Math.max(1, fimFaixa - inicioFaixa), canvas.height).data
    let pixelsEscuros = 0
    for (let i = 0; i < faixa.length; i += 4) if (faixa[i]! < 185) pixelsEscuros++
    if (pixelsEscuros / Math.max(1, faixa.length / 4) >= 0.006) {
      // Remoção física: pixels brancos, nunca substituição do texto OCR.
      ctx.fillRect(0, 0, fimFaixa, canvas.height)
    }
  }
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
  aplicarCinzaContraste(pixels.data)
  if (variante === 'otsu') aplicarOtsu(pixels.data)
  else if (variante === 'adaptativo') aplicarAdaptativo(pixels.data, canvas.width, canvas.height)
  ctx.putImageData(pixels, 0, 0)
  return { png: canvas.toBuffer('image/png'), largura: canvas.width, altura: canvas.height }
}

export async function recortarLinha(paginaPng: Uint8Array, bbox: BoundingBoxOcr): Promise<Buffer> {
  const imagem = await carregarPagina(paginaPng)
  const canvas = carregarCanvas().createCanvas(Math.max(1, Math.ceil(bbox.largura)), Math.max(1, Math.ceil(bbox.altura)))
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(imagem, bbox.x, bbox.y, bbox.largura, bbox.altura, 0, 0, canvas.width, canvas.height)
  return canvas.toBuffer('image/png')
}

export function localizarIntervalosPorLinhas(canvas: Canvas, inicioX: number, fimX: number): BoundingBoxOcr[] {
  const ctx = canvas.getContext('2d')
  const largura = canvas.width
  const altura = canvas.height
  const pixels = ctx.getImageData(0, 0, largura, altura).data
  const candidatos: number[] = []
  const passoX = 2
  const amostras = Math.max(1, Math.floor((fimX - inicioX) / passoX))
  for (let y = Math.round(altura * 0.08); y < Math.round(altura * 0.93); y++) {
    let escuros = 0
    for (let x = inicioX; x < fimX; x += passoX) {
      const i = (y * largura + x) * 4
      const cinza = (pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3
      if (cinza < 220) escuros++
    }
    if (escuros / amostras >= 0.57) candidatos.push(y)
  }
  const linhas: number[] = []
  let grupo: number[] = []
  for (const y of candidatos) {
    if (grupo.length === 0 || y - grupo[grupo.length - 1]! <= 4) grupo.push(y)
    else {
      linhas.push(Math.round(grupo.reduce((a, b) => a + b, 0) / grupo.length))
      grupo = [y]
    }
  }
  if (grupo.length > 0) linhas.push(Math.round(grupo.reduce((a, b) => a + b, 0) / grupo.length))

  const intervalos: BoundingBoxOcr[] = []
  for (let i = 0; i < linhas.length - 1; i++) {
    const a = linhas[i]!
    const b = linhas[i + 1]!
    const distancia = b - a
    if (distancia >= 58 && distancia <= 92) {
      intervalos.push({ x: inicioX, y: a + 2, largura: fimX - inicioX, altura: distancia - 4 })
    } else if (distancia >= 118 && distancia <= 184) {
      const partes = Math.round(distancia / 75)
      if (partes === 2) {
        const meio = Math.round((a + b) / 2)
        intervalos.push({ x: inicioX, y: a + 2, largura: fimX - inicioX, altura: meio - a - 4 })
        intervalos.push({ x: inicioX, y: meio + 2, largura: fimX - inicioX, altura: b - meio - 4 })
      }
    }
  }
  return intervalos
}

/** Largura (px a 300 dpi) da janela da data ancorada na borda direita: cobre "dd/mm" sem alcançar o ícone nem a descrição. Calibrada nas faturas reais. */
export const JANELA_DATA_PX = 77

interface ComponenteTinta { x0: number; x1: number; y0: number; y1: number; n: number }

function componentesDaMascara(mascara: Uint8Array, largura: number, altura: number): ComponenteTinta[] {
  const visitado = new Uint8Array(largura * altura)
  const componentes: ComponenteTinta[] = []
  const pilha: number[] = []
  for (let inicio = 0; inicio < mascara.length; inicio++) {
    if (!mascara[inicio] || visitado[inicio]) continue
    const c: ComponenteTinta = { x0: largura, x1: 0, y0: altura, y1: 0, n: 0 }
    pilha.push(inicio)
    visitado[inicio] = 1
    while (pilha.length > 0) {
      const p = pilha.pop()!
      const x = p % largura
      const y = (p - x) / largura
      c.n++
      if (x < c.x0) c.x0 = x
      if (x > c.x1) c.x1 = x
      if (y < c.y0) c.y0 = y
      if (y > c.y1) c.y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= largura || ny >= altura) continue
          const q = ny * largura + nx
          if (mascara[q] && !visitado[q]) {
            visitado[q] = 1
            pilha.push(q)
          }
        }
      }
    }
    componentes.push(c)
  }
  return componentes
}

/**
 * Recorte da DATA pela posição real da célula (não por deslocamento fixo): localiza os dígitos da linha por componentes de tinta, separa a data
 * da descrição pela maior folga horizontal e usa uma janela de largura fixa ANCORADA na borda direita da data. O deslocamento fixo antigo
 * (+76 px a partir da coluna) cortava o primeiro dígito quando o ícone (@, celular) ficava colado à data. Filetes horizontais são apagados
 * e o recorte é ampliado 3×. Devolve `null` quando a linha não tem dígitos localizáveis (o chamador mantém o recorte antigo).
 */
export async function prepararDataSegmentada(
  paginaPng: Uint8Array,
  linha: BoundingBoxOcr,
  variante: VariantePreProcessamento
): Promise<ImagemPreparada | null> {
  const imagem = await carregarPagina(paginaPng)
  const alturaCelula = Math.max(26, Math.min(40, Math.round(linha.altura * 0.56)))
  const x0 = Math.max(0, Math.floor(linha.x + 10))
  const y0 = Math.max(0, Math.floor(linha.y + 4 - 6))
  const largura = Math.min(220, imagem.width - x0)
  const altura = Math.min(alturaCelula + 12, imagem.height - y0)
  if (largura <= 0 || altura <= 0) return null
  const origem = carregarCanvas().createCanvas(largura, altura)
  const octx = origem.getContext('2d')
  octx.drawImage(imagem, x0, y0, largura, altura, 0, 0, largura, altura)
  const pixels = octx.getImageData(0, 0, largura, altura)
  const mascara = new Uint8Array(largura * altura)
  for (let i = 0; i < largura * altura; i++) mascara[i] = pixels.data[i * 4]! < 150 ? 1 : 0
  for (let y = 0; y < altura; y++) {
    let soma = 0
    for (let x = 0; x < largura; x++) soma += mascara[y * largura + x]!
    if (soma > largura * 0.6) for (let x = 0; x < largura; x++) mascara[y * largura + x] = 0
  }
  const meio = altura / 2
  const digitos = componentesDaMascara(mascara, largura, altura)
    .filter((c) => c.y1 - c.y0 + 1 >= 13 && c.y1 - c.y0 + 1 <= 34 && c.n >= 12 && Math.abs((c.y0 + c.y1) / 2 - meio) < 14)
    .sort((a, b) => a.x0 - b.x0)
  if (digitos.length === 0) return null
  let corte = -1
  let maiorFolga = 0
  for (let i = 0; i < digitos.length - 1; i++) {
    const folga = digitos[i + 1]!.x0 - digitos[i]!.x1
    if (digitos[i]!.x1 > 60 && folga > maiorFolga) {
      maiorFolga = folga
      corte = i
    }
  }
  const dataComponentes = maiorFolga >= 18 ? digitos.slice(0, corte + 1) : digitos
  const xb = dataComponentes[dataComponentes.length - 1]!.x1
  const xa = Math.max(0, xb - JANELA_DATA_PX + 1)
  const dentro = dataComponentes.filter((c) => c.x1 > xa)
  const yb = Math.max(...dentro.map((c) => c.y1))
  const ya = Math.min(...dentro.map((c) => c.y0))
  const ww = xb - xa + 1
  const hh = yb - ya + 1
  const recorte = carregarCanvas().createCanvas(ww, hh)
  const rctx = recorte.getContext('2d')
  const rd = rctx.createImageData(ww, hh)
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < ww; x++) {
      const k = ((y + ya) * largura + (x + xa)) * 4
      const j = (y * ww + x) * 4
      const g = pixels.data[k]!
      rd.data[j] = rd.data[j + 1] = rd.data[j + 2] = g
      rd.data[j + 3] = 255
    }
  }
  for (let y = 0; y < hh; y++) {
    let escuros = 0
    for (let x = 0; x < ww; x++) if (rd.data[(y * ww + x) * 4]! < 150) escuros++
    if (escuros > ww * 0.6) for (let x = 0; x < ww; x++) { const j = (y * ww + x) * 4; rd.data[j] = rd.data[j + 1] = rd.data[j + 2] = 255 }
  }
  rctx.putImageData(rd, 0, 0)
  const ESCALA = 3
  const BORDA = 24
  const saida = carregarCanvas().createCanvas(ww * ESCALA + 2 * BORDA, hh * ESCALA + 2 * BORDA)
  const sctx = saida.getContext('2d')
  sctx.fillStyle = '#fff'
  sctx.fillRect(0, 0, saida.width, saida.height)
  sctx.imageSmoothingEnabled = true
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(recorte, BORDA, BORDA, ww * ESCALA, hh * ESCALA)
  if (variante !== 'cinza-contraste') {
    const saidaPixels = sctx.getImageData(0, 0, saida.width, saida.height)
    if (variante === 'otsu') aplicarOtsu(saidaPixels.data)
    else if (variante === 'adaptativo') aplicarAdaptativo(saidaPixels.data, saida.width, saida.height)
    sctx.putImageData(saidaPixels, 0, 0)
  }
  return { png: saida.toBuffer('image/png'), largura: saida.width, altura: saida.height }
}
