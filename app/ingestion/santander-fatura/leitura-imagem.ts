import type * as PdfjsTipos from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { Canvas } from '@napi-rs/canvas'
import { pdfjs as carregarPdfjs, canvas as carregarCanvas } from '../shared/bibliotecas.js'
import type {
  LeituraImagemSantanderLinha,
  RegistroExtraidoFaturaSantander,
  ResultadoExtracaoFaturaSantander
} from '../../domain/registro-extraido.js'
import type { PaginaTextoPdf } from '../pdf-texto.js'
import { classificarNaturezaSantander, ordenadasDasLinhasSantander, somarLancamentosSantander } from './extrair.js'
import { aplicarProvaDeCartao } from './prova-cartao.js'
import type { ColunaSantanderFatura } from './estrutura.js'

/**
 * Leitura da IMAGEM de fatura Santander híbrida (imagem nítida + camada de texto invisível de má qualidade).
 *
 * Só é acionada quando a camada de texto NÃO concilia com o resumo impresso. Para cada linha da camada, três fontes independentes de método:
 * (1) a própria camada, (2) OCR da coluna inteira a 300 dpi, (3) OCR da faixa da linha a 200 dpi — mais uma verificação GEOMÉTRICA do sinal
 * (traço à esquerda do valor), que não depende do OCR. Decisão por evidência, nunca por maioria simples:
 * - `confirmada`: as três coincidem (data válida e valor com duas casas);
 * - `corrigida`: as duas leituras de imagem coincidem e a camada diverge por PERDA de dígito (ou data inválida) — nunca por troca de dígito;
 * - `incerta`: qualquer outro caso — mantém a leitura da camada e registra os candidatos para decisão humana;
 * - `somente-imagem`: linha da tabela visível na imagem e ausente da camada — registrada, jamais promovida.
 * O resumo impresso NÃO entra na decisão: serve só para o revisor comparar (`residualDespesasCentavos`). Nenhum valor é ajustado para fechar total.
 */
