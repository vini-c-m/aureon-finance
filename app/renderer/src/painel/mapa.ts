import type { FinanceiroMensalIpc, ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'
import { paraCentavos } from '../charts/tema'
import { chaveEquivalente } from '../../../domain/grafias-equivalentes'
import { fonteDaComposicao, rotuloClasse } from '../insights/selecionar-patrimonio'

/**
 * Dados do Mapa de concentração (Treemap). Só dados comprovados e reconciliados:
 *  - Despesas: as categorias de `despesasPorCategoria` (consumo, mês escolhido, exclusões homologadas) e, se a repartição de `despesasPorSubcategoria` fechar EXATAMENTE
 *    com cada categoria (centavos e quantidade), as subcategorias; senão o mapa fica só em categoria.
 *  - Patrimônio: as posições da fonte que o backend autoriza para o recorte (mesmas regras dos Insights: sem ambiguidade, snapshot repetido ou sobreposição). Só valor POSITIVO
 *    vira área; posição vendida (negativa) fica "fora do mapa", listada, e a soma (no mapa + fora do mapa) tem de fechar com o total da fonte, senão o mapa não é mostrado.
 * Valores em centavos inteiros; o percentual de Patrimônio é o do backend ("dentro da fonte"), nunca recalculado.
 */
export interface NoMapa {
  chave: string
  nome: string
  centavos: number
  percentual: number
  filhos: NoMapa[]
}

export interface MapaDespesas {
  nos: NoMapa[]
  totalCentavos: number
  temSubcategoria: boolean
}

export const ROTULO_SEM_SUBCATEGORIA = 'Sem subcategoria'

export function mapaDespesas(resumo: FinanceiroMensalIpc): MapaDespesas | null {
  const categorias = resumo.despesasPorCategoria.map((c) => ({ ...c, centavos: paraCentavos(c.valor) })).filter((c) => c.centavos > 0)
  const total = categorias.reduce((s, c) => s + c.centavos, 0)
  if (total <= 0) return null
  const subs = resumo.despesasPorSubcategoria
  let temSubcategoria = false
  const filhosPorCategoria = new Map<string, NoMapa[]>()
  if (subs && subs.length > 0) {
    const bate = categorias.every((c) => {
      const doGrupo = subs.filter((s) => s.categoria === c.categoria)
      return doGrupo.length > 0 && doGrupo.reduce((t, s) => t + paraCentavos(s.valor), 0) === c.centavos && doGrupo.reduce((t, s) => t + s.quantidade, 0) === c.quantidade
    })
    const semOrfas = subs.every((s) => categorias.some((c) => c.categoria === s.categoria))
    if (bate && semOrfas) {
      temSubcategoria = true
      for (const c of categorias) {
        filhosPorCategoria.set(
          c.categoria,
          subs
            .filter((s) => s.categoria === c.categoria)
            .map((s, i) => ({ chave: `${c.categoria}/${s.subcategoria ?? ''}/${i}`, nome: s.subcategoria ?? ROTULO_SEM_SUBCATEGORIA, centavos: paraCentavos(s.valor), percentual: (paraCentavos(s.valor) / total) * 100, filhos: [] }))
            .filter((n) => n.centavos > 0)
        )
      }
    }
  }
  const nos = categorias.map((c) => ({ chave: c.categoria, nome: c.categoria, centavos: c.centavos, percentual: (c.centavos / total) * 100, filhos: filhosPorCategoria.get(c.categoria) ?? [] }))
  return { nos, totalCentavos: total, temSubcategoria }
}

export type MapaPatrimonio =
  | {
      disponivel: true
      origem: string
      nos: NoMapa[]
      noMapaCentavos: number
      totalFonteCentavos: number
      foraDoMapa: Array<{ nome: string; centavos: number }>
      /** Posições com valor zero: não têm área nem são negativas. */
      zeradas: number
    }
  | { disponivel: false; motivo: string }

export function mapaPatrimonio(resumo: ResumoCarteiraMensalIpc, titular: string | null): MapaPatrimonio | null {
  if (!resumo.fontes.some((f) => f.temCobertura)) return null
  const fonte = fonteDaComposicao(resumo, titular)
  if (!fonte || fonte.totalDentroDaFonte === null) return { disponivel: false, motivo: 'sem fonte autorizada para o recorte (consolidação pendente, documentos sem data ou repetidos)' }
  const total = paraCentavos(fonte.totalDentroDaFonte)
  // Mesmo rótulo e mesma grafia unificada da Composição: a classe do ativo é a da fatia equivalente.
  const rotuloPorChave = new Map(fonte.composicaoPorCategoria.map((c) => [chaveEquivalente(c.categoria, c.subcategoria), rotuloClasse(c)]))
  const rotuloDoAtivo = (a: { categoria: string | null; subcategoria: string | null }) => rotuloPorChave.get(chaveEquivalente(a.categoria, a.subcategoria)) ?? rotuloClasse(a)

  const pais = new Map<string, NoMapa>()
  const fora: Array<{ nome: string; centavos: number }> = []
  let positivos = 0
  let negativos = 0
  let zeradas = 0
  for (const a of fonte.composicaoPorAtivo) {
    const c = paraCentavos(a.valor)
    if (c > 0) {
      positivos += c
      const rotulo = rotuloDoAtivo(a)
      const pai = pais.get(rotulo) ?? { chave: rotulo, nome: rotulo, centavos: 0, percentual: 0, filhos: [] }
      pai.centavos += c
      pai.percentual += a.percentualDentroDaFonte
      pai.filhos.push({ chave: `${rotulo}/${a.id}`, nome: a.ativo, centavos: c, percentual: a.percentualDentroDaFonte, filhos: [] })
      pais.set(rotulo, pai)
    } else if (c < 0) {
      negativos += c
      fora.push({ nome: a.ativo, centavos: c })
    } else zeradas += 1
  }
  if (positivos + negativos !== total) return { disponivel: false, motivo: 'a soma das posições não confere com o total da fonte' }
  const nos = [...pais.values()].sort((a, b) => b.centavos - a.centavos)
  if (nos.length === 0) return { disponivel: false, motivo: 'nenhuma posição com valor positivo no recorte' }
  for (const n of nos) n.filhos.sort((a, b) => b.centavos - a.centavos)
  return { disponivel: true, origem: fonte.origem, nos, noMapaCentavos: positivos, totalFonteCentavos: total, foraDoMapa: fora, zeradas }
}
