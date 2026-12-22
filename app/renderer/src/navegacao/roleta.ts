/**
 * Geometria da roleta do menu. Só contas puras: quem anima é o laço único do Dock (`Dock.tsx`).
 * Comportamento: posição contínua (o giro é suave e encaixa no módulo inteiro mais próximo), a roda do mouse avança um passo por gesto e
 * o arraste só começa depois de um deslocamento mínimo. A roleta é CÍCLICA e os seis módulos ficam sempre visíveis; o item que sai por uma
 * ponta reaparece na outra. Código original deste projeto.
 */
export interface Roleta {
  /** Largura do painel (px, na escala 1). */
  largura: number
  /** Altura do painel. */
  altura: number
  /** Centro dos ícones nas pontas do arco, a partir da borda esquerda. */
  recuo: number
  /** Quanto o meio do arco avança em direção ao conteúdo. */
  arco: number
  /** Constante de tempo do giro (ms). */
  suavizacao: number
}

/** Lugar do item `indice` com a roleta na posição `posicao`: 0 = topo, `total - 1` = base; na emenda ele some por uma ponta e surge na outra. */
export function lugarNaRoleta(indice: number, posicao: number, total: number): { lugar: number; presenca: number } {
  let lugar = (((indice - posicao) % total) + total) % total
  if (lugar <= total - 1) return { lugar, presenca: 1 }
  const emenda = lugar - (total - 1) // 0..1
  if (emenda > 0.5) lugar -= total
  return { lugar, presenca: Math.abs(1 - emenda * 2) }
}

/** Centro horizontal do ícone sobre o arco (parábola ≈ círculo, convexa para o conteúdo). */
export function centroNoArco(lugar: number, total: number, recuo: number, arco: number): number {
  const meio = (total - 1) / 2
  const u = meio > 0 ? (lugar - meio) / meio : 0
  return recuo + arco * (1 - u * u)
}

/** Deslocamento vertical que abre espaço para os itens ampliados (o mesmo efeito do Dock em fila, contínuo durante o giro). */
export function afastamentos(lugares: number[], extras: number[]): number[] {
  return lugares.map((lugar) => lugares.reduce((soma, outro, j) => soma + (extras[j]! / 2) * Math.max(-1, Math.min(1, lugar - outro)), 0))
}
