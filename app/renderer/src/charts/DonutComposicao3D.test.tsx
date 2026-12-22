// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { computePieSegments } from 'ddd-charts'

/**
 * O anel 3D é só uma nova representação: o adaptador entrega ao 3D exatamente os arcos que o 2D desenharia (mesma ordem, mesmos
 * valores), liga hover/clique/seleção ao MESMO estado (centro, legenda, filtro) e cai para o 2D se o WebGL faltar ou falhar.
 * O Donut3D real (three.js) é substituído por um duplo que registra as props; a renderização real é coberta no E2E com Electron.
 */
const estado = vi.hoisted(() => ({ webgl: true, props: [] as Record<string, unknown>[] }))
vi.mock('./webgl3d', () => ({ webglDisponivel: () => estado.webgl, _reiniciarDeteccaoWebgl: () => undefined }))
vi.mock('./Donut3D', () => ({
  default: (p: Record<string, unknown>) => {
    estado.props.push(p)
    return <div data-testid="donut-3d-duplo" />
  }
}))
import { DonutComposicao, PALETA_COMPOSICAO, type ItemDonut } from './DonutComposicao'

const item = (rotulo: string, valor: string | null, percentual: number | null, extra: Partial<ItemDonut> = {}): ItemDonut => ({
  chave: rotulo, rotulo, valor, percentual, cor: PALETA_COMPOSICAO[estado.props.length % 3]!, arco: valor !== null && Number(valor) > 0, ...extra
})
const ids = { legenda: 'leg', centro: 'centro', item: (i: ItemDonut) => `item-${i.rotulo}` }
const ultimas = () => estado.props.at(-1) as { arcos: { chave: string; cor: string; valor: number }[]; foco: string | null; aoPassar: (c: string | null) => void; aoClicar: (c: string) => void; aoFalhar: () => void }
const montar = (itens: ItemDonut[], extra: Partial<Parameters<typeof DonutComposicao>[0]> = {}) =>
  render(<DonutComposicao itens={itens} centroPadrao={{ rotulo: 'Total', valor: '4000.00', detalhe: '3 categorias' }} mascarar={(t) => t} testIds={ids} modo3d {...extra} />)

beforeEach(() => { estado.webgl = true; estado.props.length = 0 })

describe('DonutComposicao — adaptador 3D', () => {
  it('entrega ao 3D só os arcos positivos, na ordem, com os mesmos valores e cores; negativos, zerados e sem valor ficam só na legenda', async () => {
    const itens = [item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30), item('Estorno', '-50.00', -1.2, { arco: false }), item('Zero', '0.00', 0, { arco: false }), item('Sem valor', null, null, { arco: false })]
    const { container } = montar(itens)
    await screen.findByTestId('donut-3d-duplo')
    expect(container.querySelector('.donut__grafico')?.getAttribute('data-modo')).toBe('3d')
    expect(ultimas().arcos.map((a) => [a.chave, a.valor])).toEqual([['Moradia', 2800], ['Saúde', 1200]])
    expect(ultimas().arcos.map((a) => a.cor)).toEqual(itens.filter((i) => i.arco).map((i) => i.cor)) // paleta semântica existente, intacta
    expect(screen.getByTestId('leg').querySelectorAll('li')).toHaveLength(5) // legenda completa, como antes
    expect(screen.getByTestId('item-Estorno')).toBeInTheDocument()
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(0) // 3D no lugar do anel 2D
  })

  it('equivalência numérica: a fração de cada fatia no 3D (computePieSegments do ddd-charts) é a mesma do arco 2D (valor/soma)', async () => {
    const conjuntos = [['2800.00', '1200.00'], ['185.50', '39.90'], ['1.00', '1.00', '1.00'], ['0.01', '99999.99'], ['10.10', '20.20', '30.30', '40.40', '5.05', '1.01', '0.07']]
    for (const valores of conjuntos) {
      const itens = valores.map((v, i) => item(`C${i}`, v, 0))
      const soma = valores.reduce((s, v) => s + Number(v), 0)
      const segmentos = computePieSegments(itens.map((i) => ({ value: Number(i.valor) })), { padAngle: 0 })
      segmentos.forEach((seg, i) => expect(seg.fraction).toBeCloseTo(Number(valores[i]) / soma, 12))
      expect(segmentos.reduce((s, x) => s + x.fraction, 0)).toBeCloseTo(1, 12)
    }
  })

  it('ho mostra no centro o mesmo conteúdo que o hover no 2D (nome, percentual PRONTO, valor); sair restaura o total', async () => {
    montar([item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)], { centroPadrao: { rotulo: 'Total categorizado', valor: '4000.00', detalhe: '2 categorias' } })
    await screen.findByTestId('donut-3d-duplo')
    act(() => ultimas().aoPassar('Saúde'))
    expect(screen.getByTestId('centro')).toHaveTextContent('Saúde')
    expect(screen.getByTestId('centro')).toHaveTextContent('30,0%') // percentual recebido, nunca recalculado pelo 3D
    expect(screen.getByTestId('centro')).toHaveTextContent('R$ 1.200,00')
    expect(ultimas().foco).toBe('Saúde')
    act(() => ultimas().aoPassar(null))
    expect(screen.getByTestId('centro')).toHaveTextContent('Total categorizado')
    expect(ultimas().foco).toBeNull()
  })

  it('legenda e fatias sincronizadas: hover na legenda vira foco do 3D; clique alterna a MESMA seleção da legenda', async () => {
    const aoAlternar = vi.fn()
    montar([item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)], { fixa: null, aoAlternar })
    await screen.findByTestId('donut-3d-duplo')
    await userEvent.hover(screen.getByTestId('item-Moradia'))
    expect(ultimas().foco).toBe('Moradia')
    await userEvent.unhover(screen.getByTestId('item-Moradia'))
    act(() => ultimas().aoClicar('Saúde')) // clique
    expect(aoAlternar).toHaveBeenCalledWith('Saúde')
    fireEvent.click(screen.getByTestId('item-Moradia')) // clique na legenda → mesmo callback
    expect(aoAlternar).toHaveBeenLastCalledWith('Moradia')
  })

  it('seleção controlada (filtro) vira o foco do 3D mesmo sem hover', async () => {
    montar([item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)], { fixa: 'Saúde', aoAlternar: () => undefined })
    await screen.findByTestId('donut-3d-duplo')
    expect(ultimas().foco).toBe('Saúde')
    expect(screen.getByTestId('item-Saúde')).toHaveAttribute('aria-pressed', 'true')
  })

  it('percentual acima de 100 ou negativo continua sendo exibido como veio (o 3D não recalcula)', async () => {
    montar([item('A', '10.00', 128.6), item('B', '5.00', 42.9)])
    await screen.findByTestId('donut-3d-duplo')
    expect(screen.getByTestId('item-A')).toHaveTextContent('128,6%')
    expect(screen.getByTestId('item-B')).toHaveTextContent('42,9%')
  })

  it('muitas categorias: todas as fatias positivas vão ao 3D em ordem e a legenda lista todas', async () => {
    const itens = Array.from({ length: 14 }, (_, i) => item(`Cat ${i + 1}`, String(100 - i * 5) + '.00', null))
    const { container } = montar(itens)
    await screen.findByTestId('donut-3d-duplo')
    expect(ultimas().arcos).toHaveLength(14)
    expect(ultimas().arcos.map((a) => a.chave)).toEqual(itens.map((i) => i.chave))
    expect(container.querySelectorAll('.donut__leg li')).toHaveLength(14)
  })
})