export interface LinhaOcrSantander {
  texto: string
  bbox: { x0: number; y0: number; x1: number; y1: number }
  palavras: { texto: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[]
}

export interface LeitorOcrSantander {
  reconhecer(png: Uint8Array, modo: 'coluna' | 'linha'): Promise<{ linhas: LinhaOcrSantander[] }>
}

export const DPI_COLUNA = 300
export const DPI_LINHA = 200
/** A camada de texto fica ~10 px (a 300 dpi) ACIMA do centro da linha impressa; medido em 144 linhas reais (média −9,8 px, desvio 2,1). */
const DESLOCAMENTO_CAMADA_PX = 10
const TOLERANCIA_LINHA_PX = 14
const FOLGA_ULTIMA_LINHA_PX = 70
/** Densidade mínima de tinta (luminância) para considerar um pixel como traço. */
const LIMIAR_TINTA = 140

interface LeituraFonte {
  data: string | null
  centavos: number | null
  valorTexto: string | null
  negativo: boolean
  descricao: string
}

const RE_LINHA_LANCAMENTO = /^.{0,12}?(?<!\d)(\d{1,3}\s*[/.]\s*\d{1,2})\s+(.+?)\s+(?:\d{2}\/\d{2}\s+)?(-?\s?\d{1,3}(?:\.\d{3})*,\d{2})\s*$/
const RE_DATA_VALIDA = /^(\d{2})\/(\d{2})$/

function dataValida(data: string | null): data is string {
  if (data === null) return false
  const m = RE_DATA_VALIDA.exec(data)
  return m !== null && Number(m[1]) >= 1 && Number(m[1]) <= 31 && Number(m[2]) >= 1 && Number(m[2]) <= 12
}

export function lerLinhaLancamentoOcr(textoBruto: string): LeituraFonte | null {
  const m = RE_LINHA_LANCAMENTO.exec(textoBruto.replace(/\s+/g, ' ').trim())
  if (!m) return null
  const valorLimpo = m[3]!.replace(/\s/g, '')
  const negativo = valorLimpo.startsWith('-')
  const modulo = valorLimpo.replace(/^-/, '').replace(/\./g, '').replace(',', '')
  return {
    data: m[1]!.replace(/\s/g, '').replace('.', '/'),
    centavos: Number(modulo),
    valorTexto: valorLimpo.replace(/^-/, ''),
    negativo,
    descricao: m[2]!.trim()
  }
}

function digitos(texto: string): string {
  return texto.replace(/\D/g, '')
}

function distanciaAteUm(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  if (a.length === b.length) return [...a].filter((c, i) => c !== b[i]).length === 1
  const [curta, longa] = a.length < b.length ? [a, b] : [b, a]
  return [...longa].some((_, i) => longa.slice(0, i) + longa.slice(i + 1) === curta)
}

function subsequencia(curta: string, longa: string): boolean {
  let i = 0
  for (const c of longa) if (c === curta[i]) i++
  return i === curta.length
}

/**
 * A divergência entre a camada e a imagem é PERDA de dígito da camada (o defeito documentado: a camada de texto invisível descarta algarismos)?
 * Só então duas leituras de imagem coincidentes bastam para corrigir. Troca de um dígito por outro e dígito a mais na camada NÃO bastam:
 * numa fatura Master em que a camada concilia exatamente com o resumo (abril), as duas leituras de OCR coincidiram em oito trocas erradas
 * (3↔8, 8↔9…) — duas leituras do mesmo mecanismo podem repetir o mesmo erro. Data só é corrigida quando a data da camada é inválida.
 */
export function divergenciaExplicada(camada: { data: string; centavos: number }, imagem: { data: string; centavos: number }): boolean {
  const vc = String(camada.centavos)
  const vi = String(imagem.centavos)
  const valorOk = vc === vi || (vi.length > vc.length && vi.length - vc.length <= 2 && subsequencia(vc, vi))
  const dataOk = camada.data === imagem.data || (!dataValida(camada.data) && distanciaAteUm(digitos(camada.data), digitos(imagem.data)))
  return valorOk && dataOk
}

// --- verificação geométrica do sinal -----------------------------------------------------------------------------------------------------

interface Componente { x0: number; y0: number; x1: number; y1: number }

function componentesDeTinta(dados: Uint8ClampedArray, largura: number, altura: number): Componente[] {
  const tinta = new Uint8Array(largura * altura)
  for (let i = 0; i < largura * altura; i++) {
    const lum = 0.299 * dados[i * 4]! + 0.587 * dados[i * 4 + 1]! + 0.114 * dados[i * 4 + 2]!
    tinta[i] = lum < LIMIAR_TINTA ? 1 : 0
  }
  const visitado = new Uint8Array(largura * altura)
  const componentes: Componente[] = []
  const pilha: number[] = []
  for (let inicio = 0; inicio < tinta.length; inicio++) {
    if (!tinta[inicio] || visitado[inicio]) continue
    const caixa: Componente = { x0: largura, y0: altura, x1: 0, y1: 0 }
    pilha.push(inicio)
    visitado[inicio] = 1
    while (pilha.length > 0) {
      const p = pilha.pop()!
      const x = p % largura
      const y = (p - x) / largura
      if (x < caixa.x0) caixa.x0 = x
      if (x > caixa.x1) caixa.x1 = x
      if (y < caixa.y0) caixa.y0 = y
      if (y > caixa.y1) caixa.y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= largura || ny >= altura) continue
          const q = ny * largura + nx
          if (tinta[q] && !visitado[q]) {
            visitado[q] = 1
            pilha.push(q)
          }
        }
      }
    }
    componentes.push(caixa)
  }
  return componentes.sort((a, b) => a.x0 - b.x0)
}

/**
 * Há um traço de sinal negativo imediatamente à esquerda do primeiro dígito do valor? Verificação puramente geométrica sobre a faixa já
 * renderizada: o traço é o componente de tinta mais largo que alto, de altura mínima, centrado na altura do meio dos dígitos e encostado
 * (a no máximo ~1 altura de dígito) no primeiro dígito. `null` quando a faixa não permite decidir (sem dígitos).
 */
export function haTracoNegativo(dados: Uint8ClampedArray, largura: number, altura: number, valor: { x0: number; x1: number }): boolean | null {
  const comps = componentesDeTinta(dados, largura, altura)
  const nDigitos = comps.filter((c) => c.x0 >= valor.x0 - 2 && c.x1 <= valor.x1 + 2)
  const grandes = nDigitos.filter((c) => c.y1 - c.y0 + 1 >= 8)
  if (grandes.length === 0) return null
  const alturaDigito = Math.max(...grandes.map((c) => c.y1 - c.y0 + 1))
  const topo = Math.min(...grandes.map((c) => c.y0))
  const base = Math.max(...grandes.map((c) => c.y1))
  const primeiro = comps.find((c) => c.x0 >= valor.x0 - 2 && c.y1 - c.y0 + 1 >= alturaDigito * 0.6)
  if (!primeiro) return null
  const candidatosTraco = comps.filter((c) => {
    const l = c.x1 - c.x0 + 1
    const h = c.y1 - c.y0 + 1
    const centro = (c.y0 + c.y1) / 2
    const lacuna = primeiro.x0 - c.x1
    return c.x1 < primeiro.x0 && lacuna <= alturaDigito * 1.0 && l >= alturaDigito * 0.3 && l <= alturaDigito * 1.2 && l >= h * 1.5 && h <= alturaDigito * 0.3 &&
      centro >= topo + (base - topo) * 0.3 && centro <= topo + (base - topo) * 0.75
  })
  return candidatosTraco.length > 0
}

