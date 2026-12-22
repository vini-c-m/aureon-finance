// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DonutComposicao, PALETA_COMPOSICAO, COR_NEUTRA_COMPOSICAO, type ItemDonut } from './DonutComposicao'

const item = (rotulo: string, valor: string | null, percentual: number | null, extra: Partial<ItemDonut> = {}): ItemDonut => ({
  chave: rotulo, rotulo, valor, percentual, cor: PALETA_COMPOSICAO[0]!, arco: valor !== null && Number(valor) > 0, ...extra
})
const ids = { legenda: 'leg', centro: 'centro', item: (i: ItemDonut) => `item-${i.rotulo}` }
const normal = (t: string) => t
const oculto = () => '••••••'

describe('DonutComposicao — parte → todo, interativo e à prova de dados difíceis', () => {
  it('só itens com arco desenham fatia; os demais ficam na legenda, explicados, sem mentir graficamente', () => {
    const itens = [
      item('Moradia', '2800.00', 70),
      item('Saúde', '1200.00', 30),
      item('Estorno', '-50.00', -1.2, { arco: false, etiqueta: 'fora do gráfico' }),
      item('Sem categoria', null, null, { arco: false, etiqueta: 'Fora do subtotal categorizado', cor: COR_NEUTRA_COMPOSICAO })
    ]
    const { container } = render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '4000.00', detalhe: '2 categorias' }} mascarar={normal} testIds={ids} />)
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(2)
    expect(screen.getByTestId('leg').querySelectorAll('li')).toHaveLength(4)
    expect(screen.getByTestId('item-Estorno')).toHaveTextContent('fora do gráfico')
    expect(screen.getByTestId('item-Sem categoria')).toHaveTextContent('Fora do subtotal categorizado')
    expect(screen.getByTestId('item-Sem categoria')).toHaveTextContent(/^Sem categoria/)
  })

  it('o percentual recebido é exibido como veio (nunca recalculado), inclusive negativo e acima de 100', () => {
    const itens = [item('A', '10.00', 128.6), item('B', '5.00', 42.9), item('C', '-3.00', -114.3, { arco: false })]
    render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '12.00', detalhe: '' }} mascarar={normal} testIds={ids} />)
    expect(screen.getByTestId('item-A')).toHaveTextContent('128,6%')
    expect(screen.getByTestId('item-B')).toHaveTextContent('42,9%')
    expect(screen.getByTestId('item-C')).toHaveTextContent('-114,3%')
  })

  it('hover/foco destaca a categoria: o centro mostra nome, percentual e valor; sair restaura o total', async () => {
    const itens = [item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)]
    render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total categorizado', valor: '4000.00', detalhe: '2 categorias' }} mascarar={normal} testIds={ids} />)
    expect(screen.getByTestId('centro')).toHaveTextContent('Total categorizado')
    expect(screen.getByTestId('centro')).toHaveTextContent('R$ 4.000,00')
    await userEvent.hover(screen.getByTestId('item-Saúde'))
    expect(screen.getByTestId('centro')).toHaveTextContent('Saúde')
    expect(screen.getByTestId('centro')).toHaveTextContent('30,0%')
    expect(screen.getByTestId('centro')).toHaveTextContent('R$ 1.200,00')
    await userEvent.unhover(screen.getByTestId('item-Saúde'))
    expect(screen.getByTestId('centro')).toHaveTextContent('Total categorizado')
    // teclado: foco = destaque
    act(() => screen.getByTestId('item-Moradia').focus())
    expect(screen.getByTestId('centro')).toHaveTextContent('Moradia')
  })

  it('clique (na legenda ou na fatia) fixa a seleção e clicar de novo a remove; teclado (Enter/Espaço) também', async () => {
    const itens = [item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)]
    const { container } = render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '4000.00', detalhe: '' }} mascarar={normal} testIds={ids} />)
    const moradia = screen.getByTestId('item-Moradia')
    await userEvent.click(moradia)
    expect(moradia).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(moradia)
    expect(moradia).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(container.querySelectorAll('.donut__fatia')[1]!)
    expect(screen.getByTestId('item-Saúde')).toHaveAttribute('aria-pressed', 'true')
    act(() => screen.getByTestId('item-Moradia').focus())
    await userEvent.keyboard('{Enter}')
    expect(screen.getByTestId('item-Moradia')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('item-Saúde')).toHaveAttribute('aria-pressed', 'false')
    await userEvent.keyboard(' ')
    expect(screen.getByTestId('item-Moradia')).toHaveAttribute('aria-pressed', 'false')
  })

  it('seleção controlada: quem usa decide (ex.: filtro); o componente só avisa e reflete', async () => {
    const aoAlternar = vi.fn()
    const itens = [item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)]
    const { rerender } = render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '4000.00', detalhe: '' }} mascarar={normal} testIds={ids} fixa={null} aoAlternar={aoAlternar} />)
    await userEvent.click(screen.getByTestId('item-Saúde'))
    expect(aoAlternar).toHaveBeenCalledWith('Saúde')
    expect(screen.getByTestId('item-Saúde')).toHaveAttribute('aria-pressed', 'false') // ainda não mudou: quem controla decide
    rerender(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '4000.00', detalhe: '' }} mascarar={normal} testIds={ids} fixa="Saúde" aoAlternar={aoAlternar} />)
    expect(screen.getByTestId('item-Saúde')).toHaveAttribute('aria-pressed', 'true')
  })

  it('com valores ocultos nenhum valor entra no DOM (centro, legenda, aria-label, title); nome e percentual continuam', async () => {
    const itens = [item('Moradia', '2800.00', 70, { detalhe: '4 movs.' }), item('Saúde', '1200.00', 30)]
    const { container } = render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '4000.00', detalhe: '2 categorias' }} mascarar={oculto} testIds={ids} />)
    await userEvent.hover(screen.getByTestId('item-Moradia'))
    const html = container.innerHTML
    for (const v of ['2.800,00', '1.200,00', '4.000,00', '2800.00', '1200.00', '4000.00']) expect(html, `valor ${v} vazou`).not.toContain(v)
    expect(screen.getByTestId('item-Moradia')).toHaveAccessibleName(/Moradia, 70,0%/)
    expect(screen.getByTestId('item-Moradia').getAttribute('aria-label')).not.toMatch(/R\$/)
    expect(screen.getByTestId('centro')).toHaveTextContent('70,0%')
  })

  it('sem nenhum arco: anel tracejado e centro sem valor ("—"), nunca R$ 0,00', () => {
    const itens = [item('Sem categoria', null, null, { arco: false, etiqueta: 'Fora do subtotal categorizado' })]
    const { container } = render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total categorizado', valor: null, detalhe: 'sem saídas categorizadas' }} mascarar={normal} testIds={ids} />)
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(0)
    expect(container.querySelector('circle[stroke-dasharray="3 4"]')).not.toBeNull()
    expect(screen.getByTestId('centro')).toHaveTextContent('—')
    expect(screen.getByTestId('centro')).not.toHaveTextContent('R$')
  })

  it('muitas categorias e nomes longos: todas listadas, nome completo acessível, cores determinísticas', () => {
    const longo = 'Presentes e doações de fim de ano para toda a família e amigos próximos'
    const itens = Array.from({ length: 14 }, (_, i) => item(i === 13 ? longo : `Categoria ${i + 1}`, String(1000 - i * 50), 100 / 14, { cor: PALETA_COMPOSICAO[i % PALETA_COMPOSICAO.length]! }))
    const { container, rerender } = render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '9000.00', detalhe: '14 categorias' }} mascarar={normal} testIds={ids} />)
    expect(screen.getByTestId('leg').querySelectorAll('li')).toHaveLength(14)
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(14)
    expect(screen.getByTestId(`item-${longo}`).querySelector('.donut__nome')).toHaveAttribute('title', longo)
    const cores = [...container.querySelectorAll('.donut__fatia')].map((c) => c.getAttribute('stroke'))
    rerender(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '9000.00', detalhe: '14 categorias' }} mascarar={normal} testIds={ids} />)
    expect([...container.querySelectorAll('.donut__fatia')].map((c) => c.getAttribute('stroke'))).toEqual(cores)
    expect(PALETA_COMPOSICAO.length).toBeGreaterThanOrEqual(12)
  })
})
