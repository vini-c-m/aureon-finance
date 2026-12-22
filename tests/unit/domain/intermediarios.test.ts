import { describe, expect, it } from 'vitest'
import { ehIntermediario } from '../../../app/domain/intermediarios.js'
import { derivarPadrao } from '../../../app/domain/aprendizado-classificacao-transacao.js'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../../app/domain/base-conhecimento.js'

const fontes = (historico: FontesBaseConhecimento['despesas']['historico']): FontesBaseConhecimento => ({
  despesas: {
    planoDeContas: [{ categoria: 'Casa', subcategoria: 'Manutenção' }, { categoria: 'Despesas Diversas', subcategoria: 'Outras Despesas' }],
    tabRegras: [], historico, regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: []
  },
  patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
})

describe('Intermediários e marketplaces', () => {
  it('reconhece plataforma pelo início do texto, ignorando índice de cartão e data de compra', () => {
    for (const t of ['MERCADOLIVRE*2PRODUTOS', 'SHOPEE *LOJA', 'MLP*ALGO', 'AMAZONMKTPLC*X', '3 15/10 MERCADO*18PRODUTOS', '15/10 PAG*LOJA', 'ZIG*BAR']) expect(ehIntermediario(t)).toBe(true)
  })
  it('não reconhece comerciante comum nem texto que só contém a palavra no meio; Amazon Prime (assinatura) não é marketplace', () => {
    for (const t of ['DROGARIA CENTRAL', 'LOJA DO MERCADO CENTRAL', 'AMAZONPRIME', 'AMAZON PRIME BR', 'PADARIA SHOPEE']) expect(ehIntermediario(t)).toBe(false)
  })
  it('aprendizado: compra em intermediário é N2 (candidata na 1ª decisão), não N1; comerciante comum segue N1', () => {
    const base = { origemTipo: 'lancamento-fatura-santander', complemento: null, fluxoSemTipo: { tipo: 'saida' as const } }
    expect(derivarPadrao({ ...base, descricao: 'MERCADOLIVRE*CASA' })).toMatchObject({ elegivel: true, nivel: 'N2' })
    expect(derivarPadrao({ ...base, descricao: 'PADARIA PAO QUENTE' })).toMatchObject({ elegivel: true, nivel: 'N1' })
  })
  it('base: regra só do histórico de intermediário fica preservada em revisão, mesmo com várias compras independentes', () => {
    const h = ['a', 'b', 'c'].map((a) => ({ palavraChave: 'MERCADOLIVRE*CASA', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' as const, ancora: a }))
    const r = montarBaseConhecimento(fontes(h)).conteudo.despesas.regras.find((x) => x.chave === 'mercadolivre*casa')!
    expect(r.estado).toBe('necessita_revisao')
    expect(r.motivos).toEqual(['intermediario'])
    expect(r.alvo).toEqual({ categoria: 'Casa', subcategoria: 'Manutenção' }) // decisão do usuário preservada
  })
  it('base: comerciante comum com 3 compras independentes continua ativo', () => {
    const h = ['a', 'b', 'c'].map((a) => ({ palavraChave: 'CASA DAS TINTAS', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' as const, ancora: a }))
    expect(montarBaseConhecimento(fontes(h)).conteudo.despesas.regras.find((x) => x.chave === 'casa das tintas')!.estado).toBe('ativa')
  })
  it('base: a explícita (TabRegras) do mesmo intermediário NÃO é rebaixada', () => {
    const f = fontes([])
    f.despesas.tabRegras = [{ palavraChave: 'mercadolivre*casa', categoria: 'Casa', subcategoria: 'Manutenção' }]
    expect(montarBaseConhecimento(f).conteudo.despesas.regras[0]!.estado).toBe('ativa')
  })
})
