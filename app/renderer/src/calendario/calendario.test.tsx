// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { DespesasPorDiaIpc } from '../../../application/ipc-contract'
import { montarGrade, nivelDeIntensidade, SEM_FILTRO, deslocamentoDaSemana, diasNoMes, agruparForaPorFonteCategoria, foraFiltrado } from './calendario-puro'
import { CalendarioGastos } from './CalendarioGastos'

/**
 * Calendário de gastos: estados do dia, intensidade, filtros, Ocultar valores e acessibilidade. Mês de 2020 (sempre no passado, sem depender do relógio).
 */
const periodo = { ano: 2020, mes: 3 }
const fontes = { noMes: ['Banco do Brasil (conta)'], naBase: ['Banco do Brasil (conta)'], ausentesNoMes: [] as string[] }

function dados(extra: Partial<DespesasPorDiaIpc> = {}): DespesasPorDiaIpc {
  return {
    periodo,
    temCobertura: true,
    dias: [
      { data: '2020-03-02', quantidade: 2, centavos: 14962, itens: [
        { descricao: 'Mercado Exemplo', categoria: 'Alimentação', subcategoria: 'Mercado', centavos: 11962, fonte: 'Banco do Brasil (conta)' },
        { descricao: 'Padaria Modelo', categoria: 'Alimentação', subcategoria: 'Padaria', centavos: 3000, fonte: 'Banco do Brasil (conta)' }
      ] },
      { data: '2020-03-15', quantidade: 1, centavos: 800000, itens: [{ descricao: 'Viagem Exemplo', categoria: 'Lazer', subcategoria: null, centavos: 800000, fonte: 'Itaú (cartão)' }] }
    ],
    foraDoCalendario: { quantidade: 0, centavos: 0, motivos: [] },
    totalConsumoCentavos: 814962,
    semFinalidade: { quantidade: 0, centavos: 0 },
    fontes,
    ...extra
  }
}

function instalarApi(resposta: Promise<DespesasPorDiaIpc> | DespesasPorDiaIpc) {
  Object.defineProperty(window, 'aureon', { configurable: true, value: { financeiro: { despesasPorDia: vi.fn(async () => resposta) } } })
}

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'aureon')
})

describe('calendario-puro', () => {
  it('intensidade 0 sem valor; escala por raiz quadrada, de 1 a 5, relativa ao maior dia', () => {
    expect(nivelDeIntensidade(0, 100)).toBe(0)
    expect(nivelDeIntensidade(4, 100)).toBe(1)
    expect(nivelDeIntensidade(100, 100)).toBe(5)
    expect(nivelDeIntensidade(25, 100)).toBe(3)
  })

  it('calendário civil: dias do mês e deslocamento da semana', () => {
    expect(diasNoMes(2020, 2)).toBe(29)
    expect(deslocamentoDaSemana(2020, 3)).toBe(0) // 1/3/2020 foi domingo
  })

  it('estados: com lançamento, sem lançamento (nunca "sem despesa") e futuro; total só dos dias exibidos', () => {
    const g = montarGrade(dados(), SEM_FILTRO, new Date(2020, 2, 20))
    const porDia = (d: number) => g.celulas[d - 1]!
    expect(porDia(2).estado).toBe('com-lancamento')
    expect(porDia(3).estado).toBe('sem-lancamento')
    expect(porDia(25).estado).toBe('futuro')
    expect(g.totalCentavos).toBe(814962)
    expect(porDia(15).nivel).toBe(5)
  })

  it('mês sem cobertura: todos os dias passados são "sem cobertura"; nenhum vira zero', () => {
    const g = montarGrade(dados({ temCobertura: false, dias: [] }), SEM_FILTRO, new Date(2020, 3, 5))
    expect(g.celulas.every((c) => c.estado === 'sem-cobertura')).toBe(true)
    expect(g.totalCentavos).toBe(0)
  })

  it('filtro de categoria e de fonte recorta intensidade e total', () => {
    const g = montarGrade(dados(), { categoria: 'Lazer', fonte: null }, new Date(2020, 3, 5))
    expect(g.totalCentavos).toBe(800000)
    expect(g.celulas[1]!.estado).toBe('sem-lancamento')
    const h = montarGrade(dados(), { categoria: null, fonte: 'Banco do Brasil (conta)' }, new Date(2020, 3, 5))
    expect(h.totalCentavos).toBe(14962)
  })
})

