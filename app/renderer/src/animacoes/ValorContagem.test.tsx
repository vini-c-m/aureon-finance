// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { formatarMoedaExibicao } from '../format'
import { ValorContagemInteiro, ValorContagemMoeda } from './ValorContagem'

/**
 * A precisão financeira vale mais que a animação: o texto REAL do DOM é sempre o valor final exato (centavos, sinal, pt-BR)
 * valores indisponíveis/mascarados/parciais nunca animam nem viram zero, e nenhum valor intermediário é o texto do elemento.
 */
const moeda = (decimal: string | null, opts: { animar?: boolean; texto?: string } = {}) => {
  const texto = opts.texto ?? (decimal === null ? '—' : formatarMoedaExibicao(decimal))
  render(<span data-testid="v"><ValorContagemMoeda decimal={decimal} texto={texto} animar={opts.animar} /></span>)
  return screen.getByTestId('v')
}

describe('ValorContagemMoeda — texto final exato', () => {
  it.each([
    ['1200.00', 'R$ 1.200,00'],
    ['1150.00', 'R$ 1.150,00'],
    ['0.05', 'R$ 0,05'],
    ['-50.50', '- R$ 50,50'], // sinal negativo preservado
    ['-1106.06', '- R$ 1.106,06'],
    ['123456789.99', 'R$ 123.456.789,99'], // valor grande
    ['9007199254740.99', 'R$ 9.007.199.254.740,99']
  ])('%s -> "%s" (texto do DOM, sem arredondar nem perder centavos)', (decimal, esperado) => {
    expect(moeda(decimal)).toHaveTextContent(esperado, { normalizeWhitespace: true })
    expect(screen.getByTestId('v').textContent).toBe(esperado)
  })

  // A expectativa anterior ("começa em R$ 0,00") era o próprio defeito relatado — um zero que não existe aparecendo durante o carregamento.
  it('o valor intermediário nunca é o texto do elemento; enquanto não há número desenhado, nada de R$ 0,00 (o CSS mostra o marcador de carregamento)', () => {
    const el = moeda('1200.00')
    expect(el.textContent).toBe('R$ 1.200,00')
    expect(el.querySelector('.valor-contagem')?.hasAttribute('data-contagem')).toBe(false)
    expect(el.innerHTML).not.toContain('R$ 0,00')
  })

  it('valor indisponível (null) nunca vira zero nem anima', () => {
    const el = moeda(null)
    expect(el.textContent).toBe('—')
    expect(el.querySelector('.valor-contagem')?.getAttribute('data-fase')).toBe('pronto')
    expect(el.querySelector('.valor-contagem')?.hasAttribute('data-contagem')).toBe(false)
  })

  it('valor parcial/carregando (animar=false) não anima', () => {
    const el = moeda('1200.00', { animar: false })
    expect(el.textContent).toBe('R$ 1.200,00')
    expect(el.querySelector('.valor-contagem')?.getAttribute('data-fase')).toBe('pronto')
  })

  it('valor mascarado (modo privacidade) permanece estático e nunca vaza o número', () => {
    const el = moeda('1200.00', { texto: '••••••' })
    expect(el.textContent).toBe('••••••')
    expect(el.querySelector('.valor-contagem')?.getAttribute('data-fase')).toBe('pronto')
    expect(el.querySelector('.valor-contagem')?.hasAttribute('data-contagem')).toBe(false)
  })

  it('valor zero legítimo ("0.00") não anima (nada a contar) e mostra R$ 0,00 — que aqui É zero informado', () => {
    const el = moeda('0.00')
    expect(el.textContent).toBe('R$ 0,00')
    expect(el.querySelector('.valor-contagem')?.getAttribute('data-fase')).toBe('pronto')
  })
})

describe('ValorContagemInteiro (patrimônio)', () => {
  it('preserva a parte inteira exata com separador de milhar', () => {
    render(<span data-testid="i"><ValorContagemInteiro inteiro="31.864" /></span>)
    expect(screen.getByTestId('i').textContent).toBe('31.864')
  })
})
