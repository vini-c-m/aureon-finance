import { describe, expect, it } from 'vitest'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../../app/domain/base-conhecimento.js'

/**
 * F3 (domínio) — as renomeações e categorias do usuário entram no pacote: o alias é aplicado a TODAS as fontes antes de montar (o pacote nasce com os nomes novos), as categorias do usuário
 * são destinos válidos e um destino que não existe em lugar nenhum é CONTADO (nunca some em silêncio). Nomes inventados.
 */
const PLANO = [
  { categoria: 'Alimentação', subcategoria: 'Feira' },
  { categoria: 'Alimentação', subcategoria: 'Lanche' }
]
const fontes = (extra: Partial<FontesBaseConhecimento['despesas']> = {}): FontesBaseConhecimento => ({
  despesas: { planoDeContas: PLANO, tabRegras: [{ palavraChave: 'mercado teste', categoria: 'Alimentação', subcategoria: 'Feira' }], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra },
  patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
})
const ALIAS = [{ de: { categoria: 'Alimentação', subcategoria: 'Feira' }, para: { categoria: 'Alimentação', subcategoria: 'Hortifruti' } }]
const aprendida = (chave: string, categoria: string, subcategoria: string) => ({ origemTipo: 'lancamento-fatura-c6', sentido: 'saida' as const, modo: 'exata' as const, chave, alvo: { categoria, subcategoria }, tipoEconomico: null })

describe('montarBaseConhecimento com personalizações', () => {
  it('sem aliases nem categorias do usuário o conteúdo é o de antes (campos ausentes)', () => {
    const { conteudo } = montarBaseConhecimento(fontes())
    expect(conteudo.despesas.aliases).toBeUndefined()
    expect(conteudo.despesas.categoriasUsuario).toBeUndefined()
  })

  it('o alias renomeia taxonomia, regras, decisões aprovadas e aprendidas; o pacote carrega o alias', () => {
    const { conteudo, resumo } = montarBaseConhecimento(
      fontes({
        aliases: ALIAS,
        decisoesAprovadas: [{ chaves: ['atacado teste'], sentido: 'saida', categoria: 'Alimentação', subcategoria: 'Feira' }],
        aprendidasExportadas: [aprendida('loja aprendida', 'Alimentação', 'Feira')]
      })
    )
    expect(conteudo.despesas.taxonomia.map((t) => `${t.categoria}/${t.subcategoria}`)).toEqual(['Alimentação/Hortifruti', 'Alimentação/Lanche'])
    expect(conteudo.despesas.regras.every((r) => r.alvo.subcategoria !== 'Feira')).toBe(true)
    expect(conteudo.despesas.regras.map((r) => r.alvo.subcategoria)).toContain('Hortifruti')
    expect(conteudo.despesas.aprendidas?.map((a) => a.alvo.subcategoria)).toEqual(['Hortifruti'])
    expect(conteudo.despesas.aliases).toEqual(ALIAS)
    expect(resumo.despesas.descartadasExportadas).toBe(0)
  })

  it('categoria do usuário é destino válido da regra aprendida exportada e viaja no pacote', () => {
    const { conteudo, resumo } = montarBaseConhecimento(
      fontes({ categoriasUsuario: [{ categoria: 'Pets', subcategoria: 'Ração' }], aprendidasExportadas: [aprendida('petshop teste', 'Pets', 'Ração')] })
    )
    expect(conteudo.despesas.aprendidas).toHaveLength(1)
    expect(conteudo.despesas.categoriasUsuario).toEqual([{ categoria: 'Pets', subcategoria: 'Ração' }])
    expect(resumo.despesas.descartadasExportadas).toBe(0)
  })

  it('exportada com destino inexistente e compra aprovada com destino inexistente são CONTADAS como descartadas', () => {
    const { resumo, conteudo } = montarBaseConhecimento(
      fontes({
        aprendidasExportadas: [aprendida('loja fantasma', 'Inexistente', 'Nada')],
        comprasAprovadas: [{ impressao: 'a'.repeat(32), tipo: 'linha', categoria: 'Inexistente', subcategoria: 'Nada' }]
      })
    )
    expect(conteudo.despesas.aprendidas).toHaveLength(0)
    expect(resumo.despesas.descartadasExportadas).toBe(2)
  })

  it('o mesmo conteúdo gera o mesmo resultado, independentemente da ordem das personalizações', () => {
    const a = montarBaseConhecimento(fontes({ aliases: ALIAS, categoriasUsuario: [{ categoria: 'Pets', subcategoria: 'Ração' }, { categoria: 'Casa', subcategoria: 'Reforma' }] }))
    const b = montarBaseConhecimento(fontes({ aliases: ALIAS, categoriasUsuario: [{ categoria: 'Casa', subcategoria: 'Reforma' }, { categoria: 'Pets', subcategoria: 'Ração' }] }))
    expect(JSON.stringify(a.conteudo)).toBe(JSON.stringify(b.conteudo))
  })
})
