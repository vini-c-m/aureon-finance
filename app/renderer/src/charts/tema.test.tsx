import { describe, expect, it } from 'vitest'
import { calcularEvolucaoMensal } from './tema'
import type { MovimentacaoIpc } from '../../../application/ipc-contract'

/**
 * Correção de consistência pós-Fase 2 — `calcularEvolucaoMensal` é compartilhada por Home e Movimentações; antes desta
 * correção usava `direcaoObservada` (sinal cru), então uma compra de fatura de cartão (valor
 * positivo) contava como "Entrada" no gráfico "Entradas × Saídas por mês" em AMBAS as telas.
 */

const BASE: Omit<MovimentacaoIpc, 'id' | 'data' | 'valor' | 'fluxoFinanceiro'> = {
  descricao: 'Item de teste',
  instituicao: null,
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  versao: 0,
  origem: null,
  direcaoObservada: 'entrada',
  apresentacaoAusente: null,
  competenciaEfetiva: null
}

function item(sobrescritas: Partial<MovimentacaoIpc>): MovimentacaoIpc {
  return { ...BASE, id: 1, data: '2026-03-10', valor: '0.00', fluxoFinanceiro: { tipo: 'saida' }, ...sobrescritas } as MovimentacaoIpc
}

describe('calcularEvolucaoMensal — contrato canônico (fluxoFinanceiro), nunca sinal cru (direcaoObservada)', () => {
  it('compra de fatura de cartão (direcaoObservada "entrada" por sinal cru, fluxoFinanceiro "saida") soma em Saídas, nunca em Entradas', () => {
    const compraFatura = item({
      id: 1,
      valor: '150.00',
      direcaoObservada: 'entrada', // sinal cru positivo — a armadilha que motivou a correção
      fluxoFinanceiro: { tipo: 'saida' } // canônico: compra confirmada
    })

    const [mes] = calcularEvolucaoMensal([compraFatura])
    expect(mes).toBeDefined()
    expect(mes!.saidasCentavos).toBe(15000)
    expect(mes!.entradasCentavos).toBe(0)
  })

  it('itens excluídos (PagamentoFatura/TransferenciaInterna/Estorno/Aporte/Resgate) nunca somam em Entradas nem Saídas', () => {
    const pagamentoFatura = item({ id: 2, valor: '-500.00', fluxoFinanceiro: { tipo: 'excluido', motivo: 'PagamentoFatura' } })
    const transferencia = item({ id: 3, valor: '200.00', fluxoFinanceiro: { tipo: 'excluido', motivo: 'TransferenciaInterna' } })

    const [mes] = calcularEvolucaoMensal([pagamentoFatura, transferencia])
    expect(mes).toBeUndefined() // nenhum item soma nada — o mês nem aparece no resultado
  })

  it('itens ambíguos (crédito de fatura sem contrato) nunca somam em Entradas nem Saídas', () => {
    const ambiguo = item({ id: 4, valor: '-80.00', fluxoFinanceiro: { tipo: 'ambiguo', motivo: 'credito-fatura-sem-contrato' } })

    expect(calcularEvolucaoMensal([ambiguo])).toEqual([])
  })

  it('entrada/saída canônicas continuam somando corretamente, com outros itens excluídos/ambíguos misturados no mesmo mês', () => {
    const entrada = item({ id: 5, data: '2026-03-05', valor: '1000.00', fluxoFinanceiro: { tipo: 'entrada' } })
    const saida = item({ id: 6, data: '2026-03-06', valor: '-300.00', fluxoFinanceiro: { tipo: 'saida' } })
    const excluido = item({ id: 7, data: '2026-03-07', valor: '-999.00', fluxoFinanceiro: { tipo: 'excluido', motivo: 'Estorno' } })

    const [mes] = calcularEvolucaoMensal([entrada, saida, excluido])
    expect(mes).toEqual({ rotulo: 'Mar/26', chave: '2026-03', ano: 2026, mes: 3, entradasCentavos: 100000, saidasCentavos: 30000 })
  })
})

describe('calcularEvolucaoMensal — competência EFETIVA ("competência Itaú por vencimento")', () => {
  it('compra Itaú com `competenciaEfetiva` entra no mês do VENCIMENTO, nunca no mês da data de compra exibida', () => {
    const compraItau = item({
      id: 8,
      data: '2026-02-07', // data da COMPRA exibida — nunca usada para o agrupamento quando há competência efetiva
      valor: '90.00',
      fluxoFinanceiro: { tipo: 'saida' },
      competenciaEfetiva: { ano: 2026, mes: 3 } // vencimento da fatura
    })
    const resultado = calcularEvolucaoMensal([compraItau])
    expect(resultado).toHaveLength(1)
    expect(resultado[0]).toEqual({ rotulo: 'Mar/26', chave: '2026-03', ano: 2026, mes: 3, entradasCentavos: 0, saidasCentavos: 9000 })
  })

  it('sem `competenciaEfetiva` (feature desligada ou item não elegível): comportamento atual, agrupa por `data`', () => {
    const semCompetencia = item({ id: 9, data: '2026-04-12', valor: '50.00', fluxoFinanceiro: { tipo: 'saida' }, competenciaEfetiva: null })
    const [mes] = calcularEvolucaoMensal([semCompetencia])
    expect(mes).toMatchObject({ ano: 2026, mes: 4 })
  })

  it('duas compras Itaú de meses diferentes (parcelas em faturas distintas) caem em baldes SEPARADOS pelo vencimento de cada uma', () => {
    const parcela1 = item({ id: 10, data: '2026-01-05', valor: '100.00', fluxoFinanceiro: { tipo: 'saida' }, competenciaEfetiva: { ano: 2026, mes: 2 } })
    const parcela2 = item({ id: 11, data: '2026-01-05', valor: '100.00', fluxoFinanceiro: { tipo: 'saida' }, competenciaEfetiva: { ano: 2026, mes: 3 } })
    const resultado = calcularEvolucaoMensal([parcela1, parcela2])
    expect(resultado.map((m) => `${m.ano}-${m.mes}`).sort()).toEqual(['2026-2', '2026-3'])
  })
})
