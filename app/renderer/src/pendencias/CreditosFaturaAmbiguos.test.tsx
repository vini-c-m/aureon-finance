// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { CreditoFaturaAmbiguoIpc } from '../../../application/ipc-contract'
import { comporDecisoes, NIVEL_DA_FONTE } from '../home/useDecisoesPendentes'
import { montarRadar } from '../painel/radar'
import { CreditosFaturaAmbiguos } from './CreditosFaturaAmbiguos'

/** . Valores e estabelecimento sintéticos (o caso real é o do corpus; aqui só a forma). */
const credito = (o: Partial<CreditoFaturaAmbiguoIpc> = {}): CreditoFaturaAmbiguoIpc => ({
  id: 291, estabelecimento: 'LOJA SINTETICA BR', valor: '-55.90', data: '2025-12-29', instituicao: 'C6', cartao: { final4: '1234', portador: null },
  competencia: { ano: 2026, mes: 2 }, motivo: 'credito-fatura-sem-contrato', ...o
})
afterEach(cleanup)

describe('Créditos de fatura a decidir', () => {
  it('mostra estabelecimento, valor, data, cartão, competência efetiva e o motivo; não presume estorno', () => {
    render(<CreditosFaturaAmbiguos dados={{ estado: 'ok', abertos: [credito()] }} onNavigate={() => undefined} />)
    expect(screen.getByTestId('creditos-fatura-cabecalho').textContent).toBe('1 crédito de fatura precisa de decisão')
    const topo = screen.getByTestId('credito-fatura-291')
    expect(topo.textContent).toContain('LOJA SINTETICA BR')
    expect(topo.textContent).toMatch(/55,90/)
    expect(screen.getByTestId('credito-fatura-detalhe-291').textContent).toBe('29/12/2025 · C6 · cartão final 1234 · lido em fevereiro de 2026')
    const motivo = screen.getByTestId('credito-fatura-motivo-291').textContent!
    expect(motivo).toContain('não diz se este crédito na fatura é pagamento, estorno ou ajuste')
    expect(motivo).toContain('fica fora de Entradas e Saídas')
    expect(motivo).toContain('não presume que seja estorno')
    expect(screen.queryByRole('button', { name: /estorno/i })).toBeNull() // nenhuma resposta é oferecida aqui: a decisão é a classificação em Movimentações
  })

  it('"Ver movimentação" navega pelo mês efetivo e pela busca textual existentes', () => {
    const ir = vi.fn()
    render(<CreditosFaturaAmbiguos dados={{ estado: 'ok', abertos: [credito()] }} onNavigate={ir} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ver movimentação' }))
    expect(ir).toHaveBeenCalledWith('movimentacoes', { periodo: { ano: 2026, mes: 2 }, busca: 'LOJA SINTETICA BR' })
  })

  it('sem mês identificado ou sem cartão, declara isso e a busca segue sem período', () => {
    const ir = vi.fn()
    render(<CreditosFaturaAmbiguos dados={{ estado: 'ok', abertos: [credito({ competencia: null, cartao: null })] }} onNavigate={ir} />)
    expect(screen.getByTestId('credito-fatura-detalhe-291').textContent).toContain('cartão não informado na fatura · mês não identificado')
    fireEvent.click(screen.getByRole('button', { name: 'Ver movimentação' }))
    expect(ir).toHaveBeenCalledWith('movimentacoes', { busca: 'LOJA SINTETICA BR' })
  })

  it('plural e lista vazia; falha de leitura nunca vira "nenhuma pendência"', () => {
    const { rerender } = render(<CreditosFaturaAmbiguos dados={{ estado: 'ok', abertos: [credito(), credito({ id: 2 })] }} />)
    expect(screen.getByTestId('creditos-fatura-cabecalho').textContent).toBe('2 créditos de fatura precisam de decisão')
    rerender(<CreditosFaturaAmbiguos dados={{ estado: 'ok', abertos: [] }} />)
    expect(screen.queryByTestId('creditos-fatura')).toBeNull()
    rerender(<CreditosFaturaAmbiguos dados={{ estado: 'erro' }} />)
    expect(screen.getByTestId('creditos-fatura-erro').textContent).toContain('Isso não significa que não haja')
  })
})

describe('Créditos de fatura a decidir — contagem e Radar', () => {
  const fontes = (n: number) => ({ itens: 'erro' as const, santander: 'erro' as const, itau: 'erro' as const, c6: 'erro' as const, creditosFaturaAmbiguos: { estado: 'ok' as const, abertos: Array.from({ length: n }, (_, i) => credito({ id: i + 1 })) } })

  it('entra como "Precisa de você", uma vez só, na contagem oficial (selo e Home)', () => {
    expect(NIVEL_DA_FONTE.creditosFaturaAmbiguos).toBe('precisa-de-voce')
    const d = comporDecisoes({ ...fontes(1), itens: { necessitaDecisao: 0, grupos: [] } as never, santander: { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] } as never, itau: { estado: 'ok', filtroAtivo: false, grupos: [], semResolucao: [], correspondenciasOcr: [] } as never, c6: { estado: 'ok', pendentes: [], decisoesAtivas: [] } as never })
    expect(d.decisoes.map((x) => [x.fonte, x.quantidade, x.nivel])).toEqual([['creditosFaturaAmbiguos', 1, 'precisa-de-voce']])
    expect(d.total).toBe(1)
    expect(d.paraConferir).toBe(0)
    expect(d.incompleto).toBe(false)
  })

  it('fonte que não pôde ser lida marca a contagem como incompleta (nunca "Tudo certo")', () => {
    const d = comporDecisoes({ ...fontes(0), creditosFaturaAmbiguos: { estado: 'erro' }, itens: { necessitaDecisao: 0, grupos: [] } as never, santander: { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] } as never, itau: { estado: 'ok', filtroAtivo: false, grupos: [], semResolucao: [], correspondenciasOcr: [] } as never, c6: { estado: 'ok', pendentes: [], decisoesAtivas: [] } as never })
    expect(d.incompleto).toBe(true)
    expect(d.total).toBe(0)
  })

  it('Radar: o item "Sem direção confirmada" não repete o que a decisão já mostra; sem a decisão, ele continua', () => {
    const base = { itens: { necessitaDecisao: 0, grupos: [] } as never, santander: { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] } as never, itau: { estado: 'ok', filtroAtivo: false, grupos: [], semResolucao: [], correspondenciasOcr: [] } as never, c6: { estado: 'ok', pendentes: [], decisoesAtivas: [] } as never }
    const resumo = { fluxo: { ambiguosQuantidade: 1, ambiguosValor: '55.90' } } as never
    const P = { ano: 2026, mes: 2 }
    const com = montarRadar({ dominio: 'despesas', decisoes: comporDecisoes({ ...base, creditosFaturaAmbiguos: { estado: 'ok', abertos: [credito()] } }), periodo: P, resumo, mascarar: (t) => t })
    expect(com.itens.map((i) => i.id)).toEqual(['decisao-creditosFaturaAmbiguos'])
    const sem = montarRadar({ dominio: 'despesas', decisoes: comporDecisoes({ ...base }), periodo: P, resumo, mascarar: (t) => t })
    expect(sem.itens.map((i) => i.id)).toEqual(['ambiguos'])
  })
})
