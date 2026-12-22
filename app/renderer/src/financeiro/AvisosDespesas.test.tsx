// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { DespesasIdentificadasIpc } from '../../../application/ipc-contract'
import { AvisosDespesas } from './AvisosDespesas'

const base = { situacao: 'disponivel', motivo: null, cobertura: { comprasFaturaItauSemCompetencia: 0 } } as unknown as DespesasIdentificadasIpc
afterEach(cleanup)

describe('AvisosDespesas: o bloco saiu, os avisos de leitura continuam', () => {
  it('sem nada a avisar, não aparece', () => {
    const { container } = render(<AvisosDespesas despesas={base} />)
    expect(container).toBeEmptyDOMElement()
  })
  it('compras Itaú sem mês, leitura que não fecha e falha C6 continuam declaradas', () => {
    render(<AvisosDespesas despesas={{ ...base, motivo: 'competencia-c6-nao-confirmada', cobertura: { ...base.cobertura, comprasFaturaItauSemCompetencia: 84 } }} coberturaItauFatura={{ estado: 'indeterminada', motivo: 'leitura-nao-confere' }} />)
    expect(screen.getByTestId('financeiro-aviso-itau-sem-competencia').textContent).toContain('84 compras da fatura Itaú estão sem mês definido')
    expect(screen.getByTestId('financeiro-aviso-itau-cobertura').textContent).toContain('não fecha')
    expect(screen.getByTestId('financeiro-aviso-c6').textContent).toContain('Não é zero')
  })
})
