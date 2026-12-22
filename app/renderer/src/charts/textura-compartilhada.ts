/**
 * Vazamento medido: o three.js tem UMA textura global (`DFG_LUT`) usada por todo material físico. Cada renderer registra nela um ouvinte de
 * 'dispose' que `renderer.dispose()` não remove. Esse ouvinte prendia o contexto WebGL, o canvas e, por ele, a tela inteira já fechada: milhares de nós a cada
 * visita a uma tela com gráfico 3D.
 *
 * Aqui, ANTES de o renderer ser descartado, a textura compartilhada é descartada: cada renderer solta o ouvinte. Descartar só libera a cópia na GPU; quem continua
 * na tela a reenvia sozinho no próximo quadro. Nada muda no desenho.
 */
interface TexturaDescartavel {
  dispose: () => void
}

/** O mínimo que se usa do WebGLRenderer. */
export interface RenderizadorDaCena {
  render: (cena: never, camera: never) => void
  dispose: () => void
  properties: { get: (objeto: object) => unknown }
}

interface CenaPercorrivel {
  traverse: (visitar: (objeto: { material?: unknown }) => void) => void
}

/** É a mesma para todos os renderers: basta achá-la uma vez. */
let compartilhada: TexturaDescartavel | null = null

function procurar(renderizador: RenderizadorDaCena, cena: CenaPercorrivel): void {
  cena.traverse((objeto) => {
    if (compartilhada) return
    for (const material of Array.isArray(objeto.material) ? objeto.material : [objeto.material]) {
      if (!material || typeof material !== 'object') continue
      const uniformes = (renderizador.properties.get(material) as { uniforms?: { dfgLUT?: { value?: Partial<TexturaDescartavel> | null } } } | undefined)?.uniforms
      const textura = uniformes?.dfgLUT?.value
      if (textura && typeof textura.dispose === 'function') compartilhada = textura as TexturaDescartavel
    }
  })
}

export function liberarTexturaCompartilhadaAoDescartar(renderizador: RenderizadorDaCena): void {
  if (typeof renderizador?.render !== 'function' || typeof renderizador.dispose !== 'function' || !renderizador.properties) return
  const desenhar = renderizador.render.bind(renderizador)
  const descartar = renderizador.dispose.bind(renderizador)
  renderizador.render = (cena, camera) => {
    desenhar(cena, camera)
    if (!compartilhada) procurar(renderizador, cena as unknown as CenaPercorrivel)
  }
  renderizador.dispose = () => {
    try {
      compartilhada?.dispose()
    } finally {
      descartar()
    }
  }
}

export function esquecerTexturaCompartilhadaParaTeste(): void {
  compartilhada = null
}
