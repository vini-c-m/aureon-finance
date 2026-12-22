// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FluxoRenda } from './FluxoRenda'
import type { FluxoRendaIpc, MesFluxoRendaIpc, ObterFluxoRendaInput, TipoFluxoRendaIpc } from '../../../application/ipc-contract'

type Disp = Extract<FluxoRendaIpc, { estado: 'disponivel' }>
const v = (centavos: number) => ({ valor: (centavos / 100).toFixed(2), centavos })
const VAZIO: MesFluxoRendaIpc['valores'] = { Dividendos: null, RendimentosFii: null, RendimentosAcoes: null, AluguelAcoes: null }
const mes = (n: number, estado: MesFluxoRendaIpc['estado'], d = 0, f = 0, a = 0): MesFluxoRendaIpc => {
  if (estado === 'sem-documentacao') return { mes: n, estado, valores: VAZIO, total: null, acumulado: null, variacao: null, lancamentos: [] }
  return {
    mes: n,
    estado,
    valores: { Dividendos: v(d), RendimentosFii: v(f), RendimentosAcoes: v(0), AluguelAcoes: v(a) },
    total: v(d + f + a),
    acumulado: { valor: ((d + f + a) / 100).toFixed(2), meses: 1, incluiMesParcial: estado === 'parcial' },
    variacao: null,
    lancamentos: [
      { data: `2026-${String(n).padStart(2, '0')}-05`, tipo: 'Dividendos', natureza: 'JCP', ativo: 'TEST3', valor: v(d), descricaoOriginal: 'JUROS S/ CAPITAL', fonte: 'Conta Corrente BTG › Movimentações, linha 12', titular: 'Titular Teste' },
      { data: `2026-${String(n).padStart(2, '0')}-09`, tipo: 'AluguelAcoes', natureza: 'Aluguel — IR (desconto)', ativo: 'TEST3', valor: v(a), descricaoOriginal: 'IR - BTC TEST3', fonte: 'Conta Corrente BTG › Movimentações, linha 30', titular: 'Titular Teste' }
    ]
  }
}
const DADOS: Disp = {
  estado: 'disponivel',
  ano: 2026,
  anosDisponiveis: [2025, 2026],
  titulares: ['Titular Teste'],
  temNaoAtribuido: true,
  filtroTitular: { tipo: 'consolidado' },
  tiposSelecionados: ['Dividendos', 'RendimentosFii', 'AluguelAcoes'],
  meses: Array.from({ length: 12 }, (_, i) => (i === 1 ? mes(2, 'parcial', 10000, 5000, 0) : i === 2 ? mes(3, 'completo', 20000, 6000, -1500) : mes(i + 1, 'sem-documentacao'))),
  acumulado: { total: '395.00', mesesComDado: 2, mesesParciais: 1, mesesSemDocumentacao: 10, totalDoAno: false },
  composicao: [
    { tipo: 'Dividendos', total: '300.00', participacao: 73 },
    { tipo: 'RendimentosFii', total: '110.00', participacao: 27 },
    { tipo: 'AluguelAcoes', total: '-15.00', participacao: null }
  ],
  processamentoDesatualizado: false,
  resultadoRealizado: { vigente: true, resultadoLiquido: '-120.00', ganhosRealizados: '80.00', perdasRealizadas: '200.00', quantidadeOperacoes: 3, meses: [], porTipo: [] },
  resultadoRealizadoPorTitular: false,
  aReceber: { quantidade: 2, total: '231.00' }
}
const chamadas: ObterFluxoRendaInput[] = []
const instalar = (resp: (i: ObterFluxoRendaInput) => Promise<FluxoRendaIpc>) => {
  ;(window as unknown as { aureon: unknown }).aureon = { fluxoRenda: { obter: vi.fn((i: ObterFluxoRendaInput) => (chamadas.push(i), resp(i))) } }
}
beforeEach(() => {
  chamadas.length = 0
  window.localStorage.clear()
})