describe('CalendarioGastos', () => {
  it('modo completo: mostra os dias, e clicar num dia abre as movimentações dele', async () => {
    instalarApi(dados())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => expect(screen.getByTestId('calendario-grade')).toBeTruthy())
    expect(screen.getByTestId('calendario-dia-2').getAttribute('data-estado')).toBe('com-lancamento')
    fireEvent.click(screen.getByTestId('calendario-dia-2'))
    const detalhe = screen.getByTestId('calendario-detalhe')
    expect(within(detalhe).getByText('Mercado Exemplo')).toBeTruthy()
    expect(within(detalhe).getByText('Padaria Modelo')).toBeTruthy()
    expect(screen.getByTestId('calendario-total').textContent).toBe('R$ 8.149,62')
  })

  it('dia sem lançamento nunca é chamado de "sem despesa": o detalhe diz que a cobertura do dia não é comprovada', async () => {
    instalarApi(dados())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-grade'))
    fireEvent.click(screen.getByTestId('calendario-dia-3'))
    const texto = screen.getByTestId('calendario-detalhe').textContent!
    expect(texto).toMatch(/cobertura do dia não comprovada/)
    expect(texto).toMatch(/Pode haver gasto em um documento ainda não importado/)
    expect(document.body.textContent).not.toMatch(/sem despesa/i)
  })

  it('mês sem nenhum documento: todos os dias "sem cobertura" e aviso de que não é R$ 0,00', async () => {
    instalarApi(dados({ temCobertura: false, dias: [], totalConsumoCentavos: 0 }))
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-grade'))
    expect(screen.getByTestId('calendario-dia-10').getAttribute('data-estado')).toBe('sem-cobertura')
    expect(screen.getByTestId('calendario-nota').textContent).toMatch(/Isto não significa R\$ 0,00/)
    fireEvent.click(screen.getByTestId('calendario-dia-10'))
    expect(screen.getByTestId('calendario-detalhe').textContent).toMatch(/não é possível dizer se houve despesa/)
  })

  it('fonte ausente no mês: aviso de parcial e valores possivelmente incompletos', async () => {
    instalarApi(dados({ fontes: { ...fontes, naBase: [...fontes.naBase, 'Itaú (cartão)'], ausentesNoMes: ['Itaú (cartão)'] } }))
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-aviso-parcial'))
    expect(screen.getByTestId('calendario-aviso-parcial').textContent).toMatch(/Itaú \(cartão\).*podem estar incompletos/)
  })

  it('Ocultar valores: nenhum "R$ número" no texto, aria-label, title ou detalhe; a forma (intensidade) é mantida', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    instalarApi(dados())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-grade'))
    fireEvent.click(screen.getByTestId('calendario-dia-15'))
    const raiz = screen.getByTestId('calendario-corpo')
    const atributos = [...raiz.querySelectorAll('[aria-label],[title]')].map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''}`).join(' ')
    expect(`${raiz.textContent} ${atributos}`).not.toMatch(/R\$\s*\d/)
    expect(screen.getByTestId('calendario-dia-15').getAttribute('data-nivel')).toBe('5')
    expect(screen.getByTestId('calendario-dia-15').querySelector('.cal__v')).toBeNull()
  })

  it('filtro por categoria muda total e intensidade', async () => {
    instalarApi(dados())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-grade'))
    fireEvent.change(screen.getByTestId('calendario-filtro-categoria'), { target: { value: 'Lazer' } })
    expect(screen.getByTestId('calendario-total').textContent).toBe('R$ 8.000,00')
    expect(screen.getByTestId('calendario-dia-2').getAttribute('data-estado')).toBe('sem-lancamento')
    expect(screen.getByTestId('calendario-nota').textContent).toMatch(/filtro ativo/)
  })

  it('teclado: setas movem o foco entre os dias; um único dia fica na ordem de Tab', async () => {
    instalarApi(dados())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-grade'))
    const tabulaveis = screen.getAllByRole('button').filter((b) => b.getAttribute('data-dia') && b.tabIndex === 0)
    expect(tabulaveis).toHaveLength(1)
    const dia2 = screen.getByTestId('calendario-dia-2')
    dia2.focus()
    fireEvent.keyDown(dia2, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByTestId('calendario-dia-3'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByTestId('calendario-dia-10'))
  })

  it('modo compacto: sem valores nas células nem filtros; clicar abre o mês completo', async () => {
    instalarApi(dados())
    const abrir = vi.fn()
    render(<CalendarioGastos periodo={periodo} modo="compacto" aoAbrirMes={abrir} />)
    await waitFor(() => screen.getByTestId('calendario-grade'))
    expect(screen.queryByTestId('calendario-filtro-categoria')).toBeNull()
    expect(screen.getByTestId('calendario-dia-2').querySelector('.cal__v')).toBeNull()
    fireEvent.click(screen.getByTestId('calendario-dia-2'))
    expect(abrir).toHaveBeenCalled()
  })

  it('falha de leitura: declara indisponível e nunca "sem despesas"', async () => {
    Object.defineProperty(window, 'aureon', { configurable: true, value: { financeiro: { despesasPorDia: vi.fn(async () => { throw new Error('x') }) } } })
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-indisponivel'))
    expect(screen.getByTestId('calendario-indisponivel').textContent).toMatch(/não significa que não houve despesas/)
  })
})

/** Fora do calendário: motivos separados, expansível por fonte e categoria, conferência exata, sem inferir data nem redistribuir. */
const ITENS_SEM_ANO = [
  { descricao: 'Compra Santander A', categoria: 'Alimentação', subcategoria: 'Mercado', centavos: 20000, fonte: 'Santander (cartão)', dataDocumento: '15/02' },
  { descricao: 'Compra Santander B', categoria: 'Lazer', subcategoria: null, centavos: 5000, fonte: 'Santander (cartão)', dataDocumento: '16/02' },
  { descricao: 'Compra Itaú C', categoria: 'Alimentação', subcategoria: null, centavos: 3000, fonte: 'Itaú (cartão)', dataDocumento: '03/03' }
]
const ITENS_ANTERIOR = [{ descricao: 'Compra C6 D', categoria: 'Transporte', subcategoria: null, centavos: 7000, fonte: 'C6 (cartão)', dataDocumento: '2020-02-27' }]
function comFora() {
  const noCalendario = 814962
  const semAno = ITENS_SEM_ANO.reduce((s, i) => s + i.centavos, 0)
  const anterior = ITENS_ANTERIOR.reduce((s, i) => s + i.centavos, 0)
  return dados({
    foraDoCalendario: {
      quantidade: 4,
      centavos: semAno + anterior,
      motivos: [
        { motivo: 'documento-sem-ano', quantidade: 3, centavos: semAno, itens: ITENS_SEM_ANO },
        { motivo: 'compra-de-mes-anterior', quantidade: 1, centavos: anterior, itens: ITENS_ANTERIOR }
      ]
    },
    totalConsumoCentavos: noCalendario + semAno + anterior
  })
}

describe('Fora do calendário', () => {
  it('agrupa por fonte e categoria, maior valor primeiro, sem perder nem somar nada a mais', () => {
    const g = agruparForaPorFonteCategoria(ITENS_SEM_ANO)
    expect(g.map((x) => [x.fonte, x.quantidade, x.centavos])).toEqual([['Santander (cartão)', 2, 25000], ['Itaú (cartão)', 1, 3000]])
    expect(g[0]!.categorias.map((c) => [c.categoria, c.centavos])).toEqual([['Alimentação', 20000], ['Lazer', 5000]])
    expect(foraFiltrado(comFora().foraDoCalendario.motivos, { categoria: 'Alimentação', fonte: null })).toMatchObject({ quantidade: 2, centavos: 23000 })
  })

  it('mostra dentro e fora (valor e quantidade), os dois motivos separados e a conferência exata com Despesas por categoria', async () => {
    instalarApi(comFora())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-fora'))
    expect(screen.getByTestId('calendario-fora-dentro').textContent).toMatch(/R\$ 8\.149,62.*3 lançamentos/)
    expect(screen.getByTestId('calendario-fora-total').textContent).toMatch(/R\$ 350,00.*4 lançamentos/)
    expect(screen.getByTestId('calendario-fora-documento-sem-ano').textContent).toMatch(/Documento sem ano.*3 lançamentos.*R\$ 280,00/)
    expect(screen.getByTestId('calendario-fora-compra-de-mes-anterior').textContent).toMatch(/Compra de mês anterior.*1 lançamento.*R\$ 70,00/)
    expect(screen.getByTestId('calendario-reconciliacao').textContent).toMatch(/R\$ 8\.149,62 \+ fora R\$ 350,00 = R\$ 8\.499,62 em “Despesas por categoria” ✓/)
  })

  it('a lista é expansível por motivo e mostra fonte › categoria › lançamento com a data como o documento a imprime (sem completar o ano)', async () => {
    instalarApi(comFora())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-fora'))
    const motivo = screen.getByTestId('calendario-fora-documento-sem-ano') as HTMLDetailsElement
    expect(motivo.open).toBe(false)
    motivo.open = true
    expect(within(motivo).getByText('Santander (cartão)', { exact: false })).toBeTruthy()
    const cat = motivo.querySelector('.cal__categoria') as HTMLDetailsElement
    cat.open = true
    expect(motivo.textContent).toMatch(/Compra Santander A/)
    expect(motivo.textContent).toMatch(/data no documento: 15\/02/)
    expect(motivo.textContent).not.toMatch(/15\/02\/20/)
    expect(motivo.textContent).toMatch(/não inventa o ano/)
  })

  it('o filtro recorta os dois lados e a conferência passa a declarar o filtro (não afirma fechar)', async () => {
    instalarApi(comFora())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-fora'))
    fireEvent.change(screen.getByTestId('calendario-filtro-categoria'), { target: { value: 'Alimentação' } })
    expect(screen.getByTestId('calendario-fora-total').textContent).toMatch(/R\$ 230,00.*2 lançamentos/)
    expect(screen.getByTestId('calendario-reconciliacao').textContent).toMatch(/Filtro ativo/)
    expect(screen.queryByTestId('calendario-fora-compra-de-mes-anterior')).toBeNull()
  })

  it('sem nada fora: declara que tudo tem dia; com Ocultar valores nenhum valor aparece na faixa', async () => {
    instalarApi(dados())
    const a = render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-fora-vazio'))
    a.unmount()
    localStorage.setItem('aureon:ocultarValores', 'true')
    instalarApi(comFora())
    render(<CalendarioGastos periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('calendario-fora'))
    const faixa = screen.getByTestId('calendario-fora')
    const attrs = [...faixa.querySelectorAll('[aria-label],[title]')].map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''}`).join(' ')
    expect(`${faixa.textContent} ${attrs}`).not.toMatch(/R\$\s*\d/)
  })

  it('modo compacto não traz a faixa (só a linha de resumo na nota)', async () => {
    instalarApi(comFora())
    render(<CalendarioGastos periodo={periodo} modo="compacto" aoAbrirMes={() => undefined} />)
    await waitFor(() => screen.getByTestId('calendario-grade'))
    expect(screen.queryByTestId('calendario-fora')).toBeNull()
    expect(screen.getByTestId('calendario-nota').textContent).toMatch(/fora do calendário: R\$ 350,00 \(4\)/)
  })
})
