import { describe, expect, it } from 'vitest'
import { OrthographicCamera, Vector3 } from 'three'
import { barraSob, ELEVACAO, elevacaoMundo, GIRO_BARRA, margemSuperior, montarCena, PX_POR_UNIDADE, silhuetaBarra, type EntradaCena } from './barras3d-cena'

/** Projeta um ponto de mundo em pixels do canvas com a MESMA câmera que o app monta (ortográfica, quadro = tamanho do canvas em px × zoom). */
function projetar(e: EntradaCena, c: ReturnType<typeof montarCena>, p: [number, number, number]) {
  const cam = new OrthographicCamera(-e.largura / 2, e.largura / 2, e.altura / 2, -e.altura / 2, 0.1, 200)
  cam.zoom = c.zoom
  cam.position.set(...c.posicaoCamera)
  cam.lookAt(new Vector3(...c.alvoCamera))
  cam.updateProjectionMatrix()
  cam.updateMatrixWorld()
  const v = new Vector3(...p).project(cam)
  return { x: ((v.x + 1) / 2) * e.largura, y: ((1 - v.y) / 2) * e.altura }
}

const ENTRADA: EntradaCena = {
  largura: 552,
  altura: 196,
  base: 166,
  alturaMax: 154,
  faixas: [
    { cx0: 90, passo: 73, largura: 18, n: 6 },
    { cx0: 118, passo: 73, largura: 18, n: 6 }
  ]
}
/** Canto (mundo) da pegada quadrada de uma barra de centro `cx` (px) girada 45°: quarto 0 = canto mais próximo da câmera, 1 = direita, 2 = fundo, 3 = esquerda. */
const canto = (e: EntradaCena, c: ReturnType<typeof montarCena>, cx: number, quarto: number, y: number): [number, number, number] => {
  const r = (c.barDepth * Math.SQRT2) / 2
  const dx = [0, r, 0, -r][quarto]!
  const dz = [r, 0, -r, 0][quarto]!
  return [(cx - e.largura / 2) / PX_POR_UNIDADE + dx, y, dz]
}

describe('montarCena — vista isométrica da referência (30° = asin 0,5) alinhada ao pixel com o layout SVG', () => {
  const c = montarCena(ENTRADA)

  it('a elevação é asin(0,5): o chão é comprimido por k = 0,5 e a vertical por cos = 0,866 (regra de camera/project da referência)', () => {
    expect(ELEVACAO).toBeCloseTo(Math.PI / 6, 12)
    expect(Math.sin(ELEVACAO)).toBeCloseTo(0.5, 12)
    expect(GIRO_BARRA).toBeCloseTo(Math.PI / 4, 12)
  })

  it('a base do canto mais próximo cai exatamente na linha de base do gráfico', () => {
    const p = projetar(ENTRADA, c, canto(ENTRADA, c, 90, 0, 0))
    expect(p.y).toBeCloseTo(ENTRADA.base, 4)
    expect(p.x).toBeCloseTo(90, 4)
  })

  it('a aresta vertical de h px ocupa h px na tela (escala do eixo Y preservada)', () => {
    for (const h of [10, 77, 154]) {
      const topo = projetar(ENTRADA, c, canto(ENTRADA, c, 90, 0, (h / ENTRADA.alturaMax) * c.maxBarHeight))
      expect(ENTRADA.base - topo.y).toBeCloseTo(h, 3)
    }
  })

  it('centro e passo de cada faixa batem com o SVG; a silhueta mantém a largura original da barra', () => {
    c.faixas.forEach((f, k) => {
      const n = ENTRADA.faixas[k]!.n
      const total = n * f.barWidth + (n - 1) * f.gap
      for (let i = 0; i < n; i++) {
        const xMundo = f.position[0] + (-total / 2 + f.barWidth / 2 + i * (f.barWidth + f.gap))
        const centro = projetar(ENTRADA, c, [xMundo, 0, 0])
        expect(centro.x).toBeCloseTo(ENTRADA.faixas[k]!.cx0 + i * ENTRADA.faixas[k]!.passo, 3)
      }
      expect(f.barWidth * Math.SQRT2 * PX_POR_UNIDADE).toBeCloseTo(ENTRADA.faixas[k]!.largura, 6)
    })
  })

  it('a silhueta do hit-test é a MESMA projeção da cena: os 6 vértices do bloco girado 45° coincidem com `silhuetaBarra`', () => {
    const h = 100
    const cx = 90
    const mundoH = (h / ENTRADA.alturaMax) * c.maxBarHeight
    const proj = (q: number, y: number) => projetar(ENTRADA, c, canto(ENTRADA, c, cx, q, y))
    const hex = silhuetaBarra(cx, ENTRADA.base, 18, h)
    const esperados = [proj(0, 0), proj(1, 0), proj(1, mundoH), proj(2, mundoH), proj(3, mundoH), proj(3, 0)]
    esperados.forEach((p, i) => { expect(p.x).toBeCloseTo(hex[i]![0], 3); expect(p.y).toBeCloseTo(hex[i]![1], 3) })
  })

  it('três faces visíveis: o topo aparece acima da aresta frontal por largura × 0,5', () => {
    const frente = projetar(ENTRADA, c, canto(ENTRADA, c, 90, 0, c.maxBarHeight))
    const fundo = projetar(ENTRADA, c, canto(ENTRADA, c, 90, 2, c.maxBarHeight))
    expect(frente.y - fundo.y).toBeCloseTo(18 * 0.5, 3)
  })

  it('o resultado não depende do tamanho do canvas: redimensionar mantém a base e a escala', () => {
    const e2: EntradaCena = { ...ENTRADA, largura: 900, altura: 260, base: 230, alturaMax: 200, faixas: [{ cx0: 120, passo: 120, largura: 26, n: 6 }] }
    const c2 = montarCena(e2)
    expect(projetar(e2, c2, canto(e2, c2, 120, 0, 0)).y).toBeCloseTo(230, 4)
    expect(230 - projetar(e2, c2, canto(e2, c2, 120, 0, c2.maxBarHeight)).y).toBeCloseTo(200, 3)
  })
})

