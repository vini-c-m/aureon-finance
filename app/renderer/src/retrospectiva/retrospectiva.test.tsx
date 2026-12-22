// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { FinanceiroMensalIpc } from '../../../application/ipc-contract'
import { resumoFinanceiro } from '../insights/insights-fixture'
import { classificarRetrospectiva, mesEncerrado } from './retrospectiva-puro'
import { CartaoRetrospectiva } from './Retrospectiva'

vi.mock('../home/useDecisoesPendentes', () => ({
  useDecisoesPendentes: () => ({ estado: 'pronto', total: 3, paraConferir: 5, incompleto: false, decisoes: [] })
}))

/**
 * Retrospectiva: "completa" exige estado Disponível + mês encerrado + nenhuma fonte ausente; qualquer outra coisa é "prévia"; sem cobertura não abre. A palavra "fechamento"
 * nunca é afirmada. Mês de 2020 nos testes de "completa" (sempre encerrado).
 */
const FONTES_OK = { noMes: ['Banco do Brasil (conta)'], naBase: ['Banco do Brasil (conta)'], ausentesNoMes: [] as string[] }
const PASSADO = { ano: 2020, mes: 3 }
const HOJE = new Date(2026, 10, 4)
const completo = (sobre: Partial<FinanceiroMensalIpc> = {}) => resumoFinanceiro({ periodo: PASSADO, fontesDoMes: FONTES_OK, ...sobre })

describe('classificarRetrospectiva', () => {
  it('completa só com estado Disponível, mês encerrado e nenhuma fonte ausente', () => {
    expect(classificarRetrospectiva(completo(), HOJE)).toEqual({ tipo: 'completa', motivos: [], documentosAusentes: [], emRevisao: [], outros: [] })
  })

  it('mês corrente: prévia, mesmo com tudo Disponível', () => {
    const r = classificarRetrospectiva(completo({ periodo: { ano: 2026, mes: 11 } }), HOJE)
    expect(r.tipo).toBe('previa')
    expect(r.motivos).toContain('o mês ainda não terminou')
    expect(mesEncerrado({ ano: 2026, mes: 10 }, HOJE)).toBe(true)
    expect(mesEncerrado({ ano: 2026, mes: 11 }, HOJE)).toBe(false)
  })

  it('fonte ausente no mês: prévia, com o motivo; fontes não verificadas também não são "completa"', () => {
    const r = classificarRetrospectiva(completo({ fontesDoMes: { ...FONTES_OK, naBase: ['Banco do Brasil (conta)', 'Itaú (cartão)'], ausentesNoMes: ['Itaú (cartão)'] } }), HOJE)
    expect(r.tipo).toBe('previa')
    expect(r.motivos).toEqual(['sem documento de: Itaú (cartão)'])
    expect(classificarRetrospectiva(resumoFinanceiro({ periodo: PASSADO }), HOJE).motivos).toContain('as fontes do mês não foram verificadas')
  })

  it('separa FALTA DOCUMENTO de EM REVISÃO: ambíguos são revisão, fonte ausente é documento, e uma não vira a outra', () => {
    const r = classificarRetrospectiva(completo({ fluxo: { ...resumoFinanceiro().fluxo, ambiguosQuantidade: 6, ambiguosValor: '10.00' }, fontesDoMes: { ...FONTES_OK, naBase: ['Banco do Brasil (conta)', 'Itaú (cartão)'], ausentesNoMes: ['Itaú (cartão)'] } }), HOJE)
    expect(r.tipo).toBe('previa')
    expect(r.documentosAusentes).toEqual(['Itaú (cartão)'])
    expect(r.emRevisao).toEqual(['6 movimentos ambíguos fora dos totais'])
    expect(r.outros).toEqual([])
    expect(r.motivos).toEqual(['6 movimentos ambíguos fora dos totais', 'sem documento de: Itaú (cartão)'])
    expect(classificarRetrospectiva(completo({ fluxo: { ...resumoFinanceiro().fluxo, ambiguosQuantidade: 2, ambiguosValor: '1.00' } }), HOJE).documentosAusentes).toEqual([])
  })

  it('a fonte que a competência efetiva já colocou no mês (sem ausência) deixa a leitura completa', () => {
    expect(classificarRetrospectiva(completo({ fontesDoMes: { noMes: ['Banco do Brasil (conta)', 'Itaú (cartão)'], naBase: ['Banco do Brasil (conta)', 'Itaú (cartão)'], ausentesNoMes: [] } }), HOJE).tipo).toBe('completa')
  })

  it('estado Parcial do mês (sinais do DTO): prévia com os motivos já existentes', () => {
    const r = classificarRetrospectiva(completo({ integridadePromocao: { estado: 'incompleta' } as never }), HOJE)
    expect(r.tipo).toBe('previa')
    expect(r.motivos).toContain('inclusão nos totais incompleta')
  })

  it('sem cobertura: sem dados; indeterminado: nunca completa', () => {
    expect(classificarRetrospectiva(completo({ temCobertura: false }), HOJE).tipo).toBe('sem-dados')
    const ind = classificarRetrospectiva(completo({ integridadePromocao: { estado: 'indeterminada' } as never }), HOJE)
    expect(ind.tipo).toBe('indeterminada')
  })
})

beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(window, 'aureon', {
    configurable: true,
    value: {
      financeiro: {
        despesasPorDia: vi.fn(async () => ({ periodo: PASSADO, temCobertura: true, dias: [{ data: '2020-03-09', quantidade: 1, centavos: 123456, itens: [] }], foraDoCalendario: { quantidade: 0, centavos: 0 }, totalConsumoCentavos: 123456, semFinalidade: { quantidade: 0, centavos: 0 }, fontes: FONTES_OK })),
        fluxoDoDinheiro: vi.fn(async () => ({ periodo: PASSADO, temCobertura: true, entradasCentavos: 100000, saidasCentavos: 60000, resultadoCentavos: 40000, origens: [{ id: 'salario', quantidade: 1, centavos: 100000 }], destinos: [{ id: 'categoria', categoria: 'Moradia', quantidade: 1, centavos: 60000 }], fechaEmCentavos: true, foraDoFluxo: [], ambiguos: { quantidade: 0, centavos: 0 }, fontes: FONTES_OK }))
      },
      patrimonio: { evolucao: vi.fn(async () => ({ series: [{ fonte: 'Ativos', pontos: [{ ano: 2020, mes: 3, estado: 'ok', total: '50000.00', quantidadePosicoes: 3, documentos: 1, titulares: [], composicaoPorCategoria: [], variacao: { valor: '1000.00', percentual: 2 }, semVariacao: null }] }], resumoAnual: [], semCompetencia: [] })) }
    }
  })
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'aureon')
})

