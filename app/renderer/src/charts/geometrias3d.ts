import { ExtrudeGeometry, Shape, type BufferGeometry } from 'three'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { createPieSliceGeometry } from 'ddd-charts'

/**
 * Geometrias dos gráficos 3D, reaproveitadas entre telas: cada visita recriava as mesmas barras e fatias (a maior parte do tempo de montagem).
 *
 * - Nunca há dado velho: a chave são TODOS os números que definem a forma, sem arredondamento. Valor diferente = geometria diferente.
 * - Nunca prende a tela: quem usa chama `dispose()` ao desmontar, o que solta os buffers da placa de vídeo e os ouvintes que o three.js registra por
 *   renderer (os mesmos que causaram o vazament). Sobram só os vértices em memória, e o próximo desenho os reenvia sozinho.
 * - Limitado: acima de `LIMITE_DE_GEOMETRIAS`, sai a usada há mais tempo.
 */
export const LIMITE_DE_GEOMETRIAS = 64

const guardadas = new Map<string, BufferGeometry>()

function obter(chave: string, criar: () => BufferGeometry): BufferGeometry {
  const existente = guardadas.get(chave)
  if (existente) {
    guardadas.delete(chave)
    guardadas.set(chave, existente)
    return existente
  }
  const nova = criar()
  guardadas.set(chave, nova)
  if (guardadas.size > LIMITE_DE_GEOMETRIAS) {
    const [maisAntiga, geometria] = guardadas.entries().next().value as [string, BufferGeometry]
    guardadas.delete(maisAntiga)
    geometria.dispose()
  }
  return nova
}

const EPS = 0.00001

/** Caixa de cantos arredondados, idêntica à do `RoundedBox` do drei (suavidade 4, 4 segmentos de chanfro, vinco 0,4), usada pelo ddd-charts. */
export function geometriaDaBarra(largura: number, altura: number, profundidade: number, raio: number): BufferGeometry {
  return obter(JSON.stringify(['barra', largura, altura, profundidade, raio]), () => {
    const r = raio - EPS
    const forma = new Shape()
    forma.absarc(EPS, EPS, EPS, -Math.PI / 2, -Math.PI, true)
    forma.absarc(EPS, altura - r * 2, EPS, Math.PI, Math.PI / 2, true)
    forma.absarc(largura - r * 2, altura - r * 2, EPS, Math.PI / 2, 0, true)
    forma.absarc(largura - r * 2, EPS, EPS, 0, -Math.PI / 2, true)
    const geometria = new ExtrudeGeometry(forma, {
      depth: profundidade - raio * 2, bevelEnabled: true, bevelSegments: 8, steps: 1, bevelSize: raio - EPS, bevelThickness: raio, curveSegments: 4
    })
    geometria.center()
    toCreasedNormals(geometria, 0.4)
    return geometria
  })
}

export interface FatiaDoAnel { innerRadius: number; outerRadius: number; startAngle: number; endAngle: number; depth: number; bevelSize: number }

export function geometriaDaFatia(fatia: FatiaDoAnel): BufferGeometry {
  const { innerRadius, outerRadius, startAngle, endAngle, depth, bevelSize } = fatia
  return obter(JSON.stringify(['fatia', innerRadius, outerRadius, startAngle, endAngle, depth, bevelSize]), () => createPieSliceGeometry(fatia))
}

export function esquecerGeometriasParaTeste(): void {
  for (const geometria of guardadas.values()) geometria.dispose()
  guardadas.clear()
}

export const quantidadeDeGeometriasParaTeste = (): number => guardadas.size
