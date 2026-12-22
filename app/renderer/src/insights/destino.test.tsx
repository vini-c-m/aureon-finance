// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DespesasProvider, useDespesas } from '../despesas/DespesasContexto'
import { PatrimonioProvider, usePatrimonio } from '../patrimonio/PatrimonioContexto'
import { definirOrigemInsight, focarAlvo, limparOrigemInsight, useIrParaInsight } from './destino'
import { VoltarInsight } from './VoltarInsight'
import type { DestinoInsight } from './tipos'

const P = { ano: 2026, mes: 10 }
const origem = { tela: 'home' as const, periodo: P, rotulo: 'Home · Outubro de 2026' }

function Sonda({ destino, navegar }: { destino: DestinoInsight; navegar: (...a: unknown[]) => void }) {
  const ir = useIrParaInsight(navegar as never, origem)
  const d = useDespesas()
  const p = usePatrimonio()
  return (
    <>
      <button type="button" onClick={() => ir(destino)}>ir</button>
      <output data-testid="estado">{JSON.stringify({ sub: d?.subPedida, cat: d?.categoriaFixada, gaveta: d?.gaveta, pedido: p?.pedidoCarteira, catPat: p?.categoriaFixada, gavetaPat: p?.gaveta })}</output>
      <VoltarInsight navegar={navegar as never} />
    </>
  )
}

function montar(destino: DestinoInsight) {
  const navegar = vi.fn()
  window.aureon = { financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [], c6MesesIndeterminados: false }) }, patrimonio: { mesesDisponiveis: vi.fn().mockResolvedValue([]) }, rendasRecebidas: { periodosDisponiveis: vi.fn().mockResolvedValue(null) }, resultadoRealizado: { periodosDisponiveis: vi.fn().mockResolvedValue({ vigente: false, periodos: [] }) } } as never
  render(
    <PatrimonioProvider ativo={false} mes={null} setMes={vi.fn()} navegar={navegar}>
      <DespesasProvider ativo={false} mes={null} setMes={vi.fn()} navegar={navegar}>
        <Sonda destino={destino} navegar={navegar} />
      </DespesasProvider>
    </PatrimonioProvider>
  )
  return navegar
}
const estado = () => JSON.parse(screen.getByTestId('estado').textContent!) as Record<string, unknown>

beforeEach(() => limparOrigemInsight())
afterEach(() => limparOrigemInsight())

describe('navegação contextual dos Insights — mesma tela, mesmo mês e mesmo recorte do dado', () => {
  it('Movimentações: leva o mês, a categoria, a busca e a sub-aba pelos mesmos caminhos de hoje', () => {
    const navegar = montar({ tela: 'movimentacoes', periodo: P, categoria: 'Moradia', busca: 'ALUGUEL', sub: 'sem-finalidade' })
    fireEvent.click(screen.getByText('ir'))
    expect(navegar).toHaveBeenCalledWith('movimentacoes', { periodo: P, categoria: 'Moradia', busca: 'ALUGUEL' })
    expect(estado().sub).toBe('sem-finalidade')
  })

  it('Resumo de Despesas: fixa a categoria e pede a gaveta de cartões', () => {
    const navegar = montar({ tela: 'financeiro', periodo: P, categoriaFixada: 'Moradia', gaveta: 'cartoes' })
    fireEvent.click(screen.getByText('ir'))
    expect(navegar).toHaveBeenCalledWith('financeiro', { periodo: P })
    expect(estado()).toMatchObject({ cat: 'Moradia', gaveta: 'cartoes' })
  })

  it('Patrimônio: categoria fixada na composição, gaveta de classificação e pedido de Carteira', () => {
    let navegar = montar({ tela: 'patrimonio', periodo: P, categoriaFixada: 'Renda Fixa', gaveta: 'semclass' })
    fireEvent.click(screen.getByText('ir'))
    expect(navegar).toHaveBeenCalledWith('patrimonio', { periodo: P })
    expect(estado()).toMatchObject({ catPat: 'Renda Fixa', gavetaPat: 'semclass' })
    document.body.innerHTML = ''
    navegar = montar({ tela: 'patrimonio-carteira', periodo: P, categoria: 'Renda Fixa' })
    fireEvent.click(screen.getByText('ir'))
    expect(navegar).toHaveBeenCalledWith('patrimonio-carteira', { periodo: P })
    expect(estado().pedido).toEqual({ categoria: 'Renda Fixa', fonte: null })
  })

  it('Proventos, Rentabilidade e Pendências navegam com o mês (Pendências, sem mês)', () => {
    let navegar = montar({ tela: 'patrimonio-proventos', periodo: P })
    fireEvent.click(screen.getByText('ir'))
    expect(navegar).toHaveBeenCalledWith('patrimonio-proventos', { periodo: P })
    document.body.innerHTML = ''
    navegar = montar({ tela: 'performance', periodo: P })
    fireEvent.click(screen.getByText('ir'))
    expect(navegar).toHaveBeenCalledWith('performance', { periodo: P })
    document.body.innerHTML = ''
    navegar = montar({ tela: 'pendencias' })
    fireEvent.click(screen.getByText('ir'))
    expect(navegar).toHaveBeenCalledWith('pendencias')
  })

  it('depois do clique mostra "← Voltar" com a origem; voltar leva ao mesmo mês e some; navegação comum também o limpa', () => {
    const navegar = montar({ tela: 'pendencias' })
    expect(screen.queryByTestId('insight-voltar')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('ir'))
    expect(screen.getByTestId('insight-voltar')).toHaveTextContent('Você veio de um destaque em Home · Outubro de 2026')
    fireEvent.click(screen.getByTestId('insight-voltar-botao'))
    expect(navegar).toHaveBeenLastCalledWith('home', { periodo: P })
    expect(screen.queryByTestId('insight-voltar')).not.toBeInTheDocument()
    act(() => definirOrigemInsight(origem))
    expect(screen.getByTestId('insight-voltar')).toBeInTheDocument()
    act(() => limparOrigemInsight()) // o shell faz isto em toda navegação comum
    expect(screen.queryByTestId('insight-voltar')).not.toBeInTheDocument()
  })
})

