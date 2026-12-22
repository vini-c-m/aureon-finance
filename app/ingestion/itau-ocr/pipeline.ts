import type * as PdfjsTipos from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { Canvas } from '@napi-rs/canvas'
import { pdfjs as carregarPdfjs, canvas as carregarCanvas } from '../shared/bibliotecas.js'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import { ehLinhaSubtotal } from '../itau-fatura/estrutura.js'
import type {
  BoundingBoxOcr,
  ClassificacaoOcr,
  EvidenciaCampoOcr,
  LeituraCelulaOcr,
  LinhaOcrItau,
  ResultadoOcrItau,
  SecaoOcrItau,
  SugestaoLinhaOcrItau,
  VariantePreProcessamento
} from './contrato.js'
import { detectarIconeNaFaixa, localizarIntervalosPorLinhas, prepararCelula, prepararDataSegmentada, recortarLinha, type ImagemPreparada } from './preprocessamento.js'

export interface PalavraOcr {
  texto: string
  confianca: number
  bbox: { x0: number; y0: number; x1: number; y1: number }
}

export interface LinhaReconhecidaOcr {
  texto: string
  confianca: number
  bbox: { x0: number; y0: number; x1: number; y1: number }
  palavras: PalavraOcr[]
}

export interface ResultadoLeituraOcr {
  texto: string
  confianca: number
  linhas: LinhaReconhecidaOcr[]
}

export interface ReconhecedorOcr {
  reconhecer(
    imagem: Uint8Array,
    opcoes: { psm: 'auto' | 'coluna' | 'linha' | 'bloco'; whitelist?: string }
  ): Promise<ResultadoLeituraOcr>
}

export interface ProgressoOcr {
  pagina: number
  totalPaginas: number
  etapa: 'renderizando' | 'detectando' | 'segmentando' | 'reconhecendo' | 'pagina-vazia' | 'concluida'
  progresso: number
}

export class OcrCanceladoError extends Error {}
export class PaginaVaziaOcrError extends Error {}
export class FalhaRenderizacaoOcrError extends Error {}
export class FormatoRasterNaoReconhecidoError extends Error {}

interface PaginaRenderizada {
  numero: number
  largura: number
  altura: number
  png: Buffer
  canvas: Canvas
}

interface CandidatoLinha {
  bbox: BoundingBoxOcr
  secao: SecaoOcrItau
  coluna: 'esquerda' | 'direita'
  textoLinha?: string
  estruturaComprovada?: boolean
}

const RE_DATA = /^\d{2}\/\d{2}$/
const RE_VALOR = /^-?\d{1,3}(?:\.\d{3})*,\d{2}$/
/** Valor lido com o milhar sem ponto (o OCR leu o separador como espaço: "1 720,72"): aceito e reescrito no formato canônico. */
const RE_VALOR_MILHAR_SEM_PONTO = /^(-?)(\d{4,9}),(\d{2})$/

function normalizarTexto(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

function somenteLinha(texto: string): string {
  return texto.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Data dd/mm lida por OCR. Dois ruídos determinísticos, ambos comprovados no corpus real (Visa Azul, comparado linha a linha com a fatura
 * digital do mesmo vencimento): (1) resíduo da divisória de coluna após a data (`19/05 /`, `31/01/`); (2) o ícone fundido à data lido como
 * "1" à frente do dia (`126/01` = ícone + `26/01`). Só esses dois: um dia de 3 dígitos nunca é data válida, então remover o "1" inicial
 * não cria ambiguidade; dia de 1 dígito (`1/02`) NÃO é completado — poderia ser 01, 11 ou 21.
 */
function normalizarData(texto: string): string | null {
  const bruto = texto.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/[^0-9/]/g, '').replace(/^\/+|\/+$/g, '')
  const limpo = /^1\d{2}\/\d{2}$/.test(bruto) ? bruto.slice(1) : bruto
  if (!RE_DATA.test(limpo)) return null
  const [d, m] = limpo.split('/').map(Number)
  if (!d || !m || d > 31 || m > 12) return null
  return limpo
}

function normalizarValor(texto: string): { texto: string; valor: number; sinal: 'positivo' | 'negativo' } | null {
  const limpo = texto.replace(/\s+/g, '').replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/[^0-9,.-]/g, '')
  const semPonto = RE_VALOR_MILHAR_SEM_PONTO.exec(limpo)
  const canonico = semPonto ? `${semPonto[1]}${semPonto[2]!.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${semPonto[3]}` : limpo
  if (!RE_VALOR.test(canonico)) return null
  const valor = Number(canonico.replace(/\./g, '').replace(',', '.'))
  if (!Number.isFinite(valor)) return null
  return { texto: canonico, valor, sinal: valor < 0 ? 'negativo' : 'positivo' }
}

