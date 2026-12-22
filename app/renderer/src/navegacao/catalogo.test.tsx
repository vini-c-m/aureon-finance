import { describe, expect, it } from 'vitest'
import { CATALOGO_NAVEGACAO, pesquisarDestinos } from './catalogo'
import { EXPERIENCES } from '../experiences'

describe('catálogo de navegação e busca local', () => {
  it('deriva os onze destinos existentes + o Calendário de gastos, sem comandos nem duplicação', () => {
    expect(CATALOGO_NAVEGACAO).toHaveLength(12)
    expect(new Set(CATALOGO_NAVEGACAO.map((o) => o.chave)).size).toBe(12)
    expect([...new Set(CATALOGO_NAVEGACAO.map((o) => o.id))].sort()).toEqual(EXPERIENCES.map((e) => e.id).sort())
    expect(CATALOGO_NAVEGACAO.map((o) => `${o.modulo} › ${o.nome}`)).toEqual([
      'Início › Visão geral', 'Documentos › Documentos', 'Despesas › Resumo do mês', 'Despesas › Movimentações',
      'Patrimônio › Visão geral', 'Patrimônio › Carteira', 'Patrimônio › Rentabilidade', 'Patrimônio › Proventos e resultado',
      'Patrimônio › Fluxo de Renda', 'Pendências › Pendências', 'Configurações › Configurações', 'Despesas › Calendário de gastos'
    ])
    expect(CATALOGO_NAVEGACAO.at(-1)).toMatchObject({ id: 'financeiro', alvo: 'calendario-gastos' })
    expect(pesquisarDestinos('calendario')[0]?.nome).toBe('Calendário de gastos')
  })
  it('mostra tudo na busca vazia e ignora caixa, acentos e espaços', () => {
    expect(pesquisarDestinos('  ')).toEqual(CATALOGO_NAVEGACAO)
    expect(pesquisarDestinos('  PATRIMONIO   VISAO  ')).toEqual(pesquisarDestinos('patrimônio visão'))
    expect(pesquisarDestinos('TRANSACOES')[0]?.id).toBe('movimentacoes')
  })
  it.each([
    ['home', 'home'], ['importar', 'adicionar-documentos'], ['receitas', 'financeiro'], ['despesas', 'financeiro'],
    ['a classificar', 'movimentacoes'], ['evolução patrimonial', 'patrimonio'], ['posições', 'patrimonio-carteira'],
    ['ganho sobre custo', 'performance'], ['resultado realizado', 'patrimonio-proventos'], ['renda anual', 'patrimonio-fluxo-renda'],
    ['decisões', 'pendencias'], ['preferências', 'configuracoes']
  ])('%s encontra %s', (texto, id) => expect(pesquisarDestinos(texto)[0]?.id).toBe(id))
  it('exige todos os termos, prioriza nome e mantém desempate estável', () => {
    expect(pesquisarDestinos('renda patrimonio').map((o) => o.id)).toContain('patrimonio-fluxo-renda')
    expect(pesquisarDestinos('visao geral').map((o) => o.id)).toEqual(['home', 'patrimonio'])
    expect(pesquisarDestinos('patrimônio')[0]?.id).toBe('patrimonio')
    expect(pesquisarDestinos('algo inexistente')).toEqual([])
    expect(pesquisarDestinos('.*')).toEqual([])
  })
})