describe('alvo do clique', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it.each([
    { tela: 'financeiro', periodo: P, alvo: 'despesas-categorias' },
    { tela: 'patrimonio', periodo: P, alvo: 'patrimonio-composicao' }
  ] as const)('o clique do Insight mantém o início de $alvo visível após mudança do layout', (destino) => {
    montar(destino)
    const alvo = document.createElement('section')
    alvo.dataset.insightAlvo = destino.alvo
    alvo.scrollIntoView = vi.fn()
    document.body.append(alvo)
    fireEvent.click(screen.getByText('ir'))
    act(() => void vi.advanceTimersByTime(300))
    expect(alvo.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' })
    vi.spyOn(alvo, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 120, 300, 800))
    act(() => void vi.advanceTimersByTime(200))
    expect(alvo.scrollIntoView).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event('wheel'))
    alvo.remove()
  })

  it('espera o conteúdo montar, abre a seção recolhida que contém o alvo e marca o pulso', () => {
    document.body.innerHTML = '<details id="d"><summary>x</summary><div data-insight-alvo="despesas-mudancas">alvo</div></details>'
    const alvo = document.querySelector('[data-insight-alvo]') as HTMLElement
    alvo.scrollIntoView = vi.fn()
    focarAlvo('despesas-mudancas')
    act(() => void vi.advanceTimersByTime(150))
    expect((document.getElementById('d') as HTMLDetailsElement).open).toBe(true)
    expect(alvo.scrollIntoView).toHaveBeenCalled()
    expect(alvo).toHaveClass('insight-alvo')
    act(() => void vi.advanceTimersByTime(2500))
    expect(alvo).not.toHaveClass('insight-alvo')
  })

  it('noTopo: realinha pelo começo quando o cartão é recriado e para quando a pessoa rola', () => {
    const rolar = vi.fn()
    HTMLElement.prototype.scrollIntoView = rolar
    document.body.innerHTML = '<div data-insight-alvo="patrimonio-evolucao">carregando</div>'
    focarAlvo('patrimonio-evolucao', { noTopo: true })
    act(() => void vi.advanceTimersByTime(300))
    expect(rolar).toHaveBeenCalledTimes(1)
    expect(rolar).toHaveBeenLastCalledWith({ block: 'start', behavior: 'auto' })
    document.body.innerHTML = '<div data-insight-alvo="patrimonio-evolucao">pronto</div>'
    act(() => void vi.advanceTimersByTime(200))
    expect(rolar).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-insight-alvo]')).toHaveClass('insight-alvo')
    window.dispatchEvent(new Event('wheel'))
    document.body.innerHTML = '<div data-insight-alvo="patrimonio-evolucao">outro</div>'
    act(() => void vi.advanceTimersByTime(500))
    expect(rolar).toHaveBeenCalledTimes(2)
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView
  })

  it('alvo que nunca aparece: desiste depois de alguns segundos (sem laço infinito)', () => {
    document.body.innerHTML = ''
    focarAlvo('patrimonio-evolucao')
    expect(() => act(() => void vi.advanceTimersByTime(5000))).not.toThrow()
  })
})