function parseParcela(texto: string): SugestaoLinhaOcrItau['parcela'] {
  const encontrados = [...texto.matchAll(/(?:^|\s)(\d{2})\/(\d{2})(?=\s|$)/g)]
  const ultimo = encontrados.at(-1)
  if (!ultimo) return null
  const atual = Number(ultimo[1])
  const total = Number(ultimo[2])
  if (atual < 1 || total < 2 || atual > total) return null
  return { parcelaAtual: atual, totalParcelas: total, textoOriginal: `${ultimo[1]}/${ultimo[2]}` }
}

function textoConcordante(leituras: readonly LeituraCelulaOcr[], normalizar: (t: string) => string | null): string | null {
  const validas = leituras.map((l) => normalizar(l.texto)).filter((v): v is string => v !== null)
  for (const valor of validas) if (validas.filter((v) => v === valor).length >= 2) return valor
  return null
}

export async function lerCelula(
  reconhecedor: ReconhecedorOcr,
  paginaPng: Uint8Array,
  bbox: BoundingBoxOcr,
  campo: 'data' | 'descricao' | 'valor',
  precisaRetry: (leituras: readonly LeituraCelulaOcr[]) => boolean,
  opcoes: {
    removerIcone?: boolean
    bboxFaixaIcone?: BoundingBoxOcr
    /** Recorte alternativo (p.ex. data pela posição real da célula). Devolvendo `null`, vale o recorte padrão. */
    preparador?: (variante: VariantePreProcessamento) => Promise<ImagemPreparada | null>
  } = {}
): Promise<LeituraCelulaOcr[]> {
  const leituras: LeituraCelulaOcr[] = []
  const variantes: VariantePreProcessamento[] = ['cinza-contraste', 'otsu', 'adaptativo']
  for (const variante of variantes) {
    const bboxLeitura = opcoes.removerIcone && opcoes.bboxFaixaIcone
      ? {
          x: opcoes.bboxFaixaIcone.x,
          y: bbox.y,
          largura: bbox.x + bbox.largura - opcoes.bboxFaixaIcone.x,
          altura: bbox.altura
        }
      : bbox
    const preparada = (await opcoes.preparador?.(variante)) ?? await prepararCelula(paginaPng, bboxLeitura, variante, {
      padding: 12,
      upscale: campo === 'valor' ? 2 : 1,
      // O recorte começa após a faixa reservada do ícone; quando uma célula
      // ampliada inclui essa faixa, prepararCelula também a remove fisicamente.
      removerIcone: Boolean(opcoes.removerIcone)
    })
    const leitura = await reconhecedor.reconhecer(preparada.png, {
      psm: campo === 'descricao' ? 'bloco' : 'linha',
      whitelist: campo === 'data' ? '0123456789/' : campo === 'valor' ? '0123456789,.-' : undefined
    })
    leituras.push({ texto: somenteLinha(leitura.texto), confianca: leitura.confianca, variante })
    if (leituras.length >= 2 && !precisaRetry(leituras)) break
  }
  return leituras.slice(0, 3)
}

function melhorLeitura(leituras: readonly LeituraCelulaOcr[]): LeituraCelulaOcr | null {
  return [...leituras].sort((a, b) => b.confianca - a.confianca)[0] ?? null
}

function menorConfiancaDaEscolha(
  evidencia: EvidenciaCampoOcr,
  normalizar: (texto: string) => string | null
): number | null {
  if (evidencia.textoEscolhido === null) return null
  const escolhido = normalizar(evidencia.textoEscolhido)
  if (escolhido === null) return null
  const correspondentes = evidencia.leituras.filter((leitura) => normalizar(leitura.texto) === escolhido)
  if (correspondentes.length === 0) return null
  return Math.min(...correspondentes.map((leitura) => leitura.confianca))
}

/** Escolha dos três campos a partir das leituras (pura): a leitura concordante vence; sem concordância, a de maior confiança. */
export function decidirCamposOcr(
  leiturasData: readonly LeituraCelulaOcr[],
  leiturasValor: readonly LeituraCelulaOcr[],
  leiturasDescricao: readonly LeituraCelulaOcr[]
): { dataEscolhida: string | null; valorMelhor: ReturnType<typeof normalizarValor>; descricaoMelhor: string | null } {
  const dataEscolhida = textoConcordante(leiturasData, normalizarData) ?? normalizarData(melhorLeitura(leiturasData)?.texto ?? '')
  const valorConcordante = textoConcordante(leiturasValor, (t) => normalizarValor(t)?.texto ?? null)
  const valorMelhor = normalizarValor(valorConcordante ?? melhorLeitura(leiturasValor)?.texto ?? '')
  const descricaoConcordante = textoConcordante(leiturasDescricao, (t) => normalizarTexto(t) || null)
  const descricaoMelhor = descricaoConcordante ?? (somenteLinha(melhorLeitura(leiturasDescricao)?.texto ?? '') || null)
  return { dataEscolhida, valorMelhor, descricaoMelhor }
}

