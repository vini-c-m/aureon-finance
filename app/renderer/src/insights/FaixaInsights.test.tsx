// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { faseDoFoco } from '../animacoes/TickerVertical'
import { FaixaInsights, type EstiloFaixa } from './FaixaInsights'
import type { InsightVisual, SelecaoInsights } from './tipos'

/**
 * Faixa de destaques: Marquee vertical (Magic UI) em Home/Despesas e Ticker vertical (Hyperblur) em Patrimônio. Só apresentação: os mesmos itens, números,
 * destinos e recortes de antes. O movimento é CSS (keyframes); aqui se confere a estrutura, a pausa, o clique, a acessibilidade e a não duplicação.
 */
function insight(i: number, extra: Partial<InsightVisual> = {}): InsightVisual {
  return { id: `i${i}`, icone: '◆', rotulo: `Rótulo ${i}`, numero: { texto: `R$ ${i},00`, tipo: 'moeda', valor: i }, frase: `Frase ${i}`, destino: { tela: 'pendencias' }, ...extra }
}
const sel = (n: number, extra: Partial<InsightVisual> = {}): SelecaoInsights => ({ itens: Array.from({ length: n }, (_, k) => insight(k + 1, extra)), indisponiveis: [], suspenso: null })
function configurarMovimento(reduzido: boolean) {
  window.matchMedia = ((q: string) => ({ matches: reduzido && q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia
}
beforeEach(() => { localStorage.clear(); configurarMovimento(false) })
const montar = (estilo: EstiloFaixa, s: SelecaoInsights, aoAbrir = vi.fn()) => ({ aoAbrir, ...render(<FaixaInsights titulo="Em movimento" escopo="Maio de 2026" selecao={s} chave="2026-5" aoAbrir={aoAbrir} testId="t" estilo={estilo} />) })

describe('Marquee vertical (Home e Despesas)', () => {
  it('com mais destaques do que cabem: Marquee vertical com pausa no hover, 2 trilhos; a repetição é aria-hidden + inert e não duplica identificadores', () => {
    montar('marquee', sel(5))
    const lista = screen.getByTestId('t-lista')
    expect(lista).toHaveClass('marquee', 'marquee--vertical', 'marquee--pausa-hover', 'ins-marquee')
    expect(lista.style.getPropertyValue('--duration')).toBe('35s')
    const trilhos = lista.querySelectorAll(':scope > .marquee__trilho')
    expect(trilhos).toHaveLength(2)
    expect(trilhos[0]).not.toHaveAttribute('aria-hidden')
    expect(trilhos[1]).toHaveAttribute('aria-hidden', 'true')
    expect(trilhos[1]!.hasAttribute('inert')).toBe(true)
    for (let i = 1; i <= 5; i++) expect(screen.getAllByTestId(`insight-i${i}`)).toHaveLength(1) // só o original tem identificador
    expect(trilhos[1]!.querySelectorAll('button[tabindex="-1"]')).toHaveLength(5) // a repetição fica fora do Tab
    expect(screen.getByTestId('t-contador')).toHaveTextContent('5 destaques')
  })

  it('clique no cartão abre o MESMO destino; o valor é o texto exato recebido', () => {
    const { aoAbrir } = montar('marquee', sel(5))
    expect(screen.getByTestId('insight-numero-i3')).toHaveTextContent('R$ 3,00')
    fireEvent.click(screen.getByTestId('insight-i3'))
    expect(aoAbrir).toHaveBeenCalledWith({ tela: 'pendencias' })
  })

  it('pausa escolhida pela pessoa (lembrada e compartilhada): o marquee para', () => {
    montar('marquee', sel(5))
    expect(screen.getByTestId('t-lista')).toHaveAttribute('data-movimento', 'rolando')
    fireEvent.click(screen.getByTestId('t-pausa'))
    expect(screen.getByTestId('t-lista')).toHaveClass('marquee--pausado')
    expect(screen.getByTestId('t-pausa')).toHaveAttribute('aria-pressed', 'true')
    expect(localStorage.getItem('aureon:insights:pausa')).toBe('true')
  })

  it('poucos destaques (cabem no espaço): lista parada, sem controles de movimento', () => {
    montar('marquee', sel(2))
    expect(screen.getByTestId('t-lista')).not.toHaveClass('marquee')
    expect(screen.queryByTestId('t-pausa')).toBeNull()
    expect(screen.getAllByTestId(/^insight-i\d$/)).toHaveLength(2)
  })

  it('movimento reduzido: nada se move; lista estática rolável com todos os destaques', () => {
    configurarMovimento(true)
    montar('marquee', sel(6))
    const lista = screen.getByTestId('t-lista')
    expect(lista).toHaveClass('ins-lista--rolavel')
    expect(lista.querySelector('.marquee__trilho')).toBeNull()
    expect(screen.queryByTestId('t-pausa')).toBeNull()
  })
})

describe('Ticker vertical (Patrimônio)', () => {
  it('cartões com contexto, título, valor, apoio e nota; foco do meio, colunas aria-hidden; identificador só na primeira ocorrência', () => {
    montar('ticker', sel(4, { ressalva: 'Percentual dentro da fonte Ativos.' }))
    const lista = screen.getByTestId('t-lista')
    expect(lista).toHaveClass('hb-zz5', 'ins-ticker')
    expect(lista.querySelector('.hb-zz5-col')).toHaveAttribute('aria-hidden', 'true')
    expect(lista.querySelector('.hb-zz5-band')).not.toBeNull()
    const linha = screen.getByTestId('insight-i2')
    expect(within(linha).getByText('Rótulo 2')).toHaveClass('hb-zz5-c__tit')
    expect(within(linha).getByText('Maio de 2026')).toHaveClass('hb-zz5-c__ctx')
    expect(within(linha).getByText('Frase 2')).toHaveClass('hb-zz5-c__apoio')
    expect(within(linha).getByText('Percentual dentro da fonte Ativos.')).toHaveClass('hb-zz5-c__nota')
    expect(screen.getByTestId('insight-numero-i2')).toHaveClass('hb-zz5-c__val')
    expect(screen.getByTestId('insight-numero-i2')).toHaveTextContent('R$ 2,00')
    for (let i = 1; i <= 4; i++) expect(screen.getAllByTestId(`insight-i${i}`)).toHaveLength(1)
    expect(lista).toHaveAttribute('data-movimento', 'rolando')
  })

  it('linhas curtas do cartão, quando a tela as informa, substituem a frase e a ressalva; a lista acessível traz o mesmo', () => {
    montar('ticker', sel(3, { ressalva: 'Ressalva longa.', cartao: { apoio: ['64 operações encerradas no mês', 'Ganhos: R$ 2,00 · Perdas: R$ 1,00'], nota: 'Não inclui proventos.' } }))
    const linha = screen.getByTestId('insight-i1')
    expect([...linha.querySelectorAll('.hb-zz5-c__apoio')].map((e) => e.textContent)).toEqual(['64 operações encerradas no mês', 'Ganhos: R$ 2,00 · Perdas: R$ 1,00'])
    expect(linha).toHaveTextContent('Não inclui proventos.')
    expect(linha).not.toHaveTextContent('Ressalva longa.')
    expect(document.querySelector('.hb-zz5-sr .hb-zz5-c')).toHaveTextContent('Maio de 2026Rótulo 1R$ 1,0064 operações encerradas no mêsGanhos: R$ 2,00 · Perdas: R$ 1,00Não inclui proventos.')
  })

  it('foco do cartão inteiro: o pico de cada um coincide com a passagem dele pelo centro, e é a lista realçada (só ela) que o anima', () => {
    for (const n of [4, 5, 6, 9]) {
      for (let k = 0; k < n; k++) {
        // a rolagem leva o cartão k ao centro no progresso (k - 0,65)/n; nesse instante a animação de foco (que tem o pico em 50%) precisa estar em 0,5
        const progresso = (k - 0.65) / n
        expect((((progresso + faseDoFoco(k, n)) % 1) + 1) % 1).toBeCloseTo(0.5, 6)
      }
    }
    montar('ticker', sel(5))
    const lista = screen.getByTestId('t-lista')
    expect((lista.querySelector('.hb-zz5-col') as HTMLElement).style.getPropertyValue('--hb-zz5-foco')).toBe('hb-zz5-foco-5')
    expect(lista.querySelectorAll('.hb-zz5-band .hb-zz5-r[style*="--hb-zz5-fase"]')).toHaveLength(10)
    expect(lista.querySelectorAll('.hb-zz5-col > .hb-zz5-list .hb-zz5-r[style]')).toHaveLength(0)
  })

  it('rodapé: indisponíveis em linguagem simples, recolhidos, sem perder nenhum motivo', () => {
    montar('ticker', { ...sel(3), indisponiveis: ['crescimento no ano: sem dezembro anterior fechado', 'rentabilidade (conta •••1): Houve aplicação no mês.'] })
    const d = screen.getByTestId('t-indisponiveis') as HTMLDetailsElement
    expect(d.open).toBe(false)
    expect(d.querySelector('summary')).toHaveTextContent('2 destaques indisponíveis neste período')
    expect([...d.querySelectorAll('li')].map((e) => e.textContent)).toEqual(['Crescimento no ano: sem dezembro anterior fechado.', 'Rentabilidade (conta •••1): Houve aplicação no mês.'])
  })

  it('clique na linha abre o dado; a lista acessível é de botões que fazem o mesmo (teclado / leitor de tela)', () => {
    const { aoAbrir } = montar('ticker', sel(4))
    fireEvent.click(screen.getByTestId('insight-i1'))
    expect(aoAbrir).toHaveBeenCalledTimes(1)
    const botoes = screen.getAllByRole('button').filter((b) => b.classList.contains('hb-zz5-a'))
    expect(botoes).toHaveLength(4)
    fireEvent.click(botoes[3]!)
    expect(aoAbrir).toHaveBeenCalledTimes(2)
  })

  it('valores mascarados ("Ocultar valores") chegam prontos e é isso que aparece', () => {
    montar('ticker', sel(3, { numero: { texto: 'R$ •••', tipo: 'moeda', mascarado: true } }))
    expect(screen.getByTestId('insight-numero-i1')).toHaveTextContent('R$ •••')
    expect(document.body.textContent).not.toMatch(/R\$ \d/)
  })

  it('pausa e movimento reduzido: o letreiro para; com movimento reduzido só a lista estática (com os identificadores) existe', () => {
    montar('ticker', sel(4))
    fireEvent.click(screen.getByTestId('t-pausa'))
    expect(screen.getByTestId('t-lista')).toHaveClass('hb-zz5--pausado')
  })

  it('movimento reduzido ou poucos destaques: só a lista estática, com os identificadores nos itens visíveis', () => {
    configurarMovimento(true)
    const { unmount } = montar('ticker', sel(4))
    expect(screen.getByTestId('t-lista').querySelector('.hb-zz5-cols')).toBeNull()
    expect(screen.getByTestId('insight-i1').tagName).toBe('BUTTON')
    unmount()
    configurarMovimento(false)
    montar('ticker', sel(2))
    expect(screen.getByTestId('t-lista')).toHaveAttribute('data-movimento', 'estatico')
    expect(screen.queryByTestId('t-pausa')).toBeNull()
  })
})