describe('FluxoRenda', () => {
  it('mostra lacuna e parcial sem depender só de cor, e rotula acumulado como documentado (não total do ano)', async () => {
    instalar(async () => DADOS)
    render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-grafico')).toBeInTheDocument()
    expect(screen.getByTestId('fluxo-lacuna-1')).toHaveTextContent(/sem doc|∅/)
    expect(screen.getByTestId('fluxo-parcial-2')).toHaveTextContent(/parcial|◐/)
    expect(screen.queryByTestId('fluxo-lacuna-3')).not.toBeInTheDocument()
    expect(screen.getByTestId('fluxo-acumulado-rotulo')).toHaveTextContent('Acumulado documentado (parcial)')
    expect(screen.getByTestId('fluxo-acumulado-nota')).toHaveTextContent('10 sem documento ficam fora da soma e não valem zero')
    expect(screen.getByTestId('fluxo-acumulado-nota')).toHaveTextContent('Não é o total do ano')
    // último mês com dado é março (completo): hero comprovado
    expect(screen.getByTestId('fluxo-hero-rotulo')).toHaveTextContent('Renda recebida (comprovada)')
  })

  it('só vira "Total do ano" quando o backend declara 12/12 meses completos', async () => {
    instalar(async () => ({ ...DADOS, acumulado: { ...DADOS.acumulado, totalDoAno: true, mesesComDado: 12, mesesParciais: 0, mesesSemDocumentacao: 0 } }))
    render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-acumulado-rotulo')).toHaveTextContent('Total do ano (12/12 meses completos)')
  })

  it('clicar no mês abre o detalhamento com fonte e titular; negativo e parcial ficam sinalizados; mês sem documento diz que não é zero', async () => {
    instalar(async () => DADOS)
    render(<FluxoRenda />)
    const g = await screen.findByTestId('fluxo-grafico')
    expect(screen.getByTestId('fluxo-detalhe-vazio')).toBeInTheDocument()
    Object.defineProperty(g, 'getBoundingClientRect', { value: () => ({ left: 0, top: 0, right: 1000, bottom: 340, width: 1000, height: 340, x: 0, y: 0, toJSON: () => ({}) }) })
    // banda = (1000 - 70 - 24) / 12 ≈ 75,5; março = índice 2 → x ≈ 70 + 2,5 * 75,5
    fireEvent.click(g, { clientX: 70 + 2.5 * 75.5 })
    expect(await screen.findByTestId('fluxo-detalhe-tabela')).toBeInTheDocument()
    expect(screen.getAllByTestId('fluxo-lancamento')).toHaveLength(2)
    expect(screen.getAllByText(/linha 12/)).toHaveLength(1)
    expect(screen.getAllByText('Titular Teste').length).toBeGreaterThan(0)
    // clicar de novo no mesmo mês limpa a seleção; fevereiro (parcial) mostra o aviso
    fireEvent.click(g, { clientX: 70 + 1.5 * 75.5 })
    expect(await screen.findByTestId('fluxo-detalhe-parcial')).toHaveTextContent('parcial')
    fireEvent.click(g, { clientX: 70 + 5.5 * 75.5 })
    expect(await screen.findByTestId('fluxo-detalhe-sem-doc')).toHaveTextContent('nem zero')
  })

  it('filtros de ano, titular e tipos reconsultam o backend com o recorte pedido; nunca zera todos os tipos', async () => {
    instalar(async (i) => ({ ...DADOS, filtroTitular: i.titular, tiposSelecionados: (i.tipos ?? ['Dividendos', 'RendimentosFii', 'RendimentosAcoes', 'AluguelAcoes']) as TipoFluxoRendaIpc[] }))
    render(<FluxoRenda />)
    await screen.findByTestId('fluxo-grafico')
    fireEvent.click(screen.getByTestId('fluxo-titular-Titular Teste'))
    await waitFor(() => expect(chamadas.at(-1)!.titular).toEqual({ tipo: 'titular', nome: 'Titular Teste' }))
    fireEvent.click(screen.getByTestId('fluxo-titular-nao-atribuido'))
    await waitFor(() => expect(chamadas.at(-1)!.titular).toEqual({ tipo: 'nao-atribuido' }))
    fireEvent.click(screen.getByTestId('fluxo-ano-2025'))
    await waitFor(() => expect(chamadas.at(-1)!.ano).toBe(2025))
    fireEvent.click(screen.getByTestId('fluxo-tipo-AluguelAcoes'))
    await waitFor(() => expect(chamadas.at(-1)!.tipos).toEqual(['Dividendos', 'RendimentosFii', 'RendimentosAcoes']))
    fireEvent.click(screen.getByTestId('fluxo-tipo-RendimentosFii'))
    await waitFor(() => expect(chamadas.at(-1)!.tipos).toEqual(['Dividendos', 'RendimentosAcoes']))
    fireEvent.click(screen.getByTestId('fluxo-tipo-RendimentosAcoes'))
    await waitFor(() => expect(chamadas.at(-1)!.tipos).toEqual(['Dividendos']))
    fireEvent.click(screen.getByTestId('fluxo-tipo-Dividendos')) // último tipo: não desliga
    await new Promise((r) => setTimeout(r, 30))
    expect(chamadas.at(-1)!.tipos).toEqual(['Dividendos'])
  })

  it('resultado realizado, a receber e D3 ficam FORA da curva; por titular o resultado não é exibido', async () => {
    instalar(async () => DADOS)
    const { unmount } = render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-resultado-valor')).toHaveTextContent('Resultado líquido em 2026')
    expect(screen.getByTestId('fluxo-a-receber')).toHaveTextContent('fora de qualquer total recebido')
    // A D9 pôs o "RENDIMENTOS - ALUGUEL" de ação emprestada em "Rendimentos de ações"; só a forma de FII continua fora dos totais.
    expect(screen.getByTestId('fluxo-d3')).toHaveTextContent('de ações emprestadas entram em "Rendimentos de ações"')
    expect(screen.getByTestId('fluxo-d3')).toHaveTextContent('Só a forma de FII ("RENDIMENTOS - ALUGUEL s/ FII")')
    expect(screen.getByTestId('fluxo-d3')).toHaveTextContent('fica fora dos totais')
    expect(screen.getByTestId('fluxo-d3')).not.toHaveTextContent(/falta decidir com você|de ações emprestadas ainda não têm/i)
    // F14 (decisão do usuário, 16/10/2026): JCP/dividendo via aluguel entra em Dividendos — a nota nunca o declara fora dos totais.
    expect(screen.getByTestId('fluxo-d3')).toHaveTextContent('Dividendos e JCP recebidos via aluguel já entram em Dividendos')
    expect(screen.getByTestId('fluxo-d3')).not.toHaveTextContent(/JCP de aluguel sem alocação/i)
    expect(screen.getByTestId('fluxo-fora')).not.toContainElement(screen.getByTestId('fluxo-grafico'))
    unmount()
    instalar(async () => ({ ...DADOS, resultadoRealizadoPorTitular: true, resultadoRealizado: { vigente: false } }))
    render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-resultado-por-titular')).toHaveTextContent('não prova titular')
  })

  it('Ocultar valores mascara hero, acumulado, detalhamento e tooltip', async () => {
    window.localStorage.setItem('aureon:ocultarValores', 'true')
    instalar(async () => DADOS)
    render(<FluxoRenda />)
    await screen.findByTestId('fluxo-grafico')
    const g = screen.getByTestId('fluxo-grafico')
    Object.defineProperty(g, 'getBoundingClientRect', { value: () => ({ left: 0, top: 0, right: 1000, bottom: 340, width: 1000, height: 340, x: 0, y: 0, toJSON: () => ({}) }) })
    fireEvent.pointerMove(g, { clientX: 70 + 2.5 * 75.5 })
    fireEvent.click(g, { clientX: 70 + 2.5 * 75.5 })
    const tip = await screen.findByTestId('fluxo-tooltip')
    const textoValores = [screen.getByTestId('fluxo-hero'), screen.getByTestId('fluxo-acumulado-valor'), ...screen.getAllByText(/•/)].map((e) => e.textContent ?? '')
    for (const t of textoValores) expect(t).not.toMatch(/\d+,\d{2}/)
    // tooltip e tabela: nenhum valor monetário legível
    expect(tip.textContent).not.toMatch(/R\$ \d/)
    for (const td of await screen.findAllByTestId('fluxo-lancamento')) expect(td.textContent).not.toMatch(/R\$ \d/)
  })

  it('estados: erro técnico, identidade bloqueada e sem extrato nunca viram zero', async () => {
    instalar(async () => {
      throw new Error('falha')
    })
    const a = render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-erro')).toHaveTextContent('não significa que não tenha havido renda')
    a.unmount()
    instalar(async () => ({ estado: 'identidade-bloqueada', motivo: 'bloqueado' }))
    const b = render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-bloqueado')).toBeInTheDocument()
    b.unmount()
    instalar(async () => ({ estado: 'sem-extrato', anosDisponiveis: [] }))
    render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-sem-extrato')).toHaveTextContent('nem zero')
  })
})

