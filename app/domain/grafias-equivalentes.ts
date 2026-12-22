/**
 * Grafias equivalentes de Categoria/Subcategoria na APRESENTAÇÃO. "Pós-Fixada" e "Pós-fixada" (as duas grafias existem na própria planilha do usuário) são a mesma
 * subcategoria; mostrá-las como duas fatias da Composição divide um valor que é um só. A equivalência é ESTRITA: só diferença de maiúsculas, acentos e espaços, dentro da MESMA
 * categoria; sem classificação nunca se funde. Nada é gravado nem renomeado (a taxonomia, as classificações e o pacote ficam como estão); o rótulo exibido é a grafia mais usada nas
 * próprias posições (empate pela ordem do alfabeto, estável). Domínio puro, compartilhado pelo resumo, pela evolução e pela Carteira.
 */
export function normalizarGrafia(texto: string | null): string {
  return (texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** Chave de equivalência de um par categoria/subcategoria. Sem classificação (categoria nula) tem chave própria. */
export function chaveEquivalente(categoria: string | null, subcategoria: string | null): string {
  return categoria === null ? ' sem-classificacao' : `${normalizarGrafia(categoria)}::${normalizarGrafia(subcategoria)}`
}

export interface ParCategoria {
  categoria: string | null
  subcategoria: string | null
}

/** Devolve a função que leva qualquer grafia do conjunto à grafia preferida (a mais usada). Par sem equivalente volta como veio. */
export function criarUnificador(itens: Iterable<ParCategoria>): (categoria: string | null, subcategoria: string | null) => ParCategoria {
  const contagem = new Map<string, Map<string, { par: ParCategoria; n: number }>>()
  for (const i of itens) {
    const chave = chaveEquivalente(i.categoria, i.subcategoria)
    const grafias = contagem.get(chave) ?? new Map()
    const id = `${i.categoria ?? ''}\u0000${i.subcategoria ?? ''}`
    const atual = grafias.get(id) ?? { par: { categoria: i.categoria, subcategoria: i.subcategoria }, n: 0 }
    atual.n += 1
    grafias.set(id, atual)
    contagem.set(chave, grafias)
  }
  const preferida = new Map<string, ParCategoria>()
  for (const [chave, grafias] of contagem) {
    // desempate por comparação simples de caracteres (maiúscula antes de minúscula): estável e independente de locale
    const texto = (x: ParCategoria) => `${x.categoria}\u0000${x.subcategoria}`
    const ordenadas = [...grafias.values()].sort((a, b) => b.n - a.n || (texto(a.par) < texto(b.par) ? -1 : texto(a.par) > texto(b.par) ? 1 : 0))
    preferida.set(chave, ordenadas[0]!.par)
  }
  return (categoria, subcategoria) => preferida.get(chaveEquivalente(categoria, subcategoria)) ?? { categoria, subcategoria }
}

/** Dois rótulos de categoria (ex.: "Renda Fixa · Pós-Fixada") são o mesmo quando só diferem em caixa, acento ou espaço. Usado pelo filtro e pelo painel da Carteira. */
export function mesmoRotulo(a: string, b: string): boolean {
  return normalizarGrafia(a) === normalizarGrafia(b)
}

/** Uma opção por rótulo equivalente, escrita na grafia mais usada (empate: ordem de caracteres), em ordem alfabética — a lista de categorias da Carteira. */
export function rotulosDistintos(rotulos: readonly string[]): string[] {
  const grupos = new Map<string, Map<string, number>>()
  for (const r of rotulos) {
    const chave = normalizarGrafia(r)
    const grafias = grupos.get(chave) ?? new Map<string, number>()
    grafias.set(r, (grafias.get(r) ?? 0) + 1)
    grupos.set(chave, grafias)
  }
  return [...grupos.values()]
    .map((grafias) => [...grafias.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0]![0])
    .sort((a, b) => a.localeCompare(b, 'pt-BR'))
}
