// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- build Node/legacy do pdfjs-dist, sem globais de DOM.
import type * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjs as carregarPdfjs } from '../shared/bibliotecas.js'

/**
 * Extração posicional de texto do PDF via pdfjs-dist — validado
 * empiricamente contra o exemplar real: decripta com senha
 * preserva posição (x/y) e conteúdo de cada item de texto com
 * granularidade igual ou melhor que uma extração baseada em coordenadas
 * feita para caracterização. TypeScript/Node comprovou-se robusto o
 * suficiente — nenhum worker externo foi necessário.
 */

interface ItemPdf {
  x: number
  y: number
  texto: string
}

export interface LinhaTexto {
  y: number
  itens: readonly string[]
  texto: string
}

export interface ColunaPagina {
  coluna: 'esquerda' | 'direita'
  linhas: LinhaTexto[]
}

export interface PaginaTexto {
  numero: number
  colunas: ColunaPagina[]
}

export type ResultadoAberturaPdf =
  | { aberto: true; paginas: PaginaTexto[] }
  | { aberto: false; motivo: 'senha_incorreta_ou_falha' }

const MAGIC_PDF = [0x25, 0x50, 0x44, 0x46] // "%PDF"

/** Sinal leve para a aplicação decidir se vale tentar o fluxo PDF — nunca lança. */
export function pareceArquivoPdf(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false
  return MAGIC_PDF.every((byte, indice) => bytes[indice] === byte)
}

/**
 * O vão real entre as duas colunas NÃO fica no meio geométrico da página:
 * neste layout a coluna esquerda ocupa até ~x=340 (a própria célula de
 * valor) e a direita começa em ~x=367 — o meio geométrico (largura/2)
 * cai DENTRO da coluna de valores da esquerda, misturando os dois fluxos.
 *
 * Uma primeira tentativa de localizar o vão dinamicamente (maior gap
 * horizontal entre posições de item na faixa central da página) se
 * mostrou frágil contra o exemplar real: nomes de estabelecimento curtos
 * deixam um vão local até maior do que o vão real entre colunas, fazendo
 * o algoritmo escolher o ponto errado em algumas linhas. Como as duas
 * colunas desta fatura têm posição x estável em toda a extensão do
 * documento (esquerda ≤340, direita ≥367 — confirmado nas seis páginas
 * do exemplar real), o limite fixo abaixo é mais robusto que a heurística
 * dinâmica testada. Recalibrar se um exemplar futuro divergir.
 */
const LIMITE_COLUNA_X = 353

function calcularLimiteColunas(_itens: readonly ItemPdf[], larguraPagina: number): number {
  return larguraPagina > 0 ? LIMITE_COLUNA_X : larguraPagina / 2
}

function agruparEmLinhas(itens: ItemPdf[]): LinhaTexto[] {
  const porY = new Map<number, ItemPdf[]>()
  for (const item of itens) {
    const chaveY = Math.round(item.y)
    const grupo = porY.get(chaveY)
    if (grupo) grupo.push(item)
    else porY.set(chaveY, [item])
  }

  return [...porY.entries()]
    .sort((a, b) => b[0] - a[0]) // y maior = mais acima da página (eixo pdfjs é de baixo para cima) -> ordem de leitura topo->base
    .map(([y, itensGrupo]) => {
      const ordenados = [...itensGrupo].sort((a, b) => a.x - b.x)
      const textos = ordenados.map((it) => it.texto)
      const texto = textos.join(' ').replace(/\s+/g, ' ').trim()
      return { y, itens: textos, texto }
    })
    .filter((linha) => linha.texto !== '')
}

export async function abrirPdfComSenha(bytes: Uint8Array, senha: string): Promise<ResultadoAberturaPdf> {
  let doc: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>
  try {
    // pdfjs-dist toma posse do TypedArray passado em `data` e desanexa (`detach`) seu buffer
    // subjacente — o array do chamador fica inutilizável depois desta chamada. Uma cópia
    // defensiva evita que os `bytes` originais (usados por quem chamou, ex.: para identidade de
    // DocumentoFisico em reaproveitamentos futuros — F2-A) sejam corrompidos como efeito colateral.
    doc = await carregarPdfjs().getDocument({ data: bytes.slice(), password: senha }).promise
  } catch {
    // Senha incorreta e PDF corrompido produzem erros indistinguíveis com segurança — mesmo princípio do C6.
    return { aberto: false, motivo: 'senha_incorreta_ou_falha' }
  }

  const paginas: PaginaTexto[] = []
  for (let numero = 1; numero <= doc.numPages; numero++) {
    const page = await doc.getPage(numero)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()

    // `content.items` é `Array<TextItem | TextMarkedContent>`; só os primeiros têm `str`/`transform`.
    // `TextItem` não é reexportado pelo entry point Node/legacy — checagem estrutural em vez de importar o tipo.
    const itensValidos: ItemPdf[] = []
    for (const item of content.items) {
      if (!('str' in item) || !('transform' in item)) continue
      const texto = item.str
      if (typeof texto !== 'string' || texto.trim() === '') continue
      const transform = item.transform as number[]
      itensValidos.push({ x: transform[4] ?? 0, y: transform[5] ?? 0, texto })
    }

    const meio = calcularLimiteColunas(itensValidos, viewport.width)
    const itensEsquerda = itensValidos.filter((item) => item.x < meio)
    const itensDireita = itensValidos.filter((item) => item.x >= meio)

    paginas.push({
      numero,
      colunas: [
        { coluna: 'esquerda', linhas: agruparEmLinhas(itensEsquerda) },
        { coluna: 'direita', linhas: agruparEmLinhas(itensDireita) }
      ]
    })
  }

  await doc.cleanup()
  return { aberto: true, paginas }
}