/**  (concisão, fase 3): a régua dos 12 meses só desenha o estado que o contrato traz, e se recusa quando as contagens não fecham. */
describe('FluxoRenda · régua do acumulado e legenda', () => {
  it('desenha os 12 meses com o estado de cada um (parcial, completo, sem documentação)', async () => {
    instalar(async () => DADOS)
    render(<FluxoRenda />)
    const regua = await screen.findByTestId('fluxo-acumulado-regua')
    const meses = regua.querySelectorAll('li')
    expect(meses).toHaveLength(12)
    expect(meses[1]).toHaveClass('fluxo-regua__mes--parcial')
    expect(meses[2]).toHaveClass('fluxo-regua__mes--completo')
    expect(regua.querySelectorAll('.fluxo-regua__mes--sem-documentacao')).toHaveLength(10)
  })

  it('não desenha a régua quando as contagens do acumulado não batem com os meses (nunca inventa o estado)', async () => {
    instalar(async () => ({ ...DADOS, acumulado: { ...DADOS.acumulado, mesesSemDocumentacao: 9, mesesComDado: 3 } }))
    render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-acumulado-valor')).toBeInTheDocument()
    expect(screen.queryByTestId('fluxo-acumulado-regua')).not.toBeInTheDocument()
  })

  it('não desenha a régua quando a contagem de meses parciais diverge dos meses', async () => {
    instalar(async () => ({ ...DADOS, acumulado: { ...DADOS.acumulado, mesesParciais: 0 } }))
    render(<FluxoRenda />)
    expect(await screen.findByTestId('fluxo-acumulado-valor')).toBeInTheDocument()
    expect(screen.queryByTestId('fluxo-acumulado-regua')).not.toBeInTheDocument()
  })

  it('a legenda mantém visível que a lacuna não é zero e o mês parcial não é total comprovado; o texto completo fica no "i"', async () => {
    instalar(async () => DADOS)
    render(<FluxoRenda />)
    const legenda = await screen.findByTestId('fluxo-legenda')
    expect(legenda).toHaveTextContent('não é zero')
    expect(legenda).toHaveTextContent('não total comprovado')
    fireEvent.click(screen.getByRole('button', { name: 'Como ler o gráfico do fluxo de renda' }))
    expect(screen.getByRole('dialog', { name: 'Como ler o gráfico do fluxo de renda' }).textContent?.length).toBeGreaterThan(40)
  })
})

describe('FluxoRenda · intervalo sem documento', () => {
  it('Identifica o intervalo contínuo uma vez (no primeiro mês), mantendo a hachura em cada mês', async () => {
    instalar(async () => DADOS)
    render(<FluxoRenda />)
    expect((await screen.findByTestId('fluxo-lacuna-4')).textContent).toMatch(/sem doc/)
    expect(screen.getByTestId('fluxo-lacuna-5').textContent).toBe('')
    expect(screen.getByTestId('fluxo-lacuna-5').querySelector('rect')).not.toBeNull()
  })
})