/** Valor (módulo) lido numa leitura sem separadores, p.ex. "12241" → 122,41; `null` se não for só dígitos (3 a 9). */
function digitosSemVirgula(texto: string): string | null {
  const limpo = texto.replace(/\s+/g, '').replace(/[Oo]/g, '0').replace(/[Il|]/g, '1')
  return /^\d{3,9}$/.test(limpo) ? limpo : null
}

/**
 * Valor impresso sem vírgula na imagem (o OCR a perdeu): reconstrói com DUAS casas decimais — padrão invariável da fatura — mas só quando a
 * leitura cruzada (célula renderizada direto do PDF) e ao menos uma leitura da página coincidem nos MESMOS dígitos. Nunca reconstrói valor
 * negativo nem aceita dígitos que não coincidam entre as fontes. O resultado é uma reconstrução: a classificação nunca passa de B.
 */
export function reconstruirValorSemVirgula(
  leiturasPagina: readonly LeituraCelulaOcr[],
  cruzada: LeituraCelulaOcr | null
): { texto: string; valor: number; sinal: 'positivo' } | null {
  if (!cruzada) return null
  // A leitura cruzada pode ter a vírgula e o milhar bem formados ("3.763,10") enquanto a página os perdeu ("376310"): os dígitos precisam coincidir do mesmo jeito.
  const cruzadaFormatada = normalizarValor(cruzada.texto)
  const dc = digitosSemVirgula(cruzada.texto) ?? (cruzadaFormatada && cruzadaFormatada.sinal === 'positivo' ? cruzadaFormatada.texto.replace(/\D/g, '') : null)
  if (dc === null) return null
  if ([...leiturasPagina, cruzada].some((l) => l.texto.includes('-'))) return null
  if (!leiturasPagina.some((l) => digitosSemVirgula(l.texto) === dc)) return null
  const inteiro = dc.slice(0, -2).replace(/^0+(?=\d)/, '')
  const texto = inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + dc.slice(-2)
  const valor = Number(`${inteiro}.${dc.slice(-2)}`)
  return Number.isFinite(valor) ? { texto, valor, sinal: 'positivo' } : null
}

export function classificarEvidenciasOcr(
  data: EvidenciaCampoOcr,
  descricao: EvidenciaCampoOcr,
  valor: EvidenciaCampoOcr
): { classificacao: ClassificacaoOcr; motivo: string | null } {
  if (data.textoEscolhido === null || descricao.textoEscolhido === null || valor.textoEscolhido === null) {
    return { classificacao: 'C', motivo: 'campo-critico-invalido' }
  }
  const dataConcorda = textoConcordante(data.leituras, normalizarData) !== null
  // Vírgula reconstruída: a concordância é a dos dígitos entre a página e a leitura cruzada (garantida na reconstrução).
  const valorConcorda = valor.reconstruido === 'virgula' || textoConcordante(valor.leituras, (t) => normalizarValor(t)?.texto ?? null) !== null
  const descricaoConcorda = textoConcordante(descricao.leituras, (t) => normalizarTexto(t) || null) !== null
  const confiancaData = menorConfiancaDaEscolha(data, normalizarData)
  const confiancaValor = valor.reconstruido === 'virgula'
    ? Math.min(...valor.leituras.map((l) => l.confianca), valor.leituraCruzada?.confianca ?? 0)
    : menorConfiancaDaEscolha(valor, (t) => normalizarValor(t)?.texto ?? null)
  const confiancaDescricao = menorConfiancaDaEscolha(descricao, (t) => normalizarTexto(t) || null)

  // Data sem duas leituras concordantes, ou concordância obtida apenas com
  // confiança residual, não sustenta sequer uma reconstrução assistida segura.
  // O valor segue a mesma regra da data: concordância com confiança residual (< 25, p.ex. "-0,04" lido com confiança 0 em linhas
  // diferentes — ruído de glifo, não valor) não sustenta reconstrução assistida; vai a C, nunca a B.
  if (!dataConcorda || confiancaData === null || confiancaData < 25 || !valorConcorda || confiancaValor === null || confiancaValor < 25) {
    return { classificacao: 'C', motivo: 'evidencia-insuficiente' }
  }
  // A leitura cruzada só REBAIXA: duas leituras válidas e diferentes da mesma célula são ambiguidade em campo crítico (nunca "A"), e a
  // escolha NÃO é trocada pela cruzada — a decisão do valor é humana, com as duas leituras visíveis na evidência.
  if (valor.reconstruido === 'virgula') return { classificacao: 'B', motivo: 'virgula-reconstruida' }
  const cruzada = valor.leituraCruzada ? normalizarValor(valor.leituraCruzada.texto) : null
  if (cruzada && cruzada.texto !== normalizarValor(valor.textoEscolhido ?? '')?.texto) {
    return { classificacao: 'B', motivo: 'valor-divergente-entre-leitores' }
  }
  if (
    descricaoConcorda
    && confiancaData >= 65
    && (confiancaValor ?? 0) >= 80
    && (confiancaDescricao ?? 0) >= 50
  ) {
    return { classificacao: 'A', motivo: null }
  }
  return { classificacao: 'B', motivo: 'ambiguidade-critica' }
}

