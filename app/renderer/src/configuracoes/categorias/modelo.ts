import type { AliasCategoriaIpc, CategoriaEditavelIpc, DominioCategoriaIpc, PreviaRenomeacaoCategoriaIpc } from '../../../../application/ipc-contract'
import { normalizarBusca } from '../../navegacao/catalogo'

/**
 * Tela de categorias — parte pura. Uma categoria NÃO tem identificador: a identidade é o par categoria › subcategoria, e toda regra (o que pode mudar de nome, colisão
 * em uso) é do processo principal. Aqui só se agrupa, filtra e escolhe QUAL operação existente chamar.
 */
export interface GrupoCategoria {
  categoria: string
  itens: CategoriaEditavelIpc[]
}

export const chaveDoPar = (c: { categoria: string; subcategoria: string }) => `${c.categoria}\u0000${c.subcategoria}`

/** Mesmo nome para o Aureon: maiúsculas, acentos e espaços repetidos não contam (a regra definitiva é do processo principal). */
export const mesmoNome = (a: string, b: string) => normalizarBusca(a) === normalizarBusca(b)

export function agrupar(lista: readonly CategoriaEditavelIpc[]): GrupoCategoria[] {
  const grupos = new Map<string, CategoriaEditavelIpc[]>()
  for (const item of lista) {
    const atual = grupos.get(item.categoria)
    if (atual) atual.push(item)
    else grupos.set(item.categoria, [item])
  }
  return [...grupos].map(([categoria, itens]) => ({ categoria, itens }))
}

/** Busca por nome: se a categoria casa, mostra todas as subcategorias dela; senão, só as que casam. */
export function filtrar(grupos: readonly GrupoCategoria[], busca: string): GrupoCategoria[] {
  const termo = normalizarBusca(busca)
  if (termo === '') return [...grupos]
  return grupos.flatMap((g) => {
    if (normalizarBusca(g.categoria).includes(termo)) return [g]
    const itens = g.itens.filter((i) => normalizarBusca(i.subcategoria).includes(termo))
    return itens.length > 0 ? [{ categoria: g.categoria, itens }] : []
  })
}

export type Caminho = 'direta' | 'gestao'

/**
 * Qual operação existente muda o nome deste par; `null` = nenhuma (não se oferece).
 *  - `direta`: o que a pessoa criou e ainda não usou (nada aponta para o par);
 *  - `gestao`: qualquer par de Despesas e receitas, com histórico e desfazer. Também para o par criado pela pessoa que já é destino de outra mudança de nome
 *    a operação direta não leva o vínculo com o nome antigo. Sem a lista de mudanças (não lida), usa `gestao`, que sempre o leva.
 */
export function caminhoDaRenomeacao(dominio: DominioCategoriaIpc, item: CategoriaEditavelIpc, aliases: readonly AliasCategoriaIpc[] | null, haGestao: boolean): Caminho | null {
  const propria = item.origem === 'usuario' && item.usos === 0
  if (dominio !== 'despesas') return propria ? 'direta' : null
  if (!haGestao) return propria ? 'direta' : null
  if (!propria) return 'gestao'
  return aliases !== null && !aliases.some((a) => a.estado === 'ativa' && a.para.categoria === item.categoria && a.para.subcategoria === item.subcategoria) ? 'direta' : 'gestao'
}

export const podeExcluir = (item: CategoriaEditavelIpc) => item.origem === 'usuario' && item.usos === 0

export interface ResumoPrevia {
  lancamentos: number
  outros: number
}
export function somarPrevias(previas: readonly PreviaRenomeacaoCategoriaIpc[]): ResumoPrevia {
  return previas.reduce<ResumoPrevia>(
    (s, p) => ({ lancamentos: s.lancamentos + p.classificacoes, outros: s.outros + p.regrasImportadas + p.mapeamentos + p.regrasAprendidas + p.receitasManuais }),
    { lancamentos: 0, outros: 0 }
  )
}

export function textoDoResumo({ lancamentos, outros }: ResumoPrevia): string {
  const partes: string[] = []
  if (lancamentos > 0) partes.push(`${lancamentos} ${lancamentos === 1 ? 'lançamento' : 'lançamentos'}`)
  if (outros > 0) partes.push(`${outros} ${outros === 1 ? 'regra ou receita cadastrada' : 'regras ou receitas cadastradas'}`)
  if (partes.length === 0) return 'Nada foi classificado com este nome ainda.'
  return `${partes.join(' e ')} ${lancamentos + outros === 1 ? 'acompanha' : 'acompanham'} o novo nome. Valores e totais não mudam, e você pode desfazer depois.`
}
