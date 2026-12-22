/**
 * Gastos por estabelecimento. Agrupa o CONSUMO do mês (as mesmas despesas que formam "Despesas por categoria") pelo nome do estabelecimento
 * que o documento traz. É só leitura: nenhuma regra nova, nenhuma classificação criada. A chave de agrupamento é determinística e conservadora — igualdade do texto depois de
 * tirar o que muda de uma compra para outra do mesmo lugar (datas dd/mm, parcela k/n, números longos, pontuação). Dois nomes diferentes nunca são unidos por semelhança.
 */
export interface GastoParaAgrupar {
  descricao: string
  /** Valor absoluto em centavos. */
  centavos: number
}

export interface EstabelecimentoResumo {
  nome: string
  quantidade: number
  centavos: number
}

export interface GastosPorEstabelecimento {
  itens: EstabelecimentoResumo[]
  /** O que ficou fora do top: soma, para o total sempre fechar com as despesas. `null` quando tudo coube no top. */
  outros: { quantidade: number; centavos: number; estabelecimentos: number } | null
}

export const LIMITE_ESTABELECIMENTOS = 10

/** Chave de agrupamento: minúsculas, sem acento, sem data/parcela/número longo/pontuação, espaços colapsados. Vazia = sem nome legível. */
export function chaveDoEstabelecimento(descricao: string): string {
  return descricao
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, ' ') // datas e parcelas (03/12, 15/02/2026)
    .replace(/\bparc(ela)?s?\b\.?/g, ' ')
    .replace(/\d{4,}/g, ' ') // números longos (autorização, cartão, documento)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Nome para exibir: a descrição sem data/parcela (mantém caixa e acento do documento). */
function nomeParaExibir(descricao: string): string {
  return descricao.replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, ' ').replace(/\s+/g, ' ').trim() || descricao.trim()
}

/** Top `limite` por valor (desempate por quantidade e nome) + "outros". Itens sem nome legível entram em "Sem nome legível" (nunca somem). */
export function agruparPorEstabelecimento(itens: readonly GastoParaAgrupar[], limite = LIMITE_ESTABELECIMENTOS): GastosPorEstabelecimento {
  const grupos = new Map<string, { nomes: Map<string, number>; quantidade: number; centavos: number }>()
  for (const item of itens) {
    const chave = chaveDoEstabelecimento(item.descricao) || '(sem nome legível)'
    const g = grupos.get(chave) ?? { nomes: new Map<string, number>(), quantidade: 0, centavos: 0 }
    const nome = nomeParaExibir(item.descricao)
    g.nomes.set(nome, (g.nomes.get(nome) ?? 0) + 1)
    g.quantidade += 1
    g.centavos += item.centavos
    grupos.set(chave, g)
  }
  const resumos: EstabelecimentoResumo[] = [...grupos.entries()].map(([chave, g]) => {
    // O nome exibido é a grafia MAIS frequente (empate: a menor, para ser determinístico).
    const nome = chave === '(sem nome legível)' ? 'Sem nome legível' : [...g.nomes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'))[0]![0]
    return { nome, quantidade: g.quantidade, centavos: g.centavos }
  })
  resumos.sort((a, b) => b.centavos - a.centavos || b.quantidade - a.quantidade || a.nome.localeCompare(b.nome, 'pt-BR'))
  const top = resumos.slice(0, limite)
  const resto = resumos.slice(limite)
  return {
    itens: top,
    outros: resto.length === 0 ? null : { quantidade: resto.reduce((s, r) => s + r.quantidade, 0), centavos: resto.reduce((s, r) => s + r.centavos, 0), estabelecimentos: resto.length }
  }
}
