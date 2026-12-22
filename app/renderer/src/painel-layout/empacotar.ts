export interface Item {
  id: string
  span: number
  altura: number
  colunaFixa?: number
}

export function empacotar({ colunas, gap, itens }: { colunas: number; gap: number; itens: Item[] }) {
  const skyline = Array<number>(colunas).fill(0)
  const posicoes = itens.map(({ id, span: largura, altura, colunaFixa }) => {
    const span = Math.max(1, Math.min(colunas, largura))
    let coluna = 0
    let topo = Infinity
    const fixa = colunaFixa !== undefined && Number.isInteger(colunaFixa) && colunaFixa >= 0 && colunaFixa + span <= colunas
    for (let c = fixa ? colunaFixa : 0; c <= (fixa ? colunaFixa : colunas - span); c++) {
      const candidato = Math.max(...skyline.slice(c, c + span))
      if (candidato < topo) {
        topo = candidato
        coluna = c
      }
    }
    skyline.fill(topo + altura + gap, coluna, coluna + span)
    return { id, coluna, topo, span }
  })
  return { posicoes, alturaTotal: Math.max(0, ...skyline.map((altura) => altura - gap)) }
}
