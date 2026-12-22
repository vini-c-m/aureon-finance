// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GraficoSerie, type CategoriaSerie, type SerieGrafico } from './GraficoSerie'

const categorias: CategoriaSerie[] = ['jan', 'fev', 'mar', 'abr', 'mai'].map((r) => ({ chave: r, rotulo: r }))
const A: SerieGrafico = { chave: 'A', nome: 'Série A', cor: '#009966', valores: [100, 200, null, null, 150] }
const base = {
  categorias,
  series: [A],
  dominio: [0, 200] as [number, number],
  formatarY: (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`,
  rotuloGrafico: 'Série de teste',
  testId: 'g',
  idPonto: (s: SerieGrafico, i: number) => `p-${s.chave}-${i}`,
  rotuloPonto: (s: SerieGrafico, i: number) => `${s.nome}, ${categorias[i]!.rotulo}: ${s.valores[i]}`
}

describe('GraficoSerie — área/linha que não mente sobre dado ausente', () => {
  it('a linha liga só pontos adjacentes e não atravessa o buraco; o ponto isolado continua visível', () => {
    const { container } = render(<GraficoSerie {...base} />)
    const curva = container.querySelector('.serie__area--A .recharts-area-curve')!
    expect(curva.getAttribute('d')!.match(/M/g)).toHaveLength(2) // [jan–fev] e [mai]
    expect(container.querySelectorAll('[data-testid^="p-A-"]')).toHaveLength(3)
  })

  it('ausente ≠ zero: nenhum marcador, nenhum rótulo e nenhum valor 0 para mar/abr', () => {
    const { container } = render(<GraficoSerie {...base} />)
    expect(screen.queryByTestId('p-A-2')).toBeNull()
    expect(screen.queryByTestId('p-A-3')).toBeNull()
    expect(container.querySelector('[aria-label*="mar"]')).toBeNull()
  })

  it('o eixo Y mostra os valores exatos do domínio (0, metade e máximo) — o gradiente não distorce a leitura', () => {
    const { container } = render(<GraficoSerie {...base} />)
    const ticks = [...container.querySelectorAll('.recharts-yAxis .recharts-cartesian-axis-tick-value')].map((t) => t.textContent!.replace(/ /g, ' '))
    expect(ticks).toEqual(['R$ 0,00', 'R$ 100,00', 'R$ 200,00'])
  })

  it('valores ocultos: sem eixo Y (nenhum número entra no DOM pelo eixo)', () => {
    const { container } = render(<GraficoSerie {...base} formatarY={null} />)
    expect(container.querySelector('.recharts-yAxis')).toBeNull()
    expect(container.textContent).not.toMatch(/\d/)
  })

  it('marcadores são botões focáveis: foco/blur e hover acionam o mesmo callback (alternativa por teclado)', async () => {
    const aoFocar = vi.fn()
    render(<GraficoSerie {...base} aoFocar={aoFocar} />)
    const p = screen.getByTestId('p-A-1')
    expect(p).toHaveAttribute('tabindex', '0')
    expect(p).toHaveAttribute('role', 'button')
    expect(p).toHaveAccessibleName('Série A, fev: 200')
    p.focus()
    expect(aoFocar).toHaveBeenLastCalledWith({ serie: 'A', indice: 1 })
    p.blur()
    expect(aoFocar).toHaveBeenLastCalledWith(null)
    await userEvent.hover(screen.getByTestId('p-A-0'))
    expect(aoFocar).toHaveBeenLastCalledWith({ serie: 'A', indice: 0 })
  })

  it('modo não interativo: marcadores só visuais (sem tabindex) e o gráfico é uma imagem rotulada', () => {
    const { container } = render(<GraficoSerie {...base} interativo={false} testId={undefined} />)
    expect(container.querySelectorAll('[tabindex]')).toHaveLength(0)
    expect(screen.getByRole('img', { name: 'Série de teste' })).toBeInTheDocument()
  })

  it('série de referência (benchmark) é tracejada, sem preenchimento; texto e destaque do ponto vêm de quem usa', () => {
    const { container } = render(
      <GraficoSerie
        {...base}
        interativo={false}
        series={[{ chave: 'R', nome: 'Ref', cor: '#6f7873', referencia: true, valores: [1, null, 2, null, null] }, { ...A, valores: [100, 120, 130, null, null] }]}
        textoPonto={(s, i) => (s.chave === 'A' && s.valores[i] !== null ? `${s.valores[i]}%` : null)}
        destaque={(s, i) => (s.chave === 'A' && i === 1 ? '#4ad496' : null)}
      />
    )
    expect(container.querySelector('.recharts-line-curve')!.getAttribute('stroke-dasharray')).toBe('4 3')
    expect(container.querySelector('.serie__area--R')).toBeNull() // referência não vira área
    expect(container.textContent).toContain('120%')
    expect(container.querySelector('circle[fill="#4ad496"]')).not.toBeNull()
  })

  it('nota de estado sob o rótulo do período (ex.: "sem documento"); nunca um ponto', () => {
    const cats = categorias.map((c, i) => (i === 2 ? { ...c, nota: 'sem documento' } : c))
    const { container } = render(<GraficoSerie {...base} categorias={cats} />)
    expect(container.textContent).toContain('sem documento')
  })

  it('movimento reduzido remove a classe da entrada animada', () => {
    const { container, rerender } = render(<GraficoSerie {...base} reduzido />)
    expect(container.querySelector('.serie--entrada')).toBeNull()
    rerender(<GraficoSerie {...base} reduzido={false} />)
    expect(container.querySelector('.serie--entrada')).not.toBeNull()
  })
})
