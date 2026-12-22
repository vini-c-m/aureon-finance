import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

export function useMedidas(grade: RefObject<HTMLDivElement | null>, assinatura: string) {
  const [medidas, definir] = useState({ largura: 0, alturas: {} as Record<string, number> })
  const atual = useRef(medidas)

  useLayoutEffect(() => {
    const raiz = grade.current
    if (!raiz || typeof ResizeObserver === 'undefined') return
    let quadro = 0
    let largura = atual.current.largura
    let alturas = { ...atual.current.alturas }
    function publicar() {
      if (quadro) return
      quadro = requestAnimationFrame(() => {
        quadro = 0
        const anterior = atual.current
        if (Math.abs(largura - anterior.largura) < 1 && Object.keys(alturas).every((id) =>
          Math.abs(alturas[id]! - (anterior.alturas[id] ?? -1)) < 1)) return
        atual.current = { largura, alturas: { ...alturas } }
        definir(atual.current)
      })
    }
    const contêiner = new ResizeObserver(([entrada]) => {
      if (!entrada) return
      largura = entrada.contentRect.width
      publicar()
    })
    const cartões = new ResizeObserver((entradas) => {
      for (const entrada of entradas) {
        const id = (entrada.target as HTMLElement).dataset.medida
        if (id) alturas[id] = entrada.borderBoxSize?.[0]?.blockSize ?? entrada.contentRect.height
      }
      publicar()
    })
    contêiner.observe(raiz)
    for (const nó of raiz.querySelectorAll(':scope > [data-cartao] > [data-medida]')) cartões.observe(nó)
    return () => {
      contêiner.disconnect()
      cartões.disconnect()
      cancelAnimationFrame(quadro)
    }
  }, [grade, assinatura])
  return medidas
}
