// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LayoutComAside } from './LayoutComAside'
import { MapaConcentracao } from './MapaConcentracao'
import { GradeDespesas } from './PainelDespesas'
import { GradePatrimonio } from './PainelPatrimonio'
import { useLarguraConteudo } from './useLarguraConteudo'
import { resumoCarteira, resumoFinanceiro, evolucaoAtivos, ponto } from '../insights/insights-fixture'
import type { NoMapa } from './mapa'

const reduzirMovimento = (reduzido: boolean) => {
  window.matchMedia = ((q: string) => ({ matches: reduzido && q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia
}

beforeEach(() => {
  localStorage.clear()
  window.aureon = {} as never
  reduzirMovimento(true) // sem animação: o Treemap desenha imediatamente
})
afterEach(() => {
  document.querySelectorAll('.app-content__corpo').forEach((e) => e.remove())
})

describe('LayoutComAside — um só dos dois (lateral OU extras), e a tela principal sempre intacta', () => {
  it('largo: principal + lateral; o que seria "depois" não é montado (nenhuma duplicata)', () => {
    render(
      <LayoutComAside testId="l" largo aside={<p data-testid="aside">A</p>} extras={<p data-testid="extras">E</p>}>
        <p data-testid="principal">P</p>
      </LayoutComAside>
    )
    expect(screen.getByTestId('l')).toHaveAttribute('data-layout', 'largo')
    expect(screen.getByTestId('principal')).toBeInTheDocument()
    expect(screen.getByTestId('aside')).toBeInTheDocument()
    expect(screen.queryByTestId('extras')).not.toBeInTheDocument()
  })

  it('vertical: o layout de hoje e o novo vem DEPOIS do principal; sem extras, nada a mais', () => {
    const { rerender } = render(
      <LayoutComAside testId="l" largo={false} aside={<p data-testid="aside">A</p>} extras={<p data-testid="extras">E</p>}>
        <p data-testid="principal">P</p>
      </LayoutComAside>
    )
    expect(screen.getByTestId('l')).toHaveAttribute('data-layout', 'vertical')
    expect(screen.queryByTestId('aside')).not.toBeInTheDocument()
    const principal = screen.getByTestId('principal')
    const extras = screen.getByTestId('extras')
    expect(principal.compareDocumentPosition(extras) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    rerender(
      <LayoutComAside testId="l" largo={false} aside={null}>
        <p data-testid="principal">P</p>
      </LayoutComAside>
    )
    expect(screen.queryByTestId('l-extras')).not.toBeInTheDocument()
  })
})

describe('useLarguraConteudo — largura efetiva da área de conteúdo, não o estado da janela', () => {
  function corpo(clientWidth: number, padding = 40) {
    const el = document.createElement('div')
    el.className = 'app-content__corpo'
    el.style.paddingLeft = `${padding}px`
    el.style.paddingRight = `${padding}px`
    Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true })
    document.body.appendChild(el)
    return el
  }

  it('mede o miolo (sem o gutter) e liga o layout largo só a partir do breakpoint', () => {
    corpo(1700) // miolo 1620
    const { result } = renderHook(() => useLarguraConteudo())
    expect(result.current.largura).toBe(1620)
    expect(result.current.largo).toBe(true)
  })

  it('janela de 1440 (conteúdo ≈ 1114) e a borda inferior do breakpoint ficam no layout vertical', () => {
    corpo(1194)
    expect(renderHook(() => useLarguraConteudo()).result.current.largo).toBe(false)
    document.querySelectorAll('.app-content__corpo').forEach((e) => e.remove())
    corpo(1598) // miolo 1518 < 1520
    expect(renderHook(() => useLarguraConteudo()).result.current).toMatchObject({ largura: 1518, largo: false })
  })

  it('sem corpo do app (testes de componente isolados): layout de hoje', () => {
    expect(renderHook(() => useLarguraConteudo()).result.current).toEqual({ largura: null, largo: false })
  })
})

const nos: NoMapa[] = [
  { chave: 'Moradia', nome: 'Moradia', centavos: 425000, percentual: 60.1, filhos: [{ chave: 'M/a', nome: 'Aluguel', centavos: 382500, percentual: 54.1, filhos: [] }, { chave: 'M/c', nome: 'Condomínio', centavos: 42500, percentual: 6, filhos: [] }] },
  { chave: 'Lazer', nome: 'Lazer', centavos: 110500, percentual: 15.6, filhos: [{ chave: 'L/v', nome: 'Viagens', centavos: 110500, percentual: 15.6, filhos: [] }] }
]
const montarMapa = (extra: Partial<Parameters<typeof MapaConcentracao>[0]> = {}) => {
  const abrir = vi.fn()
  render(<MapaConcentracao testId="m" nos={nos} podeFilhos rotuloPai="Categoria" rotuloFilho="subcategoria" rotuloTotal="do total categorizado" mascarar={(t) => t} aoAbrir={abrir} {...extra} />)
  return abrir
}

describe('MapaConcentracao (Treemap do Recharts)', () => {
  it('desenha um bloco por categoria, com nome e percentual; a área segue o valor', async () => {
    montarMapa()
    await waitFor(() => expect(screen.getAllByText('Moradia').length).toBeGreaterThan(0))
    const rects = [...document.querySelectorAll('.recharts-treemap-depth-1 rect')].map((r) => Number(r.getAttribute('width')) * Number(r.getAttribute('height')))
    expect(rects).toHaveLength(2)
    expect(rects[0]! / rects[1]!).toBeGreaterThan(425000 / 110500 - 0.6) // proporcional (a menos da borda de 1 px)
    expect(rects[0]! / rects[1]!).toBeLessThan(425000 / 110500 + 0.6)
  })

  it('clicar num bloco abre a categoria correspondente; o teclado alcança o mesmo destino por botões', async () => {
    const abrir = montarMapa()
    await waitFor(() => expect(document.querySelector('.recharts-treemap-depth-1 rect')).not.toBeNull())
    fireEvent.click(document.querySelector('.recharts-treemap-depth-1 rect')!)
    expect(abrir).toHaveBeenCalledTimes(1)
    expect(abrir.mock.calls[0]![0].pai.nome).toBe('Moradia')
    fireEvent.click(screen.getByTestId('m-abrir-Lazer'))
    expect(abrir.mock.calls[1]![0].pai.nome).toBe('Lazer')
  })

  it('nível categoria › subcategoria mostra as subcategorias; clicar numa abre a CATEGORIA dela', async () => {
    const abrir = montarMapa()
    fireEvent.click(screen.getByTestId('m-nivel-filho'))
    await waitFor(() => expect(screen.getAllByText('Aluguel').length).toBeGreaterThan(0))
    fireEvent.click(document.querySelectorAll('.recharts-treemap-depth-2 rect')[0]!)
    expect(abrir.mock.calls[0]![0].pai.nome).toBe('Moradia')
    expect(abrir.mock.calls[0]![0].filho?.nome).toBe('Aluguel')
  })

  it('sem subcategoria comprovada não há seletor de nível (só categoria)', () => {
    montarMapa({ podeFilhos: false })
    expect(screen.queryByTestId('m-nivel-filho')).not.toBeInTheDocument()
  })

  it('tooltip com valor, percentual e categoria; Ocultar valores mascara o valor e mantém a forma', async () => {
    montarMapa({ mascarar: () => 'R$ ••••••' })
    fireEvent.click(screen.getByTestId('m-nivel-filho'))
    await waitFor(() => expect(document.querySelectorAll('.recharts-treemap-depth-2 rect').length).toBeGreaterThan(0))
    fireEvent.mouseEnter(document.querySelectorAll('.recharts-treemap-depth-2 rect')[0]!.closest('g')!, { clientX: 20, clientY: 20 })
    const tip = await screen.findByTestId('m-tooltip')
    expect(tip).toHaveTextContent('Aluguel')
    expect(tip).toHaveTextContent('R$ ••••••')
    expect(tip).toHaveTextContent('54,1% do total categorizado')
    expect(tip).toHaveTextContent('Categoria: Moradia')
    expect(document.body.textContent).not.toMatch(/R\$ 4\.250|R\$ 3\.825|4\.250,00/)
  })
})

describe('Painéis (Despesas e Patrimônio): cartões dos dados reais, instância única da Animated List', () => {
  const resumo = resumoFinanceiro({
    despesasPorSubcategoria: [
      { categoria: 'Moradia', subcategoria: 'Aluguel', quantidade: 1, valor: '4250.00' },
      { categoria: 'Alimentação', subcategoria: 'Mercado', quantidade: 12, valor: '2817.40' },
      { categoria: 'Transporte', subcategoria: null, quantidade: 6, valor: '1240.00' },
      { categoria: 'Educação', subcategoria: 'Mensalidade', quantidade: 1, valor: '1150.00' }
    ],
    fontesDoMes: { noMes: ['C6 (cartão)'], naBase: ['C6 (cartão)', 'Itaú (cartão)'], ausentesNoMes: ['Itaú (cartão)'] }
  })
  const ler = vi.fn(async (p: { ano: number; mes: number }) => ({ ...resumo, periodo: p }))

  it('largo: Mapa, Animated List (exatamente uma), Radar, Cobertura e Tendências', async () => {
    render(<GradeDespesas resumo={resumo} meses={[{ ano: 2026, mes: 9 }, { ano: 2026, mes: 10 }]} ler={ler} cartoes={{ "insights-despesas": <p data-testid="insights-no">lista</p> }} />)
    expect(await screen.findByTestId('mapa-despesas')).toBeInTheDocument()
    expect(screen.getAllByTestId('insights-no')).toHaveLength(1)
    expect(screen.getByTestId('radar')).toBeInTheDocument()
    expect(await screen.findByTestId('cobertura-fonte-Itaú (cartão)')).toBeInTheDocument()
    expect(screen.getByTestId('tendencias')).toBeInTheDocument()
    // a repartição fecha, então há seletor de subcategoria
    expect(screen.getByTestId('mapa-despesas-nivel-filho')).toBeInTheDocument()
    const grade = screen.getByTestId('grade-despesas-resumo')
    for (const id of ['radar', 'cobertura', 'tendencias', 'mapa-despesas']) {
      expect(screen.getByTestId(id).closest('[data-cartao]')?.parentElement).toBe(grade)
    }
    expect(screen.getAllByTestId('radar')).toHaveLength(1)
  })

  it('em fluxo, Mapa visível sem Radar nem lista de destaques', async () => {
    render(<GradeDespesas resumo={resumo} meses={[{ ano: 2026, mes: 10 }]} ler={ler} cartoes={{}} />)
    expect(await screen.findByTestId('mapa-despesas')).toBeInTheDocument()
    expect(screen.getByTestId('radar')).not.toBeVisible()
    expect(screen.queryByTestId('insights-no')).not.toBeInTheDocument()
  })

  it('mês sem cobertura / totais Santander indeterminados: nenhum mapa (ausência não vira área)', () => {
    const { container } = render(<GradeDespesas resumo={resumoFinanceiro({ despesasPorCategoria: [] })} meses={[]} ler={ler} cartoes={{}} />)
    expect(container.querySelector('[data-testid="mapa-despesas"]')).toBeNull()
  })

  const carteira = () => {
    const r = resumoCarteira()
    r.fontes[0] = {
      ...r.fontes[0]!,
      totalDentroDaFonte: '1000.00',
      composicaoPorCategoria: [{ categoria: 'Renda Fixa', subcategoria: null, valor: '1100.00', quantidade: 2, percentualDentroDaFonte: 110 }, { categoria: 'Opções', subcategoria: null, valor: '-100.00', quantidade: 1, percentualDentroDaFonte: -10 }],
      composicaoPorAtivo: [
        { id: 1, ativo: 'Tesouro', codigoAtivo: null, categoria: 'Renda Fixa', subcategoria: null, valor: '700.00', percentualDentroDaFonte: 70 },
        { id: 2, ativo: 'CDB', codigoAtivo: null, categoria: 'Renda Fixa', subcategoria: null, valor: '400.00', percentualDentroDaFonte: 40 },
        { id: 3, ativo: 'Opção vendida', codigoAtivo: null, categoria: 'Opções', subcategoria: null, valor: '-100.00', percentualDentroDaFonte: -10 }
      ]
    }
    return r
  }
  const ev = evolucaoAtivos([ponto(2026, 9, '900.00', [['Renda Fixa', '900.00']], null), ponto(2026, 10, '1000.00', [['Renda Fixa', '1000.00']], { valor: '100.00', percentual: 11 })])

  it('patrimônio largo: mapa da carteira reconciliado, posição vendida fora do mapa, informado × conferência separados', async () => {
    render(<GradePatrimonio periodo={{ ano: 2026, mes: 10 }} titular={null} resumo={carteira()} evolucao={ev} cartoes={{ "insights-patrimonio": <p data-testid="insights-no">lista</p> }} />)
    expect(await screen.findByTestId('mapa-patrimonio')).toBeInTheDocument()
    expect(screen.getByTestId('mapa-patrimonio-reconciliacao')).toHaveTextContent('No mapa R$ 1.100,00 + fora do mapa - R$ 100,00 = patrimônio da fonte R$ 1.000,00')
    expect(screen.getByTestId('mapa-patrimonio-fora-resumo')).toHaveTextContent('1 posição vendida/negativa, soma - R$ 100,00')
    expect(screen.getByTestId('mapa-patrimonio-fora')).toHaveTextContent('Não é participação positiva')
    expect(screen.getByTestId('mapa-patrimonio-fora-detalhes')).not.toHaveAttribute('open') // recolhido por padrão
    expect(screen.getByTestId('mapa-patrimonio-fora-lista')).toHaveTextContent('Opção vendida')
    expect(screen.getByTestId('mapa-patrimonio-fora-lista')).toHaveTextContent('- R$ 100,00')
    expect(screen.getByTestId('informado-valor')).toHaveTextContent('R$ 1.000.000,00')
    expect(screen.getByTestId('conferencia-BTG')).toHaveTextContent('sem documento')
    expect(screen.getAllByTestId('insights-no')).toHaveLength(1)
    expect(screen.getByTestId('tendencia-saldo')).toBeInTheDocument()
  })

  it('soma que não confere: mapa indisponível com o motivo (nunca aproximado); o restante do painel continua', async () => {
    const r = carteira()
    r.fontes[0] = { ...r.fontes[0]!, totalDentroDaFonte: '999.00' }
    render(<GradePatrimonio periodo={{ ano: 2026, mes: 10 }} titular={null} resumo={r} evolucao={null} cartoes={{}} />)
    expect(await screen.findByTestId('mapa-patrimonio-indisponivel')).toHaveTextContent('a soma das posições não confere com o total da fonte')
    expect(screen.getByTestId('cobertura-patrimonio')).toBeInTheDocument()
  })
})

describe('movimento reduzido no Radar e nos cartões', () => {
  it('sem animação própria dos cartões (o CSS desliga a varredura; o componente não depende de timers)', async () => {
    reduzirMovimento(true)
    render(<GradeDespesas resumo={resumoFinanceiro()} meses={[]} ler={async () => resumoFinanceiro()} cartoes={{}} />)
    await act(async () => undefined)
    expect(screen.getByTestId('radar')).toBeInTheDocument()
  })
})