function bboxCampo(linha: BoundingBoxOcr, campo: 'data' | 'descricao' | 'valor'): BoundingBoxOcr {
  const alturaPrincipal = Math.max(26, Math.min(40, Math.round(linha.altura * 0.56)))
  // Exclui fisicamente a faixa reservada ao ícone do bitmap da data.
  if (campo === 'data') return { x: linha.x + 76, y: linha.y + 4, largura: Math.min(95, linha.largura - 76), altura: alturaPrincipal }
  if (campo === 'valor') return { x: linha.x + linha.largura - 205, y: linha.y + 4, largura: 205, altura: alturaPrincipal }
  return { x: linha.x + 145, y: linha.y, largura: Math.max(80, linha.largura - 350), altura: linha.altura }
}

function ancoraY(linhas: readonly LinhaReconhecidaOcr[], termos: readonly string[]): number | null {
  const candidata = linhas.find((linha) => {
    const n = normalizarTexto(linha.texto)
    return termos.every((termo) => n.includes(termo))
  })
  return candidata?.bbox.y0 ?? null
}

function ancoraAtualY(linhas: readonly LinhaReconhecidaOcr[]): number | null {
  const exata = ancoraY(linhas, ['lancamentos', 'compras', 'saques'])
  if (exata !== null) return exata
  const titulo = linhas.find((linha) => {
    const n = normalizarTexto(linha.texto)
    return n.includes('lancamentos') && !n.includes('no cartao') && !n.includes('produtos') && !n.includes('total')
  })
  return titulo?.bbox.y0 ?? null
}

function secaoParaY(
  y: number,
  ancoras: { atuais: number | null; produtos: number | null; futuras: number | null },
  altura: number
): SecaoOcrItau | null {
  const limite = altura * 0.95
  if (y > limite) return null
  if (ancoras.futuras !== null && y > ancoras.futuras) return 'parcelas-futuras'
  if (ancoras.produtos !== null && y > ancoras.produtos) return 'produtos-servicos'
  if (ancoras.atuais !== null && y > ancoras.atuais) return 'lancamentos-atuais'
  return null
}

function deduplicar(candidatos: readonly CandidatoLinha[]): CandidatoLinha[] {
  const ordenados = [...candidatos].sort((a, b) => a.bbox.y - b.bbox.y)
  const saida: CandidatoLinha[] = []
  for (const c of ordenados) {
    const existente = saida.find((x) => x.coluna === c.coluna && Math.abs(x.bbox.y - c.bbox.y) < 28)
    if (!existente) saida.push(c)
    else {
      const estruturaComprovada = Boolean(existente.estruturaComprovada || c.estruturaComprovada)
      if (c.bbox.altura > existente.bbox.altura) Object.assign(existente, c)
      existente.estruturaComprovada = estruturaComprovada
    }
  }
  return saida
}

/** Ocupação das três células na mesma linha, não validação de data/valor.
 * A grade isolada também existe em regras e rodapés: não basta para reter.
 * Tokens contaminados continuam apenas evidência OCR, nunca campos reconstruídos.
 */
function linhaDocumentalPorLayout(bbox: BoundingBoxOcr, linhas: readonly LinhaReconhecidaOcr[]): boolean {
  return linhas.some((linha) => {
    const centroY = (linha.bbox.y0 + linha.bbox.y1) / 2
    if (centroY < bbox.y || centroY > bbox.y + bbox.altura) return false
    if (ehLinhaSubtotal(linha.texto) || ehSubtotalOcr(linha.texto)) return false
    const naFaixa = (palavra: PalavraOcr, inicio: number, fim: number) =>
      palavra.bbox.x0 >= bbox.x + inicio && palavra.bbox.x0 < bbox.x + fim
    return linha.palavras.some((p) => naFaixa(p, 0, 145) && /\d+\/\d+/.test(p.texto))
      && linha.palavras.some((p) => naFaixa(p, 145, bbox.largura - 205) && /[A-Za-zÀ-ÿ]/.test(p.texto))
      && linha.palavras.some((p) => naFaixa(p, bbox.largura - 205, bbox.largura) && /\d/.test(p.texto))
  })
}

