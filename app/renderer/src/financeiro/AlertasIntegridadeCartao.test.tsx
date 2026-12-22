// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { AlertasIntegridadeCartao } from './AlertasIntegridadeCartao'
import type { IntegridadeCartaoMensalIpc } from '../../../application/ipc-contract'

const montar = (integridade: IntegridadeCartaoMensalIpc | undefined, onAbrir = vi.fn()) => {
  render(<AlertasIntegridadeCartao integridade={integridade} testId="alerta" onAbrirPendencias={onAbrir} />)
  return onAbrir
}

describe('AlertasIntegridadeCartao', () => {
  it('sem alertas (ou sem o dado): não renderiza', () => {
    const { container } = render(<AlertasIntegridadeCartao integridade={{ estado: 'ok', alertas: [] }} testId="alerta" onAbrirPendencias={() => {}} />)
    expect(container).toBeEmptyDOMElement()
    const { container: c2 } = render(<AlertasIntegridadeCartao integridade={undefined} testId="alerta2" onAbrirPendencias={() => {}} />)
    expect(c2).toBeEmptyDOMElement()
  })

  it('falha de leitura aparece como erro, nunca como "sem alertas"', () => {
    montar({ estado: 'erro' })
    const el = screen.getByTestId('alerta')
    expect(el).toHaveAttribute('data-estado', 'erro')
    expect(el).toHaveTextContent('Isso não significa que esteja tudo certo')
  })

  it('cada alerta explica o problema em linguagem simples, declara que os totais não mudam e leva a Pendências', () => {
    const abrir = montar({
      estado: 'ok',
      alertas: [
        { tipo: 'possivel-dupla-contagem', quantidade: 2, valor: '300.00' },
        { tipo: 'pagamento-sem-vinculo-confirmado', quantidade: 1 },
        { tipo: 'correspondencia-ambigua', quantidade: 1 },
        { tipo: 'fatura-sem-pagamento-vinculado', quantidade: 3 },
        { tipo: 'vinculo-requer-revisao', quantidade: 1 }
      ]
    })
    const el = screen.getByTestId('alerta')
    expect(el).toHaveTextContent('Entradas, Saídas e Resultado não são alterados')
    expect(screen.getByTestId('alerta-possivel-dupla-contagem')).toHaveTextContent('2 saídas do extrato têm o mesmo valor do total de uma fatura')
    expect(screen.getByTestId('alerta-possivel-dupla-contagem')).toHaveTextContent('Os totais não foram alterados')
    expect(screen.getByTestId('alerta-pagamento-sem-vinculo-confirmado')).toHaveTextContent('Valor igual não prova que é a mesma fatura')
    expect(screen.getByTestId('alerta-correspondencia-ambigua')).toHaveTextContent('mais de uma fatura possível')
    expect(screen.getByTestId('alerta-vinculo-requer-revisao')).toHaveTextContent('Revise a decisão')
    // Ausência de comprovação ≠ inadimplência.
    expect(screen.getByTestId('alerta-fatura-sem-pagamento-vinculado')).toHaveTextContent('não significa que a fatura esteja em atraso ou não paga')
    fireEvent.click(screen.getByTestId('alerta-abrir'))
    expect(abrir).toHaveBeenCalledTimes(1)
  })

  it('singular e plural', () => {
    montar({ estado: 'ok', alertas: [{ tipo: 'pagamento-sem-vinculo-confirmado', quantidade: 1 }] })
    expect(screen.getByTestId('alerta-pagamento-sem-vinculo-confirmado')).toHaveTextContent('1 pagamento de cartão ainda não tem fatura confirmada')
  })
})

describe('O valor do alerta aparece como dinheiro e respeita "Ocultar valores"', () => {
  const integridade: IntegridadeCartaoMensalIpc = { estado: 'ok', alertas: [{ tipo: 'pagamento-sem-vinculo-confirmado', quantidade: 6, valor: '53344.45' }] }
  it('formata em reais (nunca o decimal cru)', () => {
    localStorage.removeItem('aureon:ocultarValores')
    montar(integridade)
    const el = screen.getByTestId('alerta-pagamento-sem-vinculo-confirmado')
    expect(el).toHaveTextContent('(R$ 53.344,45 no total)')
    expect(el.textContent).not.toContain('53344.45')
  })
})

describe('"Ocultar valores" vale também para o alerta', () => {
  it('com a preferência ligada, o valor é mascarado', () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    montar({ estado: 'ok', alertas: [{ tipo: 'fatura-sem-pagamento-vinculado', quantidade: 5, valor: '57498.92' }] })
    const el = screen.getByTestId('alerta-fatura-sem-pagamento-vinculado')
    expect(el.textContent).not.toMatch(/57\.?498/)
    expect(el).toHaveTextContent('••••••')
    localStorage.removeItem('aureon:ocultarValores')
  })
})
