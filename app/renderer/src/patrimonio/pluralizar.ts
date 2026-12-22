/** Concordância de contagens exibidas ("1 operação", "2 operações"). Só apresentação: o número vem pronto do backend. */
export function contagem(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`
}
