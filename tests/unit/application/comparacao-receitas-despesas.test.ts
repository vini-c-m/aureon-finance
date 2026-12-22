import { describe, expect, it } from 'vitest'
import { compararReceitasEDespesas, DEFINICAO_DE_DESPESAS_DECIDIDA } from '../../../app/application/comparacao-receitas-despesas.js'
import type { DespesasIdentificadasIpc, ReceitasIdentificadasIpc } from '../../../app/application/ipc-contract.js'

const sv = { quantidade: 0, total: null }
const despesas = (o: Partial<DespesasIdentificadasIpc> = {}): DespesasIdentificadasIpc => ({
  situacao: 'disponivel',
  motivo: null,
  total: '100.00',
  parcelas: { despesaExplicita: { quantidade: 1, total: '100.00' }, compraFaturaC6: sv, compraFaturaItau: sv },
  foraDoSubtotal: { saidasExtratoSemTipo: sv, outrasSaidasSemProva: sv, parcelasFaturaCompetenciaNaoConfirmada: sv, estornos: sv, creditosFaturaAmbiguos: sv },
  naoContemplados: ['estornos-nao-abatidos'],
  cobertura: { comprasFaturaItauSemCompetencia: 0, comprasFaturaC6SemDecisao: 0, pagamentosCartaoSemVinculoComprovado: sv },
  ...o
})
const receitas = (o: Partial<ReceitasIdentificadasIpc> = {}): ReceitasIdentificadasIpc => ({
  grupos: [{ grupo: 'Dividendos', situacao: 'disponivel', motivo: null, total: '30.00', quantidade: 2, processamentoDesatualizado: false }],
  totalParcial: '30.00',
  gruposComValor: 1,
  gruposIndisponiveis: 0,
  tiposNaoContemplados: ['aluguel-acoes'],
  ...o
})

describe('compararReceitasEDespesas', () => {
  it('a definição de Despesas segue em aberto: sem decisão, a constante é falsa', () => {
    expect(DEFINICAO_DE_DESPESAS_DECIDIDA).toBe(false)
  })

  it('com valores nos dois lados continua SEM diferença: são parciais e a definição de Despesas está pendente', () => {
    const c = compararReceitasEDespesas(receitas(), despesas())
    expect(c.receitas).toMatchObject({ completude: 'parcial', total: '30.00' })
    expect(c.despesas).toMatchObject({ completude: 'parcial', total: '100.00' })
    expect(c.diferenca).toBeNull()
    expect(c.motivosSemDiferenca.map((m) => m.codigo)).toEqual(['receitas-nao-completas', 'despesas-nao-completas', 'definicao-de-despesas-pendente'])
  })

  it('mesmo com tudo "completo" a diferença continua nula enquanto a definição de Despesas não for decidida', () => {
    const c = compararReceitasEDespesas(receitas({ tiposNaoContemplados: [] }), despesas({ naoContemplados: [] }))
    expect(c.receitas.completude).toBe('completo')
    expect(c.despesas.completude).toBe('completo')
    expect(c.diferenca).toBeNull()
    expect(c.motivosSemDiferenca.map((m) => m.codigo)).toEqual(['definicao-de-despesas-pendente'])
  })

  it('receitas sem nenhum grupo com valor e despesas indisponíveis/sem movimentações: "indisponível", total null (nunca 0,00)', () => {
    const r = receitas({
      grupos: [{ grupo: 'Dividendos', situacao: 'ausencia-nao-confirmada', motivo: 'sem-extrato-vigente', total: null, quantidade: 0, processamentoDesatualizado: false }],
      totalParcial: null,
      gruposComValor: 0,
      gruposIndisponiveis: 1
    })
    for (const situacao of ['indisponivel', 'sem-movimentacoes'] as const) {
      const c = compararReceitasEDespesas(r, despesas({ situacao, total: null, motivo: situacao === 'indisponivel' ? 'vigencia-santander-nao-confirmada' : 'sem-movimentacoes-no-mes' }))
      expect(c.receitas).toMatchObject({ completude: 'indisponivel', total: null })
      expect(c.despesas).toMatchObject({ completude: 'indisponivel', total: null })
    }
  })

  it('ressalvas explicam a parcialidade: grupo com cobertura parcial, saídas sem natureza, compras de fatura sem competência', () => {
    const c = compararReceitasEDespesas(
      receitas({ grupos: [{ grupo: 'Dividendos', situacao: 'cobertura-parcial', motivo: 'cobertura-parcial-do-mes', total: '30.00', quantidade: 1, processamentoDesatualizado: false }] }),
      despesas({
        situacao: 'cobertura-parcial',
        motivo: 'processamento-pendente',
        foraDoSubtotal: { saidasExtratoSemTipo: { quantidade: 3, total: '50.00' }, outrasSaidasSemProva: sv, parcelasFaturaCompetenciaNaoConfirmada: sv, estornos: sv, creditosFaturaAmbiguos: sv },
        cobertura: { comprasFaturaItauSemCompetencia: 2, comprasFaturaC6SemDecisao: 0, pagamentosCartaoSemVinculoComprovado: sv }
      })
    )
    expect(c.receitas.ressalvas.map((x) => x.codigo)).toEqual(['grupo-Dividendos-cobertura-parcial', 'tipos-de-receita-nao-contemplados'])
    expect(c.despesas.ressalvas.map((x) => x.codigo)).toEqual(
      expect.arrayContaining(['situacao-processamento-pendente', 'saidas-sem-natureza-confirmada', 'compras-de-fatura-sem-competencia', 'tipos-de-despesa-nao-contemplados'])
    )
  })

  it('declara que proventos e receitas manuais NÃO estão nas Entradas e que o salário está', () => {
    const c = compararReceitasEDespesas(receitas(), despesas())
    expect(c.relacaoComEntradas.map((r) => [r.item, r.relacao])).toEqual([
      ['Salário identificado', 'contido-nas-entradas'],
      ['Dividendos e rendimentos de FIIs', 'fora-das-entradas'],
      ['Receitas cadastradas manualmente', 'fora-das-entradas']
    ])
  })
})