// --- renderização e OCR -------------------------------------------------------------------------------------------------------------------

type DocumentoPdf = Awaited<ReturnType<typeof PdfjsTipos.getDocument>['promise']>
type PaginaPdf = Awaited<ReturnType<DocumentoPdf['getPage']>>

interface RegiaoPt { x0: number; y0: number; x1: number; y1: number }

/**
 * A página é renderizada UMA vez por resolução (antes, cada recorte de coluna/linha renderizava a página inteira de novo: ~150 renderizações por
 * fatura) e cada região é um recorte de pixels inteiros dessa imagem. O deslocamento do recorte (`origemXPx`/`origemYPx`) é devolvido para que as
 * coordenadas do OCR continuem mapeáveis para a página.
 */
interface PaginaRasterizada { canvas: Canvas; escala: number }

/** Renderização EXATA de uma região (a região vai para a origem sem arredondar o recorte). Mais lenta: usada nas colunas e na releitura das faixas divergentes. */
async function renderizarRegiao(pagina: PaginaPdf, dpi: number, regiao: RegiaoPt, comPixels = false): Promise<{ png: Uint8Array; dados: Uint8ClampedArray; largura: number; altura: number }> {
  const escala = dpi / 72
  const largura = Math.max(1, Math.ceil((regiao.x1 - regiao.x0) * escala))
  const altura = Math.max(1, Math.ceil((regiao.y1 - regiao.y0) * escala))
  const canvas = carregarCanvas().createCanvas(largura, altura)
  const contexto = canvas.getContext('2d')
  contexto.fillStyle = '#fff'
  contexto.fillRect(0, 0, largura, altura)
  await pagina.render({ canvas, canvasContext: contexto, viewport: pagina.getViewport({ scale: escala }), transform: [1, 0, 0, 1, -regiao.x0 * escala, -regiao.y0 * escala] }).promise
  return { png: canvas.toBuffer('image/png'), dados: comPixels ? contexto.getImageData(0, 0, largura, altura).data : new Uint8ClampedArray(0), largura, altura }
}

async function rasterizarPagina(pagina: PaginaPdf, dpi: number): Promise<PaginaRasterizada> {
  const escala = dpi / 72
  const viewport = pagina.getViewport({ scale: escala })
  const canvas = carregarCanvas().createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)))
  const contexto = canvas.getContext('2d')
  contexto.fillStyle = '#fff'
  contexto.fillRect(0, 0, canvas.width, canvas.height)
  await pagina.render({ canvas, canvasContext: contexto, viewport }).promise
  return { canvas, escala }
}

function recortarRegiao(pagina: PaginaRasterizada, regiao: RegiaoPt, comPixels: boolean): { png: Uint8Array; dados: Uint8ClampedArray; largura: number; altura: number; origemXPx: number; origemYPx: number } {
  const x0 = Math.min(pagina.canvas.width - 1, Math.max(0, Math.floor(regiao.x0 * pagina.escala)))
  const y0 = Math.min(pagina.canvas.height - 1, Math.max(0, Math.floor(regiao.y0 * pagina.escala)))
  const x1 = Math.min(pagina.canvas.width, Math.max(x0 + 1, Math.ceil(regiao.x1 * pagina.escala)))
  const y1 = Math.min(pagina.canvas.height, Math.max(y0 + 1, Math.ceil(regiao.y1 * pagina.escala)))
  const largura = x1 - x0
  const altura = y1 - y0
  const recorte = carregarCanvas().createCanvas(largura, altura)
  const contexto = recorte.getContext('2d')
  contexto.drawImage(pagina.canvas, x0, y0, largura, altura, 0, 0, largura, altura)
  return { png: recorte.toBuffer('image/png'), dados: comPixels ? contexto.getImageData(0, 0, largura, altura).data : new Uint8ClampedArray(0), largura, altura, origemXPx: x0, origemYPx: y0 }
}

async function paginaTemImagem(pagina: PaginaPdf): Promise<boolean> {
  const ops = await pagina.getOperatorList()
  return ops.fnArray.some((f) => f === carregarPdfjs().OPS.paintImageXObject || f === carregarPdfjs().OPS.paintInlineImageXObject || f === carregarPdfjs().OPS.paintImageMaskXObject)
}

// --- orquestração ------------------------------------------------------------------------------------------------------------------------

interface LinhaImagemColuna {
  centroY: number
  x0: number
  x1: number
  y0: number
  y1: number
  leitura: LeituraFonte
}

interface LinhaCamada {
  indice: number
  registro: RegistroExtraidoFaturaSantander
  centroEsperadoY: number
}

