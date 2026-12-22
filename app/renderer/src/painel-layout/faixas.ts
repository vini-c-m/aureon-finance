export const FAIXAS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] as const
export type Faixa = typeof FAIXAS[number]
export const GAP = 14
export const LINHA = 4
const limites = [0, 720, 1100, 1520, 2200, 3000]

export function faixaDaLargura(largura: number, anterior?: Faixa): Faixa {
  const atual = anterior === undefined ? -1 : FAIXAS.indexOf(anterior)
  let indice = atual < 0 ? 0 : atual
  const margem = atual < 0 ? 0 : 24
  while (indice < FAIXAS.length - 1 && largura >= limites[indice + 1]! + margem) indice++
  while (indice > 0 && largura < limites[indice]! - margem) indice--
  return FAIXAS[indice]!
}

export function colunasDaFaixa(faixa: Faixa, sobrescritas?: Partial<Record<Faixa, number>>): number {
  return sobrescritas?.[faixa] ?? [1, 2, 3, 4, 6, 8][FAIXAS.indexOf(faixa)]!
}

export function larguraColuna(largura: number, colunas: number): number {
  return (largura - (colunas - 1) * GAP) / colunas
}