describe('CartaoRetrospectiva', () => {
  it('sem dados: nenhum botão, e o texto diz que não é R$ 0,00', () => {
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={completo({ temCobertura: false })} navegar={() => undefined} />)
    expect(screen.queryByTestId('retrospectiva-mes-acao')).toBeNull()
    expect(screen.getByTestId('retrospectiva-estado').textContent).toBe('Sem dados')
    expect(document.body.textContent).toMatch(/isto não é R\$ 0,00/)
  })

  it('completa: abre o diálogo "Retrospectiva de março de 2020" com os números do resumo e o fluxo; Esc fecha e devolve o foco', async () => {
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={completo()} navegar={() => undefined} />)
    const botao = screen.getByTestId('retrospectiva-mes-acao')
    botao.focus()
    fireEvent.click(botao)
    const dialogo = await screen.findByRole('dialog')
    expect(dialogo.querySelector('h2')!.textContent).toBe('Retrospectiva de março de 2020')
    expect(screen.getByTestId('retrospectiva-selo').textContent).toBe('Mês completo')
    expect(screen.getByTestId('retro-resultado').textContent).toMatch(/R\$ 4\.331,85/)
    expect(screen.getByTestId('retro-categorias').textContent).toMatch(/Moradia/)
    expect(screen.getByTestId('retro-comparativo').textContent).toMatch(/Comparado a/)
    await waitFor(() => expect(screen.getByTestId('retro-dia-maior').textContent).toMatch(/09\/03 · R\$ 1\.234,56/))
    await waitFor(() => expect(screen.getByTestId('retro-patrimonio').textContent).toMatch(/Ativos · variação R\$ 1\.000,00/))
    await waitFor(() => screen.getByTestId('fluxo-svg'))
    expect(screen.getByTestId('retro-pendencias').textContent).toMatch(/3\s*decisões obrigatórias · 5 a conferir/)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(botao)
    expect(document.querySelector('.app-shell')).toBeNull()
  })

  it('prévia: título "Prévia", resultado parcial com o que falta, comparativo indisponível e nunca "fechado/fechamento/definitivo"', async () => {
    const parcial = completo({ fontesDoMes: { ...FONTES_OK, naBase: ['Banco do Brasil (conta)', 'Itaú (cartão)'], ausentesNoMes: ['Itaú (cartão)'] } })
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={parcial} navegar={() => undefined} />)
    expect(screen.getByTestId('retrospectiva-mes-acao').textContent).toMatch(/Ver prévia/)
    fireEvent.click(screen.getByTestId('retrospectiva-mes-acao'))
    const dialogo = await screen.findByRole('dialog')
    expect(dialogo.querySelector('h2')!.textContent).toBe('Prévia de março de 2020')
    const texto = dialogo.textContent!
    expect(texto).toMatch(/Resultado parcial/)
    expect(texto).toMatch(/Não é uma leitura completa de março/)
    expect(texto).toMatch(/sem documento de: Itaú \(cartão\)/)
    expect(screen.getByTestId('retro-comparativo').textContent).toMatch(/indisponível enquanto a leitura não está completa/)
    expect(`${texto} ${document.body.textContent}`).not.toMatch(/fechado|fechamento|definitiv/i)
  })

  it('o cartão "O que falta" mostra dois grupos distintos: Falta documento e Em revisão (com atalho para as Pendências)', async () => {
    const navegar = vi.fn()
    const resumo = completo({ fluxo: { ...resumoFinanceiro().fluxo, ambiguosQuantidade: 6, ambiguosValor: '10.00' }, fontesDoMes: { ...FONTES_OK, naBase: ['Banco do Brasil (conta)', 'Itaú (cartão)'], ausentesNoMes: ['Itaú (cartão)'] } })
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={resumo} navegar={navegar} />)
    fireEvent.click(screen.getByTestId('retrospectiva-mes-acao'))
    await screen.findByRole('dialog')
    expect(screen.getByTestId('retro-falta-documento').textContent).toMatch(/Falta documento.*Itaú \(cartão\)/)
    expect(screen.getByTestId('retro-em-revisao').textContent).toMatch(/Em revisão.*6 movimentos ambíguos/)
    fireEvent.click(screen.getByText('Revisar na Central de Pendências →'))
    expect(navegar).toHaveBeenCalledWith('pendencias')
  })

  it('Ocultar valores: nenhum "R$ número" em texto, aria-label ou title do diálogo inteiro', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={completo()} navegar={() => undefined} />)
    fireEvent.click(screen.getByTestId('retrospectiva-mes-acao'))
    await screen.findByRole('dialog')
    await waitFor(() => screen.getByTestId('fluxo-svg'))
    const raiz = screen.getByTestId('retrospectiva')
    const attrs = [...raiz.querySelectorAll('[aria-label],[title]')].map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''}`).join(' ')
    expect(`${raiz.textContent} ${attrs}`).not.toMatch(/R\$\s*\d/)
  })

  it('"Abrir a Central de Pendências" fecha o diálogo e navega, sem executar nenhuma ação financeira', async () => {
    const navegar = vi.fn()
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={completo()} navegar={navegar} />)
    fireEvent.click(screen.getByTestId('retrospectiva-mes-acao'))
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByTestId('retro-abrir-pendencias'))
    expect(navegar).toHaveBeenCalledWith('pendencias')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('o Tab fica preso dentro do diálogo', async () => {
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={completo()} navegar={() => undefined} />)
    fireEvent.click(screen.getByTestId('retrospectiva-mes-acao'))
    const dialogo = await screen.findByRole('dialog')
    const ultimo = [...dialogo.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled]), summary, [role="button"][tabindex="0"]')].at(-1)!
    ultimo.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(dialogo.contains(document.activeElement)).toBe(true)
  })
})