/**
 * Deslocamento vertical (px a 300 dpi) entre a ordenada da camada e o centro da linha impressa, pela moda das diferenças entre linhas que
 * coincidem em data e valor nas duas fontes. Exige ao menos 3 coincidências concordando em ±4 px; senão devolve o padrão.
 */
export function estimarDeslocamentoPx(
  camada: readonly { registro: RegistroExtraidoFaturaSantander; centroEsperadoY: number }[],
  imagem: readonly { centroY: number; leitura: LeituraFonte }[]
): number {
  const diferencas: number[] = []
  for (const c of camada) {
    const v = Math.round(Math.abs(c.registro.valorReais) * 100)
    for (const i of imagem) {
      if (i.leitura.centavos === v && i.leitura.data === c.registro.dataOriginal) {
        const d = c.centroEsperadoY + DESLOCAMENTO_CAMADA_PX - i.centroY
        if (Math.abs(d) <= 120) diferencas.push(d)
      }
    }
  }
  let melhor: number[] = []
  for (const d of diferencas) {
    const grupo = diferencas.filter((x) => Math.abs(x - d) <= 4)
    if (grupo.length > melhor.length) melhor = grupo
  }
  if (melhor.length < 3) return DESLOCAMENTO_CAMADA_PX
  const ordenado = [...melhor].sort((a, b) => a - b)
  return ordenado[Math.floor(ordenado.length / 2)]!
}

function textoLeitura(l: LeituraFonte | null): { data: string | null; valor: string | null } | null {
  return l === null ? null : { data: l.data, valor: l.valorTexto }
}

function fontesIguais(a: LeituraFonte | null, b: LeituraFonte | null): boolean {
  return a !== null && b !== null && a.data === b.data && a.centavos === b.centavos
}

function leituraValida(l: LeituraFonte | null): l is LeituraFonte & { data: string; centavos: number } {
  return l !== null && dataValida(l.data) && l.centavos !== null && Number.isFinite(l.centavos)
}

export interface ResultadoLeituraImagemSantander {
  /** `null` quando o PDF não tem imagem (nada a conferir) ou a leitura não pôde ser executada. */
  resultado: ResultadoExtracaoFaturaSantander | null
  motivoNaoExecutada?: 'sem-imagem' | 'sem-linhas'
}