async function renderizarPagina(
  documento: Awaited<ReturnType<typeof PdfjsTipos.getDocument>['promise']>,
  numero: number
): Promise<PaginaRenderizada> {
  try {
    const pagina = await documento.getPage(numero)
    const viewport = pagina.getViewport({ scale: 300 / 72 })
    const canvas: Canvas = carregarCanvas().createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    const contexto = canvas.getContext('2d')
    await pagina.render({ canvas, canvasContext: contexto, viewport }).promise
    return { numero, largura: canvas.width, altura: canvas.height, png: canvas.toBuffer('image/png'), canvas }
  } catch {
    throw new FalhaRenderizacaoOcrError('falha-renderizacao')
  }
}

/**
 * Segunda leitura do VALOR: a célula é renderizada direto do PDF a 200 dpi (outra amostragem de pixels que o recorte da página a 300 dpi) e lida
 * com a lista de dígitos. Serve só para conferir a leitura principal (ver `EvidenciaCampoOcr.leituraCruzada`).
 */
async function lerValorCruzado(
  documento: Awaited<ReturnType<typeof PdfjsTipos.getDocument>['promise']>,
  numero: number,
  linha: BoundingBoxOcr,
  reconhecedor: ReconhecedorOcr
): Promise<LeituraCelulaOcr | null> {
  try {
    const pagina = await documento.getPage(numero)
    const alturaPrincipal = Math.max(26, Math.min(40, Math.round(linha.altura * 0.56)))
    const PT_POR_PX = 72 / 300
    const x0 = (linha.x + linha.largura - 215) * PT_POR_PX
    const x1 = (linha.x + linha.largura + 10) * PT_POR_PX
    const y0 = (linha.y + 2) * PT_POR_PX
    const y1 = (linha.y + 8 + alturaPrincipal) * PT_POR_PX
    const escala = 200 / 72
    const canvas = carregarCanvas().createCanvas(Math.max(1, Math.ceil((x1 - x0) * escala)), Math.max(1, Math.ceil((y1 - y0) * escala)))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await pagina.render({ canvas, canvasContext: ctx, viewport: pagina.getViewport({ scale: escala }), transform: [1, 0, 0, 1, -x0 * escala, -y0 * escala] }).promise
    const leitura = await reconhecedor.reconhecer(canvas.toBuffer('image/png'), { psm: 'linha', whitelist: '0123456789,.-' })
    return { texto: somenteLinha(leitura.texto), confianca: leitura.confianca, variante: 'pdf-direto-200dpi' }
  } catch {
    return null
  }
}

function paginaVazia(canvas: Canvas): boolean {
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
  let escuros = 0
  const passo = Math.max(4, Math.floor(data.length / 400_000 / 4) * 4)
  let amostras = 0
  for (let i = 0; i < data.length; i += passo * 4) {
    amostras++
    if ((data[i]! + data[i + 1]! + data[i + 2]!) / 3 < 235) escuros++
  }
  return amostras === 0 || escuros / amostras < 0.001
}

export function extrairVencimento(texto: string): string | null {
  const n = texto.replace(/\s+/g, ' ')
  const m = /vencimento\s*(?:em|:)?\s*(\d{2})\s*\/\s*(\d{2})\s*\/\s*(\d{4})/i.exec(n)
  if (!m) return null
  const d = Number(m[1]); const mes = Number(m[2]); const ano = Number(m[3])
  const data = new Date(Date.UTC(ano, mes - 1, d))
  return data.getUTCFullYear() === ano && data.getUTCMonth() === mes - 1 && data.getUTCDate() === d
    ? `${m[3]}-${m[2]}-${m[1]}`
    : null
}

function extrairTotalImpresso(linhas: readonly LinhaReconhecidaOcr[]): number | null {
  for (const linha of linhas) {
    if (!normalizarTexto(linha.texto).includes('total dos lancamentos atuais')) continue
    const valores = linha.palavras.map((p) => normalizarValor(p.texto)).filter((v): v is NonNullable<ReturnType<typeof normalizarValor>> => v !== null)
    const ultimo = valores.at(-1)
    if (ultimo) return Math.round(ultimo.valor * 100)
  }
  return null
}

function ehSubtotalOcr(texto: string): boolean {
  const chave = normalizarTexto(texto).replace(/\s+/g, '')
  return [
    'lancamentosnocartao',
    'totaldoslancamentosatuais',
    'totaltransacoesinter',
    'repasse de iof'.replace(/\s+/g, ''),
    'totallancamentosinter',
    'lancamentosprodutoseservicos',
    'proximafatura',
    'demaisfaturas',
    'totalparaproximasfaturas'
  ].some((prefixo) => chave.startsWith(prefixo))
}

