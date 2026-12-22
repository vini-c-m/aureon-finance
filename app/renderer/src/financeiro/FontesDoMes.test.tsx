// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FontesDoMes } from './FontesDoMes'

describe('FontesDoMes', () => {
  it('declara fonte única e as ausentes, dizendo que não é zero', () => {
    render(<FontesDoMes fontes={{ noMes: ['C6 (conta)'], naBase: ['C6 (conta)', 'Santander (conta)'], ausentesNoMes: ['Santander (conta)'] }} />)
    const t = screen.getByTestId('fontes-do-mes')
    expect(t).toHaveTextContent('só de: C6 (conta)')
    expect(t).toHaveTextContent('Sem lançamentos neste mês: Santander (conta)')
    expect(t).toHaveTextContent('não representam o mês completo')
  })
  it('sem ausência (ou sem DTO) não renderiza nada', () => {
    const a = render(<FontesDoMes fontes={{ noMes: ['C6 (conta)'], naBase: ['C6 (conta)'], ausentesNoMes: [] }} />)
    expect(a.container).toBeEmptyDOMElement()
    const b = render(<FontesDoMes fontes={undefined} />)
    expect(b.container).toBeEmptyDOMElement()
  })
})
