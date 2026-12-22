import { useMemo } from 'react'
import type { CategoriaResumoCarteiraIpc } from '../../../application/ipc-contract'
import { DonutComposicao, COR_NEUTRA_COMPOSICAO, PALETA_COMPOSICAO, type ItemDonut } from '../charts/DonutComposicao'
import { CATEGORIA_PATRIMONIAL_NAO_IDENTIFICADA } from '../patrimonio/Patrimonio'

/**
 * Composição do patrimônio (contexto 3 da Home V3-C.1). Fonte: `fontes[Ativos].composicaoPorCategoria` — categoria,
 * valor e `percentualDentroDaFonte` vêm do backend; o percentual NUNCA é recalculado aqui. A geometria das fatias
 * usa só os valores positivos (apresentação). Classe negativa permanece na legenda, mas não vira fatia proporcional.
 * "Sem classificação identificada" é uma classe real, em tom neutro. O desenho (donut + legenda) é o componente
 * compartilhado `DonutComposicao`.
 */

export function HomeComposicao({
  categorias,
  total,
  mascarar
}: {
  categorias: CategoriaResumoCarteiraIpc[]
  /** `patrimonioTotal.total` (texto decimal) — só para o centro no estado normal. */
  total: string
  mascarar: (t: string) => string
}) {
  const itens = useMemo<ItemDonut[]>(() => {
    const base = categorias.map((c) => {
      const naoIdentificada = c.categoria === null
      const rotulo = naoIdentificada ? CATEGORIA_PATRIMONIAL_NAO_IDENTIFICADA : c.subcategoria ? `${c.categoria} · ${c.subcategoria}` : c.categoria!
      return { rotulo, valor: c.valor, percentual: c.percentualDentroDaFonte, naoIdentificada, positivo: Number(c.valor) > 0 }
    })
    const ordenados = [...base.filter((b) => !b.naoIdentificada), ...base.filter((b) => b.naoIdentificada)]
    let i = 0
    return ordenados.map((b, k) => ({
      chave: `${k}:${b.rotulo}`,
      rotulo: b.rotulo,
      valor: b.valor,
      percentual: b.percentual,
      cor: b.naoIdentificada ? COR_NEUTRA_COMPOSICAO : PALETA_COMPOSICAO[i++ % PALETA_COMPOSICAO.length]!,
      arco: b.positivo,
      etiqueta: b.positivo ? undefined : 'fora do gráfico',
      etiquetaAria: b.positivo ? undefined : 'fora do gráfico proporcional'
    }))
  }, [categorias])
  const temNegativo = itens.some((i) => !i.arco && Number(i.valor) < 0)

  return (
    <section className="home3__bl home3-comp" aria-label="Composição do patrimônio" data-testid="home-composicao">
      <div className="home3__gh">
        <h3>Composição do patrimônio</h3>
        <span className="home3__leg">por classe · fonte Ativos</span>
      </div>
      <DonutComposicao modo3d
        itens={itens}
        centroPadrao={{ rotulo: 'Total', valor: total, detalhe: `${itens.length} ${itens.length === 1 ? 'classe' : 'classes'}` }}
        mascarar={mascarar}
        testIds={{ legenda: 'home-composicao-legenda', centro: 'home-composicao-centro', item: (i) => `home-composicao-item-${i.rotulo}` }}
      />
      {temNegativo && (
        <p className="home3__nota" data-testid="home-composicao-negativos">
          Classes negativas permanecem no patrimônio identificado e na lista; ficam fora do gráfico.
        </p>
      )}
    </section>
  )
}
