// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { BarrasMes } from './BarrasMes'

const itens = [
  { competencia: '2026-01', valor: '1000.00' },
  { competencia: '2026-02', valor: '-500.00' },
  { competencia: '2026-03', valor: '250.00' }
]
const rotulo = (c: string) => `m${c.slice(-2)}/26`
const montar = (over: Partial<Parameters<typeof BarrasMes>[0]> = {}) =>
  render(
    <BarrasMes itens={itens} selecionada="2026-03" negativo rotuloValor={(v) => `R$ ${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`} tituloValor={(v) => `título ${v}`} rotuloCompetencia={rotulo} {...over} />
  )

describe('BarrasMes (Performance) — mesmo conteúdo no fallback 2D (sem WebGL)', () => {
  it('altura = |valor| / maior |valor| × 40 px (mín. 3 px); barra negativa só muda o estilo, não o sinal da altura', () => {
    const { container } = montar()
    const alturas = [...container.querySelectorAll<HTMLElement>('.b')].map((b) => b.style.height)
    expect(alturas).toEqual(['40px', '20px', '10px'])
    expect([...container.querySelectorAll('.b')].map((b) => b.className)).toEqual(['b', 'b neg', 'b sel'])
  })

  it('rótulo do valor, title e competência são do HTML; o modo é 2D sem WebGL', () => {
    const { container } = montar()
    expect(container.querySelector('.performance__meses')).toHaveAttribute('data-modo', '2d')
    expect([...container.querySelectorAll('.vv')].map((v) => v.textContent)).toEqual(['R$ 1.000', 'R$ -500', 'R$ 250'])
    expect([...container.querySelectorAll('.vv')].map((v) => v.getAttribute('title'))).toEqual(['título 1000.00', 'título -500.00', 'título 250.00'])
    expect([...container.querySelectorAll('.performance__meses-r span')].map((s) => s.textContent)).toEqual(['m01/26', 'm02/26', 'm03/26'])
    expect(container.querySelector('.performance__meses-r .sel')?.textContent).toBe('m03/26')
  })

  it('valor muito pequeno ainda ganha 3 px (nunca some, nunca vira zero)', () => {
    const { container } = montar({ itens: [{ competencia: '2026-01', valor: '100000.00' }, { competencia: '2026-02', valor: '1.00' }], negativo: false })
    expect([...container.querySelectorAll<HTMLElement>('.b')].map((b) => b.style.height)).toEqual(['40px', '3px'])
  })
})
