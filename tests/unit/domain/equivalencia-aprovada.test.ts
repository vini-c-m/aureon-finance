import { describe, expect, it } from 'vitest'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../../app/domain/base-conhecimento.js'

const base = (extra: Partial<FontesBaseConhecimento['despesas']> = {}): FontesBaseConhecimento => ({
  despesas: {
    planoDeContas: [{ categoria: 'Receitas', subcategoria: 'Receitas Financeiras' }, { categoria: 'Casa', subcategoria: 'Manutenção' }],
    tabRegras: [{ palavraChave: 'rendimento aplicacao', categoria: 'Receitas', subcategoria: 'Financeira' }],
    historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra
  },
  patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
})
const regra = (f: FontesBaseConhecimento) => montarBaseConhecimento(f).conteudo.despesas.regras.find((r) => r.chave === 'rendimento aplicacao')!

describe('Equivalência aprovada de par da taxonomia', () => {
  it('sem aprovação, o par fora do Plano de Contas fica em revisão (o gerador nunca decide a equivalência)', () => {
    const r = regra(base())
    expect(r.estado).toBe('necessita_revisao')
    expect(r.motivos).toEqual(['alvo_fora_da_taxonomia'])
  })
  it('com a equivalência aprovada, a regra vira ativa no par do Plano de Contas e a decisão original do usuário fica registrada', () => {
    const f = base({ equivalenciasAprovadas: [{ de: { categoria: 'Receitas', subcategoria: 'Financeira' }, para: { categoria: 'Receitas', subcategoria: 'Receitas Financeiras' } }] })
    const { conteudo } = montarBaseConhecimento(f)
    const r = conteudo.despesas.regras.find((x) => x.chave === 'rendimento aplicacao')!
    expect(r).toMatchObject({ estado: 'ativa', alvo: { categoria: 'Receitas', subcategoria: 'Receitas Financeiras' }, alvosOriginais: [{ categoria: 'Receitas', subcategoria: 'Financeira' }] })
    expect(conteudo.equivalencias).toEqual([{ dominio: 'despesas', de: { categoria: 'Receitas', subcategoria: 'Financeira' }, para: { categoria: 'Receitas', subcategoria: 'Receitas Financeiras' }, criterio: 'aprovada' }])
  })
  it('equivalência aprovada para um par que NÃO existe na taxonomia é ignorada (nunca cria categoria)', () => {
    const f = base({ equivalenciasAprovadas: [{ de: { categoria: 'Receitas', subcategoria: 'Financeira' }, para: { categoria: 'Receitas', subcategoria: 'Inexistente' } }] })
    expect(regra(f).estado).toBe('necessita_revisao')
  })
  it('par que já existe na taxonomia nunca é redirecionado (decisão anterior preservada)', () => {
    const f = base({ tabRegras: [{ palavraChave: 'rendimento aplicacao', categoria: 'Casa', subcategoria: 'Manutenção' }], equivalenciasAprovadas: [{ de: { categoria: 'Casa', subcategoria: 'Manutenção' }, para: { categoria: 'Receitas', subcategoria: 'Receitas Financeiras' } }] })
    expect(regra(f).alvo).toEqual({ categoria: 'Casa', subcategoria: 'Manutenção' })
  })
})