export async function lerImagemFaturaSantander(
  bytes: Uint8Array,
  paginasTexto: readonly PaginaTextoPdf[],
  extraido: ResultadoExtracaoFaturaSantander,
  leitor: LeitorOcrSantander,
  /** Colunas já lidas / total de colunas a ler (conhecido de antemão: páginas com imagem × colunas com lançamentos). Só apresentação. */
  aoProgredir?: (feitas: number, total: number) => void
): Promise<ResultadoLeituraImagemSantander> {
  const tarefa = carregarPdfjs().getDocument({ data: bytes.slice() })
  const documento = await tarefa.promise
  try {
    const paginasComRegistro = [...new Set(extraido.registros.map((r) => r.provenancia.pagina))]
    const temImagem = new Map<number, boolean>()
    for (const numero of paginasComRegistro) temImagem.set(numero, await paginaTemImagem(await documento.getPage(numero)))
    if (![...temImagem.values()].some(Boolean)) return { resultado: null, motivoNaoExecutada: 'sem-imagem' }

    const totalColunas = paginasComRegistro
      .filter((n) => temImagem.get(n))
      .reduce((soma, n) => soma + (['esquerda', 'direita'] as const).filter((c) => extraido.registros.some((r) => r.provenancia.pagina === n && r.provenancia.coluna === c)).length, 0)
    let colunasLidas = 0
    aoProgredir?.(0, totalColunas)
    const atualizados = new Map<RegistroExtraidoFaturaSantander, RegistroExtraidoFaturaSantander>()
    const somenteImagem: { pagina: number; coluna: ColunaSantanderFatura; y0: number; registro: RegistroExtraidoFaturaSantander }[] = []

    for (const numero of paginasComRegistro) {
      if (!temImagem.get(numero)) continue
      const pagina = await documento.getPage(numero)
      const textoPagina = paginasTexto.find((p) => p.numero === numero)
      if (!textoPagina) continue
      const alturaPt = textoPagina.altura
      const larguraPt = textoPagina.largura
      const escalaColuna = DPI_COLUNA / 72
      // Uma renderização por resolução e por página (reaproveitada por todos os recortes de coluna e de linha desta página).
      const rasterLinha = await rasterizarPagina(pagina, DPI_LINHA)

      for (const coluna of ['esquerda', 'direita'] as const) {
        const camada = extraido.registros.filter((r) => r.provenancia.pagina === numero && r.provenancia.coluna === coluna)
        if (camada.length === 0) continue
        const ordenadas = ordenadasDasLinhasSantander(textoPagina, coluna)
        const linhasCamada: LinhaCamada[] = camada.map((registro) => ({
          indice: registro.provenancia.indiceLinha,
          registro,
          centroEsperadoY: (alturaPt - (ordenadas.get(registro.provenancia.indiceLinha) ?? 0)) * escalaColuna - DESLOCAMENTO_CAMADA_PX
        }))

        const xCorte = larguraPt / 2
        const regiaoColuna: RegiaoPt = coluna === 'esquerda' ? { x0: 0, y0: 0, x1: xCorte, y1: alturaPt } : { x0: xCorte, y0: 0, x1: larguraPt, y1: alturaPt }
        const imagemColuna = await renderizarRegiao(pagina, DPI_COLUNA, regiaoColuna)
        const lidaColuna = await leitor.reconhecer(imagemColuna.png, 'coluna')
        const deslocamentoXPx = regiaoColuna.x0 * escalaColuna
        const linhasImagem: LinhaImagemColuna[] = []
        for (const l of lidaColuna.linhas) {
          const leitura = lerLinhaLancamentoOcr(l.texto)
          if (leitura === null) continue
          linhasImagem.push({
            centroY: (l.bbox.y0 + l.bbox.y1) / 2,
            x0: l.bbox.x0 + deslocamentoXPx,
            x1: l.bbox.x1 + deslocamentoXPx,
            y0: l.bbox.y0,
            y1: l.bbox.y1,
            leitura
          })
        }

        // Casamento um-para-um por proximidade vertical. O deslocamento entre a camada e a linha impressa é estimado nesta coluna pelas linhas em
        // que as duas fontes coincidem em data E valor (padrão de fev: ~10 px); sem evidência suficiente, vale o padrão.
        const deslocamento = estimarDeslocamentoPx(linhasCamada, linhasImagem)
        for (const c of linhasCamada) c.centroEsperadoY += DESLOCAMENTO_CAMADA_PX - deslocamento
        const pares: { camada: LinhaCamada; imagem: LinhaImagemColuna; distancia: number }[] = []
        for (const c of linhasCamada) {
          for (const i of linhasImagem) {
            const d = Math.abs(i.centroY - c.centroEsperadoY)
            if (d <= TOLERANCIA_LINHA_PX) pares.push({ camada: c, imagem: i, distancia: d })
          }
        }
        pares.sort((a, b) => a.distancia - b.distancia)
        const camadaUsada = new Set<LinhaCamada>()
        const imagemUsada = new Set<LinhaImagemColuna>()
        const casados: { camada: LinhaCamada; imagem: LinhaImagemColuna }[] = []
        for (const p of pares) {
          if (camadaUsada.has(p.camada) || imagemUsada.has(p.imagem)) continue
          camadaUsada.add(p.camada)
          imagemUsada.add(p.imagem)
          casados.push({ camada: p.camada, imagem: p.imagem })
        }

        const lerFaixa = async (imagem: LinhaImagemColuna): Promise<{ leitura: LeituraFonte | null; traco: boolean | null; png: Uint8Array }> => {
          const faixa: RegiaoPt = {
            x0: Math.max(0, (imagem.x0 - 60) / escalaColuna),
            x1: Math.min(larguraPt, (imagem.x1 + 30) / escalaColuna),
            y0: Math.max(0, (imagem.y0 - 10) / escalaColuna),
            y1: Math.min(alturaPt, (imagem.y1 + 10) / escalaColuna)
          }
          const lerRenderizada = async (renderizada: { png: Uint8Array; dados: Uint8ClampedArray; largura: number; altura: number }) => {
            const lida = await leitor.reconhecer(renderizada.png, 'linha')
            const texto = lida.linhas.map((l) => l.texto).join(' ')
            const leitura = lerLinhaLancamentoOcr(texto)
            let traco: boolean | null = null
            if (leitura !== null) {
              const palavras = lida.linhas.flatMap((l) => l.palavras)
              const palavraValor = [...palavras].reverse().find((p) => /\d{1,3}(?:\.\d{3})*,\d{2}$/.test(p.texto.replace(/\s/g, '')))
              if (palavraValor) {
                traco = haTracoNegativo(renderizada.dados, renderizada.largura, renderizada.altura, { x0: palavraValor.bbox.x0, x1: palavraValor.bbox.x1 })
              }
            }
            return { leitura, traco, png: renderizada.png }
          }
          // Caminho rápido: recorte do raster único da página. Só quando a faixa concorda com a leitura da coluna a linha é decidida por ele; qualquer
          // divergência (ou faixa ilegível) é relida com a renderização exata da faixa — o mesmo método de antes —, para que a otimização nunca
          // reduza a evidência de uma linha.
          const rapida = await lerRenderizada(recortarRegiao(rasterLinha, faixa, true))
          if (rapida.leitura !== null && fontesIguais(rapida.leitura, imagem.leitura)) return rapida
          return lerRenderizada(await renderizarRegiao(pagina, DPI_LINHA, faixa, true))
        }

        for (const { camada: c, imagem } of casados) {
          const faixa = await lerFaixa(imagem)
          atualizados.set(c.registro, comRecorteParaRevisao(decidirLinha(c.registro, imagem.leitura, faixa.leitura, faixa.traco), faixa.png))
        }
        for (const c of linhasCamada) {
          if (camadaUsada.has(c)) continue
          // Sem linha correspondente na imagem: o recorte é a faixa onde a camada de texto diz que a linha está (a revisão humana decide).
          const recorteEsperado = recortarRegiao(rasterLinha, {
            x0: regiaoColuna.x0, x1: regiaoColuna.x1,
            y0: Math.max(0, (c.centroEsperadoY - 45) / escalaColuna), y1: Math.min(alturaPt, (c.centroEsperadoY + 45) / escalaColuna)
          }, false)
          atualizados.set(c.registro, comRecorteParaRevisao({
            ...c.registro,
            leituraImagem: {
              situacao: 'incerta', camada: textoLeitura(leituraDaCamada(c.registro)), ocrColuna: null, ocrLinha: null, sinal: 'nao-comprovado', verificacaoSinal: { ocrColuna: null, ocrLinha: null, traco: null },
              motivo: 'linha não localizada na imagem'
            }
          }, recorteEsperado.png))
        }

        // Linhas da tabela visíveis na imagem e ausentes da camada (inclusive uma primeira linha que a camada perdeu inteira).
        // A tabela pode começar por uma linha que a camada perdeu inteira; o limite inferior é a última linha da camada mais uma linha.
        const baseTabela = Math.max(...linhasCamada.map((c) => c.centroEsperadoY)) + FOLGA_ULTIMA_LINHA_PX
        for (const imagem of linhasImagem) {
          if (imagemUsada.has(imagem) || imagem.centroY > baseTabela) continue
          if (/total/i.test(imagem.leitura.descricao)) continue
          const vizinha = [...linhasCamada].filter((c) => c.centroEsperadoY <= imagem.centroY).sort((a, b) => b.centroEsperadoY - a.centroEsperadoY)[0] ?? linhasCamada[0]!
          const faixa = await lerFaixa(imagem)
          const leitura = imagem.leitura
          const negativo = leitura.negativo
          const valorReais = (leitura.centavos ?? 0) / 100 * (negativo ? -1 : 1)
          const secao = vizinha.registro.secaoOriginal
          somenteImagem.push({
            pagina: numero, coluna, y0: imagem.centroY,
            registro: {
              documentoFisicoId: extraido.documentoFisicoId,
              provenancia: { pagina: numero, coluna, indiceLinha: 0, regiaoImagem: { y0: imagem.y0, y1: imagem.y1 } },
              natureza: classificarNaturezaSantander(leitura.descricao, secao, valorReais),
              secaoOriginal: secao,
              titularObservado: vizinha.registro.titularObservado,
              cartaoObservado: vizinha.registro.cartaoObservado,
              ...(vizinha.registro.cartaoPorOrdemDeLeitura !== undefined ? { cartaoPorOrdemDeLeitura: vizinha.registro.cartaoPorOrdemDeLeitura } : {}),
              ...(vizinha.registro.titularPorOrdemDeLeitura !== undefined ? { titularPorOrdemDeLeitura: vizinha.registro.titularPorOrdemDeLeitura } : {}),
              produtoObservado: vizinha.registro.produtoObservado,
              dataOriginal: leitura.data ?? '',
              descricaoOriginal: leitura.descricao,
              parcela: null,
              valorReais,
              valorDolares: null,
              internacional: false,
              textoValorReaisOriginal: leitura.valorTexto ?? '',
              textoValorDolaresOriginal: null,
              leituraImagem: {
                situacao: 'somente-imagem', camada: null, ocrColuna: textoLeitura(leitura), ocrLinha: textoLeitura(faixa.leitura), sinal: 'nao-comprovado',
                verificacaoSinal: { ocrColuna: leitura.negativo, ocrLinha: faixa.leitura === null ? null : faixa.leitura.negativo, traco: faixa.traco },
                motivo: 'linha visível na imagem e ausente da camada de texto; leitura sem confirmação independente',
                recortePngBase64: Buffer.from(faixa.png).toString('base64')
              }
            }
          })
        }
        colunasLidas++
        aoProgredir?.(colunasLidas, totalColunas)
      }
    }

    // Reconstrói a lista na ordem original; linhas só-imagem entram pela posição vertical dentro da própria coluna.
    const registros: RegistroExtraidoFaturaSantander[] = []
    const ordemColuna = { esquerda: 0, direita: 1 } as const
    const chaveOrdem = (pagina: number, coluna: ColunaSantanderFatura) => pagina * 2 + ordemColuna[coluna]
    const pendentes = [...somenteImagem].sort((a, b) => chaveOrdem(a.pagina, a.coluna) - chaveOrdem(b.pagina, b.coluna) || a.y0 - b.y0)
    const ordenadasPorColuna = new Map<string, Map<number, number>>()
    const centroDe = (r: RegistroExtraidoFaturaSantander): number => {
      const chave = `${r.provenancia.pagina}:${r.provenancia.coluna}`
      let mapa = ordenadasPorColuna.get(chave)
      if (!mapa) {
        const texto = paginasTexto.find((p) => p.numero === r.provenancia.pagina)!
        mapa = ordenadasDasLinhasSantander(texto, r.provenancia.coluna)
        ordenadasPorColuna.set(chave, mapa)
      }
      const texto = paginasTexto.find((p) => p.numero === r.provenancia.pagina)!
      return (texto.altura - (mapa.get(r.provenancia.indiceLinha) ?? 0)) * (DPI_COLUNA / 72) - DESLOCAMENTO_CAMADA_PX
    }
    for (const r of extraido.registros) {
      const chaveR = chaveOrdem(r.provenancia.pagina, r.provenancia.coluna)
      while (pendentes.length > 0 && (chaveOrdem(pendentes[0]!.pagina, pendentes[0]!.coluna) < chaveR || (chaveOrdem(pendentes[0]!.pagina, pendentes[0]!.coluna) === chaveR && pendentes[0]!.y0 < centroDe(r)))) {
        registros.push(pendentes.shift()!.registro)
      }
      registros.push(atualizados.get(r) ?? r)
    }
    registros.push(...pendentes.map((p) => p.registro))
    // As leituras alternativas das linhas incertas/corrigidas podem fechar o "VALOR TOTAL" de um cartão que a camada de texto sozinha não fechava.
    const registrosComProva = aplicarProvaDeCartao(registros, extraido.blocosDeCartao ?? [])

    const contar = (s: LeituraImagemSantanderLinha['situacao']) => registros.filter((r) => r.leituraImagem?.situacao === s).length
    const somas = somarLancamentosSantander(registros)
    const declarado = extraido.documento.resumoDeclarado
    return {
      resultado: {
        ...extraido,
        registros: registrosComProva,
        documento: {
          ...extraido.documento,
          // A leitura por imagem melhora a EVIDÊNCIA, mas nesta etapa nunca promove um documento: sem conferência humana das linhas
          // corrigidas/incertas, o status do resumo impresso permanece o da camada (divergente nunca vira exata aqui).
          reconciliacaoLancamentos: extraido.documento.reconciliacaoLancamentos,
          leituraImagem: {
            linhasConfirmadas: contar('confirmada'),
            linhasCorrigidas: contar('corrigida'),
            linhasIncertas: contar('incerta'),
            linhasSomenteImagem: contar('somente-imagem'),
            residualDespesasCentavos: declarado === null ? null : Math.round((declarado.despesasBrasil + declarado.despesasExterior) * 100) - somas.despesas
          }
        }
      }
    }
  } finally {
    await tarefa.destroy().catch(() => undefined)
  }
}