describe('DonutComposicao — fallback 2D e casos sem arco', () => {
  it('sem WebGL2 usa o anel 2D, com todas as fatias e interações originais', () => {
    estado.webgl = false
    const { container } = montar([item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)])
    expect(container.querySelector('.donut__grafico')?.getAttribute('data-modo')).toBe('2d')
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(2)
    expect(screen.queryByTestId('donut-3d-duplo')).toBeNull()
  })

  it('falha do 3D em tempo de execução (contexto perdido) troca para o 2D sem perder legenda, centro nem seleção', async () => {
    const aoAlternar = vi.fn()
    const { container } = montar([item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)], { fixa: 'Saúde', aoAlternar })
    await screen.findByTestId('donut-3d-duplo')
    act(() => ultimas().aoFalhar())
    expect(container.querySelector('.donut__grafico')?.getAttribute('data-modo')).toBe('2d')
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(2)
    fireEvent.click(container.querySelectorAll('.donut__fatia')[0]!)
    expect(aoAlternar).toHaveBeenCalledWith('Moradia')
    expect(screen.getByTestId('item-Saúde')).toHaveAttribute('aria-pressed', 'true')
  })

  it('sem nenhum arco (vazio, só negativos ou indisponíveis) nunca inventa fatia: mantém o 2D tracejado, mesmo com modo3d', () => {
    const { container } = montar([item('Estorno', '-50.00', -100, { arco: false }), item('Sem valor', null, null, { arco: false })])
    expect(container.querySelector('.donut__grafico')?.getAttribute('data-modo')).toBe('2d')
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(0)
    expect(container.querySelector('circle[stroke-dasharray="3 4"]')).not.toBeNull()
    expect(screen.queryByTestId('donut-3d-duplo')).toBeNull()
  })

  it('modo3d desligado (padrão) mantém exatamente o anel 2D', () => {
    const { container } = render(<DonutComposicao itens={[item('A', '10.00', 100)]} centroPadrao={{ rotulo: 'Total', valor: '10.00', detalhe: '' }} mascarar={(t) => t} testIds={ids} />)
    expect(container.querySelector('.donut__grafico')?.getAttribute('data-modo')).toBe('2d')
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(1)
  })

  it('valores mascarados (privacidade): nenhum valor monetário no DOM nem nas props entregues ao 3D além do número bruto interno (sem texto)', async () => {
    const { container } = montar([item('Moradia', '2800.00', 70), item('Saúde', '1200.00', 30)], { mascarar: () => '••••••' })
    await screen.findByTestId('donut-3d-duplo')
    expect(container.textContent).not.toMatch(/2\.800|1\.200/)
    expect(JSON.stringify(ultimas().arcos)).not.toMatch(/R\$/)
  })
})