export async function executarOcrItau(
  bytes: Uint8Array,
  reconhecedor: ReconhecedorOcr,
  opcoes: {
    cancelado?: () => boolean
    progresso?: (evento: ProgressoOcr) => void
  } = {}
): Promise<ResultadoOcrItau> {
  const cancelarSeNecessario = () => {
    if (opcoes.cancelado?.()) throw new OcrCanceladoError('cancelado')
  }
  const loadingTask = carregarPdfjs().getDocument({ data: new Uint8Array(bytes) })
  try {
    const documento = await loadingTask.promise.catch(() => {
      throw new FalhaRenderizacaoOcrError('falha-abertura-pdf')
    })
    const documentoFisicoId = identificarDocumentoFisico(bytes).id
    const linhasExtraidas: LinhaOcrItau[] = []
    const paginasVazias: number[] = []
    let encontrouItau = false
    let encontrouTabela = false
    let vencimento: string | null = null
    let totalImpressoCentavos: number | null = null

    for (let numero = 1; numero <= documento.numPages; numero++) {
      cancelarSeNecessario()
      opcoes.progresso?.({ pagina: numero, totalPaginas: documento.numPages, etapa: 'renderizando', progresso: (numero - 1) / documento.numPages })
      const pagina = await renderizarPagina(documento, numero)
      if (paginaVazia(pagina.canvas)) {
        paginasVazias.push(numero)
        opcoes.progresso?.({ pagina: numero, totalPaginas: documento.numPages, etapa: 'pagina-vazia', progresso: numero / documento.numPages })
        continue
      }

      opcoes.progresso?.({ pagina: numero, totalPaginas: documento.numPages, etapa: 'detectando', progresso: (numero - 0.82) / documento.numPages })
      const inteira = await prepararCelula(pagina.png, { x: 0, y: 0, largura: pagina.largura, altura: pagina.altura }, 'cinza-contraste', { padding: 0 })
      const leituraPagina = await reconhecedor.reconhecer(inteira.png, { psm: 'auto' })
      const textoNormalizado = normalizarTexto(leituraPagina.texto)
      const paginaTemTabelaAtual = textoNormalizado.includes('lancamentos: compras e saques') || textoNormalizado.includes('lancamentos compras e saques')
      encontrouItau ||= /(?:^|\s)itau(?:\s|$)/.test(textoNormalizado) || textoNormalizado.includes('banco itau')
      encontrouTabela ||= paginaTemTabelaAtual
      vencimento ??= extrairVencimento(leituraPagina.texto)
      totalImpressoCentavos ??= extrairTotalImpresso(leituraPagina.linhas)

      opcoes.progresso?.({ pagina: numero, totalPaginas: documento.numPages, etapa: 'segmentando', progresso: (numero - 0.65) / documento.numPages })
      const colunas = [
        { nome: 'esquerda' as const, inicio: Math.round(pagina.largura * 0.23), fim: Math.round(pagina.largura * 0.58) },
        { nome: 'direita' as const, inicio: Math.round(pagina.largura * 0.59), fim: Math.round(pagina.largura * 0.94) }
      ]

      const candidatosPagina: CandidatoLinha[] = []
      for (const coluna of colunas) {
        const imagemColuna = await prepararCelula(
          pagina.png,
          { x: coluna.inicio, y: 0, largura: coluna.fim - coluna.inicio, altura: pagina.altura },
          'cinza-contraste',
          { padding: 0 }
        )
        const leituraColuna = await reconhecedor.reconhecer(imagemColuna.png, { psm: 'coluna' })
        const linhasColuna = leituraColuna.linhas.map((linha) => ({
          ...linha,
          bbox: { x0: linha.bbox.x0 + coluna.inicio, x1: linha.bbox.x1 + coluna.inicio, y0: linha.bbox.y0, y1: linha.bbox.y1 },
          palavras: linha.palavras.map((palavra) => ({
            ...palavra,
            bbox: { x0: palavra.bbox.x0 + coluna.inicio, x1: palavra.bbox.x1 + coluna.inicio, y0: palavra.bbox.y0, y1: palavra.bbox.y1 }
          }))
        }))
        const ancoras = {
          atuais: ancoraAtualY(linhasColuna) ?? (paginaTemTabelaAtual ? 0 : null),
          produtos: ancoraY(linhasColuna, ['produtos', 'servicos']),
          futuras: ancoraY(linhasColuna, ['compras', 'parceladas', 'proximas'])
        }
        // O cabeçalho de próximas faturas pode aparecer na mesma página que
        // simulações e limites. O total impresso da seção é um limite
        // estrutural comprovável; nada abaixo dele pertence ao inventário.
        const fimFuturas = linhasColuna.find((linha) => {
          const n = normalizarTexto(linha.texto).replace(/\s+/g, '')
          return n.includes('totalparaproximasfaturas')
        })?.bbox.y1 ?? null
        vencimento ??= extrairVencimento(leituraColuna.texto)
        totalImpressoCentavos ??= extrairTotalImpresso(linhasColuna)
        if (ancoras.atuais === null && ancoras.produtos === null && ancoras.futuras === null) continue

        for (const intervalo of localizarIntervalosPorLinhas(pagina.canvas, coluna.inicio, coluna.fim)) {
          const secao = secaoParaY(intervalo.y, ancoras, pagina.altura)
          if (secao && !(secao === 'parcelas-futuras' && fimFuturas !== null && intervalo.y > fimFuturas + 50)) {
            const linhaEstrutural = linhasColuna.find((linha) => {
              const centro = (linha.bbox.y0 + linha.bbox.y1) / 2
              // A linha estrutural e a faixa de pixels nem sempre compartilham
              // exatamente o mesmo baseline (especialmente no rodapé da página).
              // Mantemos a associação por layout, mas toleramos a altura de uma
              // linha para não perder subtotais impressos na mesma grade.
              return centro >= intervalo.y - 60 && centro <= intervalo.y + intervalo.altura + 60
            })
            candidatosPagina.push({ bbox: intervalo, secao, coluna: coluna.nome, textoLinha: linhaEstrutural?.texto, estruturaComprovada: linhaDocumentalPorLayout(intervalo, linhasColuna) })
          }
        }

        const palavras = linhasColuna.flatMap((l) => l.palavras)
        for (const palavra of palavras) {
          const data = normalizarData(palavra.texto)
          if (!data || palavra.bbox.x0 > coluna.inicio + 220) continue
          const centroY = (palavra.bbox.y0 + palavra.bbox.y1) / 2
          const secao = secaoParaY(centroY, ancoras, pagina.altura)
          if (!secao || (secao === 'parcelas-futuras' && fimFuturas !== null && centroY > fimFuturas + 50)) continue
          const bbox = { x: coluna.inicio, y: Math.max(0, palavra.bbox.y0 - 12), largura: coluna.fim - coluna.inicio, altura: Math.max(54, palavra.bbox.y1 - palavra.bbox.y0 + 28) }
          candidatosPagina.push({
            coluna: coluna.nome,
            secao,
            estruturaComprovada: linhaDocumentalPorLayout(bbox, linhasColuna),
            bbox
          })
        }
      }

      const candidatos = deduplicar(candidatosPagina)
      let indicePagina = 0
      for (const candidato of candidatos) {
        cancelarSeNecessario()
        const dataBox = bboxCampo(candidato.bbox, 'data')
        const valorBox = bboxCampo(candidato.bbox, 'valor')
        const descricaoBox = bboxCampo(candidato.bbox, 'descricao')
        const iconeDetectado = await detectarIconeNaFaixa(pagina.png, candidato.bbox)
        const leiturasData = await lerCelula(
          reconhecedor,
          pagina.png,
          dataBox,
          'data',
          (ls) => textoConcordante(ls, normalizarData) === null,
          { removerIcone: iconeDetectado, bboxFaixaIcone: candidato.bbox, preparador: (variante) => prepararDataSegmentada(pagina.png, candidato.bbox, variante) }
        )
        const leiturasValor = await lerCelula(reconhecedor, pagina.png, valorBox, 'valor', (ls) => textoConcordante(ls, (t) => normalizarValor(t)?.texto ?? null) === null)
        const leiturasDescricao = await lerCelula(reconhecedor, pagina.png, descricaoBox, 'descricao', (ls) => textoConcordante(ls, (t) => normalizarTexto(t) || null) === null)
        const leituraCruzada = await lerValorCruzado(documento, numero, candidato.bbox, reconhecedor)
        const decididos = decidirCamposOcr(leiturasData, leiturasValor, leiturasDescricao)
        const { dataEscolhida, descricaoMelhor } = decididos
        const reconstruido = decididos.valorMelhor === null ? reconstruirValorSemVirgula(leiturasValor, leituraCruzada) : null
        const valorMelhor = decididos.valorMelhor ?? reconstruido
        // Campos inconclusivos não apagam uma região documental comprovada.
        // Sem esse suporte de layout, a grade pode ser regra/cabeçalho/ruído.
        if (dataEscolhida === null && valorMelhor === null && !candidato.estruturaComprovada) continue
        // Totais e subtotais ficam dentro da mesma grade visual das compras
        // futuras. A exclusão é estrutural e explícita, nunca por valor total.
        if (candidato.secao === 'parcelas-futuras' && (ehLinhaSubtotal(candidato.textoLinha ?? '') || ehSubtotalOcr(candidato.textoLinha ?? '') || ehLinhaSubtotal(descricaoMelhor ?? '') || ehSubtotalOcr(descricaoMelhor ?? ''))) continue
        if (candidato.secao === 'parcelas-futuras' && dataEscolhida === null && descricaoMelhor === null && !candidato.estruturaComprovada) continue

        const evidenciaData: EvidenciaCampoOcr = { campo: 'data', bbox: dataBox, leituras: leiturasData, textoEscolhido: dataEscolhida, origem: 'ocr', motivoRetencao: dataEscolhida ? null : 'data-invalida' }
        const evidenciaDescricao: EvidenciaCampoOcr = { campo: 'descricao', bbox: descricaoBox, leituras: leiturasDescricao, textoEscolhido: descricaoMelhor, origem: 'ocr', motivoRetencao: descricaoMelhor ? null : 'descricao-ausente' }
        const evidenciaValor: EvidenciaCampoOcr = {
          campo: 'valor', bbox: valorBox, leituras: leiturasValor, textoEscolhido: valorMelhor?.texto ?? null, origem: 'ocr', motivoRetencao: valorMelhor ? null : 'valor-invalido',
          ...(leituraCruzada ? { leituraCruzada } : {}),
          ...(reconstruido ? { reconstruido: 'virgula' as const } : {})
        }
        const classificacao = classificarEvidenciasOcr(evidenciaData, evidenciaDescricao, evidenciaValor)
        const parcela = parseParcela(descricaoMelhor ?? '')
        const sugestao: SugestaoLinhaOcrItau = {
          data: dataEscolhida,
          descricao: descricaoMelhor,
          parcela,
          valorReais: valorMelhor?.valor ?? null,
          sinal: valorMelhor?.sinal ?? null
        }
        const evidenciaParcela: EvidenciaCampoOcr = { campo: 'parcela', bbox: descricaoBox, leituras: leiturasDescricao, textoEscolhido: parcela?.textoOriginal ?? null, origem: 'ocr', motivoRetencao: null }
        const evidenciaSinal: EvidenciaCampoOcr = { campo: 'sinal', bbox: valorBox, leituras: leiturasValor, textoEscolhido: valorMelhor?.sinal ?? null, origem: 'ocr', motivoRetencao: valorMelhor ? null : 'sinal-invalido' }
        const recorte = await recortarLinha(pagina.png, candidato.bbox)
        linhasExtraidas.push({
          chave: `${numero}:${candidato.coluna}:${indicePagina++}`,
          documentoFisicoId,
          pagina: numero,
          bbox: candidato.bbox,
          secao: candidato.secao,
          classificacao: classificacao.classificacao,
          motivoRetencao: classificacao.motivo,
          sugestao,
          evidencias: [evidenciaData, evidenciaDescricao, evidenciaParcela, evidenciaValor, evidenciaSinal],
          recortePng: recorte
        })
        opcoes.progresso?.({ pagina: numero, totalPaginas: documento.numPages, etapa: 'reconhecendo', progresso: (numero - 0.45 + 0.4 * (indicePagina / Math.max(1, candidatos.length))) / documento.numPages })
      }
      opcoes.progresso?.({ pagina: numero, totalPaginas: documento.numPages, etapa: 'concluida', progresso: numero / documento.numPages })
    }

    if (paginasVazias.length === documento.numPages) throw new PaginaVaziaOcrError('documento-vazio')
    if (!encontrouItau || !encontrouTabela) throw new FormatoRasterNaoReconhecidoError('assinatura-estrutural-ausente')
    const atuais = linhasExtraidas.filter((l) => l.secao === 'lancamentos-atuais')
    const classificacoes: Record<ClassificacaoOcr, number> = { A: 0, B: 0, C: 0 }
    for (const linha of atuais) classificacoes[linha.classificacao]++
    return {
      documentoFisicoId,
      paginas: documento.numPages,
      paginasVazias,
      linhasDocumentais: linhasExtraidas.length,
      lancamentosAtuais: atuais.length,
      classificacoes,
      vencimento,
      totalImpressoCentavos,
      linhas: linhasExtraidas
    }
  } catch (erro) {
    if (erro instanceof OcrCanceladoError || erro instanceof PaginaVaziaOcrError || erro instanceof FalhaRenderizacaoOcrError || erro instanceof FormatoRasterNaoReconhecidoError) throw erro
    throw new Error('falha-ocr', { cause: erro })
  } finally {
    await loadingTask.destroy().catch(() => undefined)
  }
}