describe('elevação visual e margem — nada é cortado e a altura não muda', () => {
  it('translação de mundo = exatamente `px` pixels na tela', () => {
    expect(elevacaoMundo(6) * PX_POR_UNIDADE * Math.cos(ELEVACAO)).toBeCloseTo(6, 9)
    expect(elevacaoMundo(0)).toBe(0)
  })
  it('a margem superior comporta a face superior da barra mais alta + a elevação máxima', () => {
    expect(margemSuperior(20, 6)).toBeGreaterThanOrEqual(20 * 0.5 + 6)
    expect(margemSuperior(20, 0)).toBeGreaterThanOrEqual(10)
  })
  it('subir a barra translada a silhueta inteira: topo − base continua igual à altura', () => {
    const c = montarCena(ENTRADA)
    const e = elevacaoMundo(6)
    const mh = (100 / ENTRADA.alturaMax) * c.maxBarHeight
    const base = projetar(ENTRADA, c, canto(ENTRADA, c, 90, 0, 0))
    const topo = projetar(ENTRADA, c, canto(ENTRADA, c, 90, 0, mh))
    const baseE = projetar(ENTRADA, c, canto(ENTRADA, c, 90, 0, e))
    const topoE = projetar(ENTRADA, c, canto(ENTRADA, c, 90, 0, mh + e))
    expect(base.y - topo.y).toBeCloseTo(100, 3)
    expect(baseE.y - topoE.y).toBeCloseTo(100, 3)
    expect(base.y - baseE.y).toBeCloseTo(6, 3)
  })
})

describe('barraSob — identificação individual na geometria de repouso', () => {
  const base = 166
  const faixas = [
    { cx0: 90, passo: 73, largura: 20, barras: [{ altura: 100, opacidade: 1 }, { altura: 0, opacidade: 0 }, { altura: 60, opacidade: 0.45 }] },
    { cx0: 114, passo: 73, largura: 20, barras: [{ altura: 40, opacidade: 1 }, { altura: 0, opacidade: 0 }, { altura: 20, opacidade: 1 }] }
  ]
  it('acerta a barra sob o ponteiro e distingue Entradas de Saídas do mesmo mês', () => {
    expect(barraSob(90, base - 50, faixas, base)).toEqual({ faixa: 0, indice: 0 })
    expect(barraSob(114, base - 20, faixas, base)).toEqual({ faixa: 1, indice: 0 })
  })
  it('espaço entre as barras, acima do topo e fora do gráfico não acionam nada', () => {
    expect(barraSob(102, base - 20, faixas, base)).toBeNull() // vão de 4 px entre Entradas e Saídas
    expect(barraSob(90, base - 100 - 14, faixas, base)).toBeNull() // acima da face superior
    expect(barraSob(40, base - 10, faixas, base)).toBeNull()
  })
  it('a face superior (acima da aresta frontal) faz parte da barra', () => {
    expect(barraSob(90, base - 100 - 6, faixas, base)).toEqual({ faixa: 0, indice: 0 })
  })
  it('mês ausente (opacidade 0 / altura 0) nunca é alvo; mês parcial é', () => {
    expect(barraSob(90 + 73, base - 5, faixas, base)).toBeNull()
    expect(barraSob(90 + 146, base - 30, faixas, base)).toEqual({ faixa: 0, indice: 2 })
  })
  it('é estável: depende só da geometria de repouso, não da elevação (sem tremor)', () => {
    const a = barraSob(95, base - 4, faixas, base)
    expect(a).not.toBeNull()
    expect(barraSob(95, base - 4, faixas, base)).toEqual(a)
  })
})