/**
 * A revisão humana precisa VER a linha: toda linha que não ficou `confirmada` (corrigida, incerta) carrega o recorte da própria fatura (PNG a 200 dpi,
 * base64) como evidência observada. Linha confirmada pelas três fontes não precisa de recorte — manter o payload pequeno.
 */
function comRecorteParaRevisao(registro: RegistroExtraidoFaturaSantander, png: Uint8Array): RegistroExtraidoFaturaSantander {
  if (!registro.leituraImagem || registro.leituraImagem.situacao === 'confirmada') return registro
  return { ...registro, leituraImagem: { ...registro.leituraImagem, recortePngBase64: Buffer.from(png).toString('base64') } }
}

function leituraDaCamada(r: RegistroExtraidoFaturaSantander): LeituraFonte {
  const centavos = Math.round(Math.abs(r.valorReais) * 100)
  return { data: r.dataOriginal, centavos, valorTexto: (centavos / 100).toFixed(2).replace('.', ','), negativo: r.valorReais < 0, descricao: r.descricaoOriginal }
}

/** Decide a situação de UMA linha com as três leituras e o traço. Função pura: é onde mora a política de evidência. */
export function decidirLinha(
  registro: RegistroExtraidoFaturaSantander,
  ocrColuna: LeituraFonte | null,
  ocrLinha: LeituraFonte | null,
  traco: boolean | null
): RegistroExtraidoFaturaSantander {
  const camada = leituraDaCamada(registro)
  const verificacaoSinal = { ocrColuna: ocrColuna === null ? null : ocrColuna.negativo, ocrLinha: ocrLinha === null ? null : ocrLinha.negativo, traco }
  const base = { camada: textoLeitura(camada), ocrColuna: textoLeitura(ocrColuna), ocrLinha: textoLeitura(ocrLinha), verificacaoSinal }
  const incerta = (motivo: string, sinal: LeituraImagemSantanderLinha['sinal'] = 'nao-comprovado'): RegistroExtraidoFaturaSantander => ({
    ...registro, leituraImagem: { situacao: 'incerta', ...base, sinal, motivo }
  })

  // Sinal. Verificações: OCR da coluna, OCR da linha e o traço geométrico (independente do OCR); `null` = a fonte não pôde decidir.
  // - Linha que a camada JÁ trata como crédito/pagamento (pela seção do documento): qualquer verificação negativa confirma; só a unanimidade
  //   de "sem sinal" é conflito.
  // - Linha comum: virar crédito exige as TRÊS verificações negativas; ficar positiva exige ao menos duas verificações e nenhuma negativa;
  //   o meio-termo (alguma negativa, alguma não) nunca é decidido.
  const camadaSugereNegativo = registro.natureza === 'pagamento' || registro.natureza === 'credito-nao-classificado'
  const decididas = [verificacaoSinal.ocrColuna, verificacaoSinal.ocrLinha, verificacaoSinal.traco].filter((v): v is boolean => v !== null)
  const negativas = decididas.filter(Boolean).length
  let sinal: LeituraImagemSantanderLinha['sinal']
  if (camadaSugereNegativo) sinal = negativas > 0 ? 'negativo' : decididas.length >= 2 ? 'positivo' : 'nao-comprovado'
  else if (negativas === 3) sinal = 'negativo'
  else if (negativas === 0 && decididas.length >= 2) sinal = 'positivo'
  else sinal = 'nao-comprovado'
  if (sinal === 'nao-comprovado') return incerta('sinal do valor não comprovado pelas verificações da imagem')
  if (sinal === 'positivo' && camadaSugereNegativo) return incerta('a camada trata a linha como crédito, mas a imagem não mostra o sinal negativo', 'positivo')

  if (!leituraValida(ocrColuna) || !leituraValida(ocrLinha)) return incerta('leitura de imagem inválida (data ou valor)', sinal)
  const concordamImagens = fontesIguais(ocrColuna, ocrLinha)
  if (leituraValida(camada) && fontesIguais(camada, ocrColuna) && concordamImagens) {
    const criaCredito = sinal === 'negativo' && !camadaSugereNegativo
    if (!criaCredito) return { ...registro, leituraImagem: { situacao: 'confirmada', ...base, sinal, motivo: 'camada e as duas leituras de imagem coincidem' } }
    return reclassificarComoCredito(registro, base, 'sinal negativo comprovado na imagem; a camada de texto perdeu o sinal')
  }
  if (!concordamImagens) return incerta('as duas leituras de imagem divergem entre si', sinal)
  if (!divergenciaExplicada({ data: camada.data ?? '', centavos: camada.centavos! }, { data: ocrColuna.data, centavos: ocrColuna.centavos })) {
    return incerta('a camada diverge da imagem de modo não explicado por perda de dígito (troca ou dígito a mais exigem decisão humana)', sinal)
  }
  const corrigido: RegistroExtraidoFaturaSantander = {
    ...registro,
    dataOriginal: ocrColuna.data,
    valorReais: ocrColuna.centavos / 100 * (sinal === 'negativo' && !camadaSugereNegativo ? -1 : registro.valorReais < 0 ? -1 : 1),
    leituraImagem: { situacao: 'corrigida', ...base, sinal, motivo: 'duas leituras de imagem coincidem e a camada perdeu dígito(s) do valor ou tem data inválida' }
  }
  return sinal === 'negativo' && !camadaSugereNegativo
    ? { ...corrigido, natureza: classificarNaturezaSantander(registro.descricaoOriginal, registro.secaoOriginal, corrigido.valorReais) }
    : corrigido
}

function reclassificarComoCredito(
  registro: RegistroExtraidoFaturaSantander,
  base: Pick<LeituraImagemSantanderLinha, 'camada' | 'ocrColuna' | 'ocrLinha' | 'verificacaoSinal'>,
  motivo: string
): RegistroExtraidoFaturaSantander {
  const valorReais = -Math.abs(registro.valorReais)
  return {
    ...registro,
    valorReais,
    natureza: classificarNaturezaSantander(registro.descricaoOriginal, registro.secaoOriginal, valorReais),
    leituraImagem: { situacao: 'corrigida', ...base, sinal: 'negativo', motivo }
  }
}
