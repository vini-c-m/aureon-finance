/**
 * Geometria da cena das barras 3D. O `BarChart3D` do ddd-charts não tem eixos, grade nem rótulos; por isso o gráfico é HÍBRIDO:
 * as barras 3D ficam no canvas e os eixos, a grade, os rótulos, as faixas clicáveis e os tooltips continuam sendo o SVG/HTML já existente.
 * Para que as duas camadas coincidam ao pixel, a câmera é ORTOGRÁFICA (sem perspectiva: nada distorce a leitura) e esta função converte o
 * layout em pixels do SVG (base, altura, centro e passo de cada grupo) nos parâmetros do `BarChart3D` e da câmera.
 *
 * Perspectiva isométrica da referência (isometric.buildlab.in): a câmera dela gira o chão em 45° e o comprime por k = sen(elevação) = 0,5, e a
 * vertical vale cos(elevação) — ou seja, elevação = asin(0,5) = 30° (NÃO atan(0,5)). Aqui a câmera olha de cima por 30° sem giro lateral e cada
 * barra é girada 45° em torno do próprio eixo vertical: a imagem de cada bloco é a mesma da referência (topo + duas faces laterais), mas os centros
 * continuam na MESMA linha horizontal do SVG — eixos, grade, faixas e tooltips seguem alinhados. Pegada quadrada de lado `largura/√2`: a silhueta
 * mantém exatamente a largura original da barra.
 *
 * Mundo: 1 unidade = `PX_POR_UNIDADE` pixels. A aresta vertical da barra mais próxima da câmera, de altura `h` px, ocupa exatamente `h` px na tela
 * (vertical projetada = altura de mundo × cos(elevação)); a base dessa aresta fica na linha de base do gráfico.
 */
export const PX_POR_UNIDADE = 50
export const ELEVACAO = Math.asin(0.5) // 30° — a vista 2:1 da referência
export const SENO_ELEVACAO = Math.sin(ELEVACAO)
export const GIRO_BARRA = Math.PI / 4 // 45°

export interface FaixaGeom {
  /** Centro (px) da primeira barra da faixa. */
  cx0: number
  /** Distância (px) entre os centros de barras consecutivas. */
  passo: number
  /** Largura (px) da silhueta de cada barra. */
  largura: number
  /** Quantidade de barras. */
  n: number
}

export interface EntradaCena {
  /** Tamanho do canvas em px. */
  largura: number
  altura: number
  /** y (px, do topo) da base da aresta frontal das barras (a linha de base do gráfico). */
  base: number
  /** Altura (px) da aresta frontal da maior barra possível (a escala do eixo Y). */
  alturaMax: number
  faixas: FaixaGeom[]
}

export interface CenaBarras {
  zoom: number
  posicaoCamera: [number, number, number]
  alvoCamera: [number, number, number]
  /** Lado (mundo) da pegada quadrada das barras: largura/(√2·k). */
  barDepth: number
  /** Altura de mundo da barra de valor `alturaMax` (as barras recebem o valor em px, com `maxValue = alturaMax`). */
  maxBarHeight: number
  faixas: Array<{ barWidth: number; gap: number; position: [number, number, number] }>
}

/** Deslocamento de mundo (eixo y) que move uma barra `px` pixels para cima NA TELA — translação rígida, não altera a altura da barra. */
export const elevacaoMundo = (px: number, elevacao = ELEVACAO) => px / (PX_POR_UNIDADE * Math.cos(elevacao))

/** Quanto o canvas precisa avançar acima do topo do gráfico: a face superior da barra mais alta (largura × sen) mais a elevação máxima. */
export const margemSuperior = (larguraBarra: number, elevacaoPx: number) => Math.ceil(larguraBarra * SENO_ELEVACAO + elevacaoPx) + 2

export function montarCena(e: EntradaCena, elevacao = ELEVACAO): CenaBarras {
  const k = PX_POR_UNIDADE
  const cos = Math.cos(elevacao)
  const sin = Math.sin(elevacao)
  const maiorLargura = Math.max(...e.faixas.map((f) => f.largura), 0)
  const lado = maiorLargura / (k * Math.SQRT2)
  // O canto mais próximo da câmera está em z = +metade da diagonal (= largura/(2k)); sua base precisa cair em `e.base`.
  const zFrente = maiorLargura / (2 * k)
  const alvoY = -((e.altura / 2 - e.base) / k + zFrente * sin) / cos
  const dist = 40
  return {
    zoom: k,
    posicaoCamera: [0, alvoY + dist * sin, dist * cos],
    alvoCamera: [0, alvoY, 0],
    barDepth: lado,
    maxBarHeight: e.alturaMax / (k * cos),
    faixas: e.faixas.map((f) => {
      const bw = f.largura / (k * Math.SQRT2)
      const gap = f.passo / k - bw
      // O BarChart3D centra o grupo em `position` e põe a barra i em x = -total/2 + bw/2 + i*(bw+gap).
      const total = f.n * bw + Math.max(f.n - 1, 0) * gap
      const x0 = -total / 2 + bw / 2
      return { barWidth: bw, gap, position: [(f.cx0 - e.largura / 2) / k - x0, 0, 0] as [number, number, number] }
    })
  }
}

/* ---------- identificação individual da barra (hit-test na geometria de REPOUSO) ---------- */

export type Ponto = [number, number]

/**
 * Silhueta (hexágono, px) da barra em repouso: o canto mais próximo da câmera na base em (cx, base), os cantos laterais a `largura/2` e a face
 * superior `altura` acima. É a MESMA projeção da cena (testada contra a câmera real) e não depende da elevação atual, então o alvo do cursor é
 * estável: a barra subir não tira o cursor de cima dela (sem tremor) e espaços vazios entre barras não acionam nada.
 */
export function silhuetaBarra(cx: number, base: number, largura: number, altura: number): Ponto[] {
  const w = largura / 2
  const v = w * SENO_ELEVACAO
  return [[cx, base], [cx + w, base - v], [cx + w, base - altura - v], [cx, base - altura - 2 * v], [cx - w, base - altura - v], [cx - w, base - v]]
}

function dentro(p: Ponto, poly: Ponto[]): boolean {
  let sinal = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!
    const c = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    if (c === 0) continue
    if (sinal === 0) sinal = Math.sign(c)
    else if (Math.sign(c) !== sinal) return false
  }
  return true
}

export interface FaixaHit { cx0: number; passo: number; largura: number; barras: Array<{ altura: number; opacidade: number }> }
export interface BarraAtiva { faixa: number; indice: number }

/** A barra (faixa, índice) sob o ponto (x, y) em px, ou null. Barra ausente (opacidade 0) ou sem altura nunca é alvo. */
export function barraSob(x: number, y: number, faixas: FaixaHit[], base: number): BarraAtiva | null {
  for (let k = 0; k < faixas.length; k++) {
    const f = faixas[k]!
    for (let i = 0; i < f.barras.length; i++) {
      const b = f.barras[i]!
      if (!(b.opacidade > 0) || !(b.altura > 0)) continue
      if (dentro([x, y], silhuetaBarra(f.cx0 + i * f.passo, base, f.largura, b.altura))) return { faixa: k, indice: i }
    }
  }
  return null
}
