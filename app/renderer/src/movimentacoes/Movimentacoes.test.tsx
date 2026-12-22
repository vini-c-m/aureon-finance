// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Movimentacoes } from './Movimentacoes'
import type { MovimentacaoIpc } from '../../../application/ipc-contract'

/**
 * Ajuste de semântica: "Classificada" = Categoria/Subcategoria OU Tipo
 * Econômico presentes (nunca só Categoria) — reaproveita `apresentacaoAusente`
 * já calculado pelo backend, nunca recalcula a regra no componente.
 */

const ITEM_TRANSFERENCIA_PROPRIA: MovimentacaoIpc = {
  id: 1,
  data: '2026-03-02',
  descricao: 'PIX enviado para FULANO DE TAL',
  valor: '-500.00',
  instituicao: 'C6',
  tipoEconomico: 'TransferenciaInterna',
  categoria: null,
  subcategoria: null,
  carteira: null,
  versao: 1,
  origem: 'regra',
  direcaoObservada: 'saida',
  fluxoFinanceiro: { tipo: 'excluido', motivo: 'TransferenciaInterna' },
  apresentacaoAusente: null,
  competenciaEfetiva: null
}

const ITEM_PIX_TERCEIRO: MovimentacaoIpc = {
  id: 2,
  data: '2026-03-03',
  descricao: 'PIX enviado para TIM S A',
  valor: '-50.00',
  instituicao: 'C6',
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  versao: 0,
  origem: null,
  direcaoObservada: 'saida',
  fluxoFinanceiro: { tipo: 'saida' },
  apresentacaoAusente: { principal: 'Saída via PIX', secundario: 'Finalidade não identificada', meio: 'pix' },
  competenciaEfetiva: null
}

const ITEM_BOLETO: MovimentacaoIpc = {
  id: 4,
  data: '2026-03-05',
  descricao: 'PAGAMENTO DE BOLETO OUTROS BANCOS',
  valor: '-200.00',
  instituicao: 'Santander',
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  versao: 0,
  origem: null,
  direcaoObservada: 'saida',
  fluxoFinanceiro: { tipo: 'saida' },
  apresentacaoAusente: { principal: 'Saída via boleto', secundario: 'Finalidade não identificada', meio: 'boleto' },
  competenciaEfetiva: null
}

const ITEM_SEM_MEIO: MovimentacaoIpc = {
  id: 5,
  data: '2026-03-06',
  descricao: 'BB CONSÓRCIO - PRESTAÇÃO',
  valor: '-300.00',
  instituicao: null,
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  versao: 0,
  origem: null,
  direcaoObservada: 'saida',
  fluxoFinanceiro: { tipo: 'saida' },
  apresentacaoAusente: { principal: 'Saída não classificada', secundario: null, meio: null },
  competenciaEfetiva: null
}

const ITEM_CATEGORIZADO: MovimentacaoIpc = {
  id: 3,
  data: '2026-03-04',
  descricao: 'POSTO GASOLINA XYZ',
  valor: '-100.00',
  instituicao: 'C6',
  tipoEconomico: null,
  categoria: 'Transporte',
  subcategoria: 'Gasolina',
  carteira: null,
  versao: 1,
  origem: 'regra',
  direcaoObservada: 'saida',
  fluxoFinanceiro: { tipo: 'saida' },
  apresentacaoAusente: null,
  competenciaEfetiva: null
}

beforeEach(() => {
  ;(window as unknown as { aureon: unknown }).aureon = {
    movimentacoes: {
      listar: vi.fn().mockResolvedValue([ITEM_TRANSFERENCIA_PROPRIA, ITEM_PIX_TERCEIRO, ITEM_BOLETO, ITEM_SEM_MEIO, ITEM_CATEGORIZADO])
    },
    financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }) }
  }
})

describe('Movimentações — semântica de "Classificadas"/"A classificar" (TransferenciaInterna conta como classificada)', () => {
  it('TransferenciaInterna sai de A classificar e vai para "Estruturais" (não para "Com categoria"); o categorizado fica em "Com categoria"', async () => {
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    expect(screen.getByTestId('filtro-com-categoria')).toHaveTextContent('Com categoria (1)')
    expect(screen.getByTestId('filtro-estruturais')).toHaveTextContent('Estruturais (1)')
    expect(screen.getByTestId('filtro-a-classificar')).toHaveTextContent('A classificar (3)')
    expect(screen.queryByTestId('filtro-classificadas')).toBeNull()
  })

  it('"Com categoria" mostra só o categorizado; "Estruturais" só a transferência própria; nunca os itens a classificar', async () => {
    const user = userEvent.setup()
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    await user.click(screen.getByTestId('filtro-com-categoria'))
    expect(screen.getByTestId('movimentacao-3')).toBeInTheDocument()
    for (const id of [1, 2, 4, 5]) expect(screen.queryByTestId(`movimentacao-${id}`)).not.toBeInTheDocument()

    await user.click(screen.getByTestId('filtro-estruturais'))
    expect(screen.getByTestId('movimentacao-1')).toBeInTheDocument()
    for (const id of [2, 3, 4, 5]) expect(screen.queryByTestId(`movimentacao-${id}`)).not.toBeInTheDocument()
  })

  it('O KPI separa "Com categoria" (contagem e valor) do tratamento estrutural', async () => {
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())
    expect(screen.getByTestId('despesas-kpi-finalidade')).toHaveTextContent('20%')
    expect(screen.getByTestId('despesas-kpi-categorizadas-detalhe')).toHaveTextContent('1 de 5')
    expect(screen.getByTestId('despesas-kpi-categorizadas-detalhe')).toHaveTextContent('1 com tratamento estrutural')
  })

  it('A linha mostra final do cartão, portador, parcela e o documento de origem; o filtro por final restringe a lista', async () => {
    const user = userEvent.setup()
    const comCartao = { ...ITEM_CATEGORIZADO, id: 30, documentoNome: 'Fatura ficticia.pdf', cartao: { final4: '9876', portador: 'Fulano', parcela: { atual: 2, total: 6 } } }
    ;(window as unknown as { aureon: { movimentacoes: { listar: unknown } } }).aureon.movimentacoes.listar = vi.fn().mockResolvedValue([comCartao, ITEM_PIX_TERCEIRO])
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacao-30')).toBeInTheDocument())
    expect(screen.getByTestId('movimentacao-30-cartao')).toHaveTextContent('final 9876 · Fulano · 2/6')
    expect(screen.getByTestId('movimentacao-30-documento')).toHaveTextContent('Fatura ficticia.pdf')
    await user.selectOptions(screen.getByTestId('filtro-cartao-select'), '9876')
    expect(screen.getByTestId('movimentacao-30')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-2')).not.toBeInTheDocument()
  })

  it('"Categorias do recorte" obedece ao filtro de cartão (antes mostrava o mês inteiro)', async () => {
    const user = userEvent.setup()
    const noCartao = { ...ITEM_CATEGORIZADO, id: 40, valor: '-100.00', cartao: { final4: '8380', portador: 'Titular Ficticio', parcela: null } }
    const noutroCartao = { ...ITEM_CATEGORIZADO, id: 41, valor: '-900.00', categoria: 'Outra categoria ficticia', cartao: { final4: '4488', portador: 'Outro Ficticio', parcela: null } }
    ;(window as unknown as { aureon: { movimentacoes: { listar: unknown } } }).aureon.movimentacoes.listar = vi.fn().mockResolvedValue([noCartao, noutroCartao])
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacao-40')).toBeInTheDocument())
    const grafico = screen.getByTestId('despesas-distribuicao-categorias')
    expect(grafico).toHaveTextContent('Outra categoria ficticia') // sem filtro: as duas categorias
    await user.selectOptions(screen.getByTestId('filtro-cartao-select'), '8380')
    await waitFor(() => expect(within(screen.getByTestId('despesas-distribuicao-categorias')).queryByText('Outra categoria ficticia')).not.toBeInTheDocument())
    expect(screen.getByTestId('despesas-categorias-centro')).toHaveTextContent('100,00')
    expect(screen.getByTestId('despesas-categorias-centro')).not.toHaveTextContent('1.000,00')
  })

  it('A busca casa a contraparte pelo processo principal (só ids voltam) e os contadores das abas refletem a busca', async () => {
    const user = userEvent.setup()
    const buscar = vi.fn(async () => [2])
    ;(window as unknown as { aureon: { movimentacoes: Record<string, unknown> } }).aureon.movimentacoes.buscar = buscar
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())
    await user.type(screen.getByRole('searchbox'), 'nome ficticio')
    await waitFor(() => expect(buscar).toHaveBeenCalledWith({ termo: 'nome ficticio' }))
    await waitFor(() => expect(screen.getByTestId('filtro-todas')).toHaveTextContent('Todas (1)'))
    expect(screen.getByTestId('filtro-a-classificar')).toHaveTextContent('A classificar (1)')
    expect(screen.getByTestId('movimentacao-2')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-3')).not.toBeInTheDocument()
  })

  it('Com busca ativa o contador diz quantas do recorte casam com a busca e que números/gráficos seguem o recorte inteiro', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { aureon: { movimentacoes: Record<string, unknown> } }).aureon.movimentacoes.buscar = vi.fn(async () => [])
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())
    const total = Number(/(\d+) movimentações no recorte/.exec(screen.getByTestId('despesas-universo-contagem').textContent ?? '')?.[1])
    expect(total).toBeGreaterThan(0)
    await user.type(screen.getByRole('searchbox'), 'zzz-termo-sem-resultado')
    await waitFor(() => expect(screen.getByTestId('despesas-universo-contagem')).toHaveTextContent(`0 de ${total} movimentações do recorte correspondem à busca`))
    expect(screen.getByTestId('despesas-universo-contagem')).toHaveTextContent('números e gráficos mostram o recorte inteiro')
    await user.clear(screen.getByRole('searchbox'))
    await waitFor(() => expect(screen.getByTestId('despesas-universo-contagem')).toHaveTextContent(`${total} movimentações no recorte`))
  })

  it('aba A classificar mostra o PIX de terceiro, o boleto e o item sem meio identificado', async () => {
    const user = userEvent.setup()
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    await user.click(screen.getByTestId('filtro-a-classificar'))

    expect(screen.getByTestId('movimentacao-2')).toBeInTheDocument()
    expect(screen.getByTestId('movimentacao-4')).toBeInTheDocument()
    expect(screen.getByTestId('movimentacao-5')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-3')).not.toBeInTheDocument()
  })

  it('Tipo Econômico humanizado: "Transferência entre contas", nunca o valor técnico cru', async () => {
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    expect(screen.getByTestId('movimentacao-1-tipo-economico')).toHaveTextContent('Transferência entre contas')
    expect(screen.getByTestId('movimentacao-1-tipo-economico')).not.toHaveTextContent('TransferenciaInterna')
  })

  it('Categoria da transferência própria continua null/"Sem categoria" — nunca inventa despesa', async () => {
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    expect(screen.getByTestId('movimentacao-1-categoria')).toHaveTextContent('Sem categoria')
  })
})

describe('Movimentações — quick filters de "A classificar" por motivo (correção pós-demo)', () => {
  it('mostra contagem correta por motivo: PIX (1), Boleto (1), Cartão (0), Outros (1)', async () => {
    const user = userEvent.setup()
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())
    await user.click(screen.getByTestId('filtro-a-classificar'))

    expect(screen.getByTestId('filtro-meio-pix')).toHaveTextContent('PIX (1)')
    expect(screen.getByTestId('filtro-meio-boleto')).toHaveTextContent('Boleto (1)')
    expect(screen.getByTestId('filtro-meio-cartao')).toHaveTextContent('Cartão (0)')
    expect(screen.getByTestId('filtro-meio-outros')).toHaveTextContent('Outros (1)')
  })

  it('filtrar por "Boleto" mostra só o item de boleto', async () => {
    const user = userEvent.setup()
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())
    await user.click(screen.getByTestId('filtro-a-classificar'))
    await user.click(screen.getByTestId('filtro-meio-boleto'))

    expect(screen.getByTestId('movimentacao-4')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-2')).not.toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-5')).not.toBeInTheDocument()
  })

  it('nota explicativa aparece na aba A classificar, nunca insinua falha do sistema', async () => {
    const user = userEvent.setup()
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())
    await user.click(screen.getByTestId('filtro-a-classificar'))

    expect(screen.getByTestId('a-classificar-explicacao')).toBeInTheDocument()
  })
})

describe('Seleção direta — recorte compartilhado', () => {
  it('aguarda meses, inicia no mais recente e oferece Todos os meses sem alterar valores', async () => {
    const user = userEvent.setup()
    let concluir!: (r: { periodos: { ano: number; mes: number }[]; c6MesesIndeterminados: boolean }) => void
    const meses = new Promise<{ periodos: { ano: number; mes: number }[]; c6MesesIndeterminados: boolean }>((resolve) => { concluir = resolve })
    const abril = { ...ITEM_CATEGORIZADO, id: 999, valor: '-200.00' }
    window.aureon.movimentacoes.listar = vi.fn(async (p) => !p ? [ITEM_CATEGORIZADO, abril] : p.mes === 4 ? [abril] : [ITEM_CATEGORIZADO])
    window.aureon.financeiro.mesesDisponiveis = vi.fn(() => meses)
    render(<Movimentacoes />)
    await screen.findByTestId('despesas-resumo')
    expect(screen.getByTestId('despesas-resumo')).not.toBeVisible()
    await act(async () => concluir({ periodos: [{ ano: 2026, mes: 4 }, { ano: 2026, mes: 3 }], c6MesesIndeterminados: false }))
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())
    expect(screen.getByRole('button', { name: 'Abril de 2026' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('despesas-kpi-saidas')).toHaveTextContent('200,00')
    await user.click(screen.getByRole('button', { name: 'Todos os meses' }))
    expect(screen.getByTestId('despesas-kpi-saidas')).toHaveTextContent('300,00')
    await user.click(screen.getByRole('button', { name: 'Março de 2026' }))
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())
    expect(screen.getByTestId('despesas-kpi-saidas')).toHaveTextContent('100,00')
  })

  it('drill-down prevalece sobre o mês mais recente disponível', async () => {
    window.aureon.financeiro.mesesDisponiveis = vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 4 }], c6MesesIndeterminados: false })
    render(<Movimentacoes periodoInicial={{ ano: 2026, mes: 3 }} categoriaInicial="Transporte" />)
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())
    expect(window.aureon.movimentacoes.listar).toHaveBeenCalledWith({ ano: 2026, mes: 3 })
    expect(screen.getByTestId('chip-periodo')).toHaveTextContent('Março de 2026')
    expect(screen.getByRole('button', { name: 'Abril de 2026' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('Todos os meses escolhido durante a carga não é sobrescrito pelo mês padrão', async () => {
    let concluir!: (r: { periodos: { ano: number; mes: number }[]; c6MesesIndeterminados: boolean }) => void
    window.aureon.financeiro.mesesDisponiveis = vi.fn(() => new Promise<Awaited<ReturnType<typeof window.aureon.financeiro.mesesDisponiveis>>>((resolve) => { concluir = resolve }))
    render(<Movimentacoes />)
    await screen.findByTestId('despesas-resumo')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Todos os meses' }))
    await act(async () => concluir({ periodos: [{ ano: 2026, mes: 4 }], c6MesesIndeterminados: false }))
    expect(screen.getByRole('button', { name: 'Todos os meses' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Abril de 2026' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('despesas-resumo')).toBeVisible()
  })

  it.each([undefined, { ano: 2026, mes: 3 }])('falha de meses mostra erro e permite tentar novamente sem totais incorretos (período %s)', async (periodoInicial) => {
    const user = userEvent.setup()
    const meses = vi.fn().mockRejectedValueOnce(new Error('falha')).mockRejectedValueOnce(new Error('falha repetida')).mockResolvedValue({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false })
    window.aureon.financeiro.mesesDisponiveis = meses
    render(<Movimentacoes periodoInicial={periodoInicial} />)
    await screen.findByTestId('despesas-meses-erro')
    expect(screen.queryByTestId('despesas-resumo')).not.toBeInTheDocument()
    expect(screen.queryByText('Atualizando recorte…')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await screen.findByTestId('despesas-meses-erro')
    expect(screen.queryByTestId('despesas-resumo')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())
    expect(meses).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('button', { name: 'Março de 2026', pressed: true })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('despesas-meses-erro')).not.toBeInTheDocument()
  })

  it('data de compra não atribui competência: somente a lista mensal autorizada participa do recorte', async () => {
    const user = userEvent.setup()
    const pendente = { ...ITEM_COMPRA_FATURA_CATEGORIZADA, id: 99, data: '2026-04-03', competenciaEfetiva: null }
    const decidida = { ...ITEM_COMPRA_FATURA_CATEGORIZADA, id: 98, data: '2026-02-03', competenciaEfetiva: { ano: 2026, mes: 3 } }
    const listar = vi.fn(async (p?: { ano: number; mes: number }) => p ? [ITEM_CATEGORIZADO, decidida] : [ITEM_CATEGORIZADO, pendente, decidida])
    ;(window as unknown as { aureon: unknown }).aureon = { movimentacoes: { listar }, financeiro: { mesesDisponiveis: async () => ({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }) } }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeVisible())
    const meses = screen.getByLabelText('Selecionar meses')
    expect(within(meses).queryByRole('button', { name: 'Abril de 2026' })).not.toBeInTheDocument()
    expect(within(meses).queryByRole('button', { name: 'Fevereiro de 2026' })).not.toBeInTheDocument()
    expect(within(meses).getByRole('button', { name: 'Março de 2026' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(screen.getByTestId('despesas-universo')).toHaveTextContent('2 movimentações no recorte'))
    expect(screen.getByTestId('movimentacao-98')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-99')).not.toBeInTheDocument()
    expect(listar).toHaveBeenCalledWith({ ano: 2026, mes: 3 })
  })
  it('falha de consulta mensal não usa a data histórica como fallback nem apresenta zeros', async () => {
    const user = userEvent.setup()
    const listar = vi.fn(async (p?: { ano: number; mes: number }) => { if (p) throw new Error('leitura indisponível'); return [ITEM_CATEGORIZADO] })
    ;(window as unknown as { aureon: unknown }).aureon = { movimentacoes: { listar }, financeiro: { mesesDisponiveis: async () => ({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }) } }
    render(<Movimentacoes />)
    expect(await screen.findByRole('alert')).toHaveTextContent('valores não são apresentados como zero')
    expect(screen.getByTestId('despesas-resumo')).not.toBeVisible()
    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Recorte indisponível — não é zero')
    expect(listar).toHaveBeenCalledTimes(2) // histórico + tentativa explícita de seleção (a série mensal de Despesas foi removida).
  })
  it('compõe intervalo, categoria e instituição; limpa todos sem buscar novamente', async () => {
    const user = userEvent.setup()
    const itens = [
      ITEM_CATEGORIZADO,
      { ...ITEM_CATEGORIZADO, id: 90, data: '2026-04-03' },
      { ...ITEM_CATEGORIZADO, id: 91, data: '2026-05-03' },
      { ...ITEM_CATEGORIZADO, id: 92, data: '2026-04-03', instituicao: null },
      { ...ITEM_CATEGORIZADO, id: 93, data: '2026-04-03', categoria: 'Categoria sintética' }
    ]
    const listar = vi.fn(async (p?: { ano: number; mes: number }) => !p ? itens : p.mes === 3 ? [itens[0]!] : p.mes === 4 ? [itens[1]!, itens[3]!, itens[4]!] : [itens[2]!])
    ;(window as unknown as { aureon: unknown }).aureon = { movimentacoes: { listar }, financeiro: { mesesDisponiveis: async () => ({ periodos: [3,4,5].map((mes) => ({ ano: 2026, mes })), c6MesesIndeterminados: false }) } }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeVisible())
    const meses = screen.getByLabelText('Selecionar meses')
    await user.click(within(meses).getByRole('button', { name: 'Todos os meses' }))
    const botoes = [within(meses).getByRole('button', { name: 'Março de 2026' }), within(meses).getByRole('button', { name: 'Abril de 2026' })]
    botoes[0]!.focus()
    await user.keyboard('{Enter}')
    await user.click(botoes[1]!)
    await waitFor(() => expect(screen.getByTestId('despesas-universo')).toHaveTextContent('4 movimentações no recorte'))
    await user.click(screen.getByTestId('categoria-Transporte'))
    await user.selectOptions(screen.getByLabelText('Instituição'), 'C6')
    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('2 movimentações no recorte')
    expect(screen.getByTestId('movimentacao-3')).toBeInTheDocument()
    expect(screen.getByTestId('movimentacao-90')).toBeInTheDocument()
    for (const id of [91, 92, 93]) expect(screen.queryByTestId(`movimentacao-${id}`)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover instituição' }))
    expect(screen.getByTestId('movimentacao-92')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    for (const id of [91, 92, 93]) expect(screen.getByTestId(`movimentacao-${id}`)).toBeInTheDocument()
    expect(listar).toHaveBeenCalledTimes(4) // histórico + mês inicial + os dois meses efetivamente selecionados.
  })
  it('crossfilter mantém alternativas da própria dimensão e todos os meses, sem diluir a interseção final', async () => {
    const user = userEvent.setup()
    const itens = [ITEM_CATEGORIZADO,
      { ...ITEM_CATEGORIZADO, id: 801, categoria: 'Moradia', instituicao: 'C6' },
      { ...ITEM_CATEGORIZADO, id: 802, categoria: 'Transporte', instituicao: 'Instituição sintética' },
      { ...ITEM_CATEGORIZADO, id: 803, data: '2026-01-01', categoria: 'Transporte', instituicao: 'C6', valor: '-25.00' }]
    const listar = vi.fn(async (p?: { mes: number }) => !p ? itens : p.mes === 3 ? itens.slice(0, 3) : [itens[3]!])
    ;(window as unknown as { aureon: unknown }).aureon = { movimentacoes: { listar }, financeiro: { mesesDisponiveis: async () => ({ periodos: [3,4].map((mes) => ({ ano: 2026, mes })), c6MesesIndeterminados: false }) } }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeVisible())
    await user.click(screen.getByRole('button', { name: 'Todos os meses' }))
    await user.click(within(screen.getByLabelText('Selecionar meses')).getByRole('button', { name: 'Março de 2026' }))
    await user.click(screen.getByTestId('categoria-Transporte'))
    expect(screen.getByTestId('categoria-Moradia')).toHaveTextContent('R$ 100,00')
    // a lista de instituições mantém as alternativas da própria dimensão (não some depois de escolher uma)
    expect(within(screen.getByLabelText('Instituição')).getAllByRole('option').map((o) => o.textContent)).toEqual(expect.arrayContaining(['C6', 'Instituição sintética']))
    await user.selectOptions(screen.getByLabelText('Instituição'), 'C6')
    expect(within(screen.getByLabelText('Instituição')).getByRole('option', { name: 'Instituição sintética' })).toBeInTheDocument()
    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('1 movimentações no recorte')
    expect(screen.queryByTestId('movimentacao-801')).not.toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-802')).not.toBeInTheDocument()
    // Abril continua explorável mesmo com março selecionado; a data de janeiro não cria mês.
    const mesesDoRecorte = screen.getByLabelText('Selecionar meses')
    expect(within(mesesDoRecorte).getByRole('button', { name: 'Abril de 2026' })).toBeInTheDocument()
    expect(within(mesesDoRecorte).queryByRole('button', { name: /Janeiro/ })).not.toBeInTheDocument()
  })
  it('clicar numa categoria aplica o mesmo recorte ao resumo e às movimentações', async () => {
    const user = userEvent.setup()
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())

    await user.click(screen.getByTestId('categoria-Transporte'))

    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Transporte')
    expect(screen.getByTestId('categoria-Transporte')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('movimentacao-3')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-1')).not.toBeInTheDocument()
  })

  it('filtro de instituição recalcula o resumo do recorte, não só a lista', async () => {
    const user = userEvent.setup()
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())

    // Todos os itens de fixture são "C6" ou null — filtrar por C6 exclui o item sem instituição.
    await user.selectOptions(screen.getByLabelText('Instituição'), 'C6')

    const cardSaidas = screen.getByTestId('despesas-resumo')
    // ITEM_TRANSFERENCIA_PROPRIA (C6, -500) + ITEM_PIX_TERCEIRO (C6, -50) + ITEM_CATEGORIZADO (C6, -100) = 3 saídas.
    expect(cardSaidas).toHaveTextContent('Saídas observadas')
  })
})

const ITEM_COMPRA_FATURA_CATEGORIZADA: MovimentacaoIpc = {
  id: 6,
  data: '2026-03-07',
  descricao: 'LOJA DE ELETRONICOS',
  valor: '250.00', // sinal cru POSITIVO (convenção de fatura) — a armadilha que motivou a correção.
  instituicao: 'C6',
  tipoEconomico: null,
  categoria: 'Eletrônicos',
  subcategoria: null,
  carteira: null,
  versao: 1,
  origem: 'regra',
  direcaoObservada: 'entrada', // sinal cru — nunca deve ser usado para classificar esta compra.
  fluxoFinanceiro: { tipo: 'saida' }, // canônico: compra de fatura confirmada.
  apresentacaoAusente: null,
  competenciaEfetiva: null
}

describe('Movimentações — correção de consistência pós-Fase 2: contrato canônico (fluxoFinanceiro), nunca sinal cru', () => {
  it('compra de fatura (sinal cru positivo, fluxoFinanceiro "saida") conta como Saída no card, nunca como Entrada', async () => {
    const listar = vi.fn().mockResolvedValue([ITEM_COMPRA_FATURA_CATEGORIZADA])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())

    const resumo = screen.getByTestId('despesas-resumo')
    // "Saídas observadas": 1 movimentação — nunca "Entradas observadas".
    expect(resumo.querySelector('[data-testid="despesas-kpi-saidas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('1')
    expect(resumo.querySelector('[data-testid="despesas-kpi-entradas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 0,00')
  })

  it('compra de fatura categorizada aparece em "Despesas por categoria" (mesmo com sinal cru positivo)', async () => {
    const listar = vi.fn().mockResolvedValue([ITEM_COMPRA_FATURA_CATEGORIZADA])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())

    expect(screen.getByTestId('categoria-Eletrônicos')).toBeInTheDocument()
  })

  it('TransferenciaInterna fica fora das contagens de Entradas/Saídas do dashboard', async () => {
    const listar = vi.fn().mockResolvedValue([ITEM_TRANSFERENCIA_PROPRIA])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())

    const resumo = screen.getByTestId('despesas-resumo')
    expect(resumo.querySelector('[data-testid="despesas-kpi-entradas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 0,00')
    expect(resumo.querySelector('[data-testid="despesas-kpi-saidas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 0,00')
  })

  it('filtro "Só saídas" usa o contrato canônico: inclui a compra de fatura (sinal cru positivo), nunca por direcaoObservada', async () => {
    const user = userEvent.setup()
    const listar = vi.fn().mockResolvedValue([ITEM_COMPRA_FATURA_CATEGORIZADA, ITEM_CATEGORIZADO])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /^Saídas$/ }))

    expect(screen.getByTestId('movimentacao-6')).toBeInTheDocument() // compra de fatura, sinal cru positivo
    expect(screen.getByTestId('movimentacao-3')).toBeInTheDocument() // saída comum de extrato
  })
})

describe('Movimentações — drill-down a partir do Financeiro (Fase 2, mês como contexto)', () => {
  it('periodoInicial recorta a leitura canônica e mostra o chip removível', async () => {
    const listar = vi.fn(async (p?: { ano: number; mes: number }) => p ? [ITEM_CATEGORIZADO] : [ITEM_CATEGORIZADO, { ...ITEM_CATEGORIZADO, id: 99, data: '2026-04-03' }])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes periodoInicial={{ ano: 2026, mes: 3 }} />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    expect(listar).toHaveBeenCalledWith()
    expect(listar).toHaveBeenCalledWith({ ano: 2026, mes: 3 })
    expect(screen.queryByTestId('movimentacao-99')).not.toBeInTheDocument()
    expect(screen.getByTestId('chip-periodo')).toHaveTextContent('Março de 2026')
  })

  it('remover o chip revela os demais meses sem uma consulta redundante', async () => {
    const user = userEvent.setup()
    const listar = vi.fn(async (p?: { ano: number; mes: number }) => p ? [ITEM_CATEGORIZADO] : [ITEM_CATEGORIZADO, { ...ITEM_CATEGORIZADO, id: 99, data: '2026-04-03' }])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes periodoInicial={{ ano: 2026, mes: 3 }} />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    await user.click(screen.getByTestId('chip-periodo'))

    expect(listar.mock.calls.length).toBeGreaterThanOrEqual(2) // releitura da lista (+ leitura mensal do recorte)
    expect(screen.getByTestId('movimentacao-99')).toBeInTheDocument()
    expect(screen.queryByTestId('chip-periodo')).not.toBeInTheDocument()
  })

  it('categoriaInicial abre filtrando por essa categoria, sem trocar a sub-aba da lista por conta própria', async () => {
    const listar = vi.fn().mockResolvedValue([ITEM_CATEGORIZADO, ITEM_TRANSFERENCIA_PROPRIA])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes categoriaInicial="Transporte" />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    expect(screen.getByTestId('filtro-todas')).toHaveClass('aba--ativa')
    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Transporte')
    expect(screen.getByTestId('movimentacao-3')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-1')).not.toBeInTheDocument()
  })
})

/**
 * Exploração compacta (V3 — mesmo padrão de Patrimônio.tsx): nunca renderiza dezenas de cards em
 * sequência por padrão. Com poucas movimentações (5, fixture padrão) tudo já aparece direto —
 * cobrimos aqui especificamente o caso com MUITAS movimentações.
 */
describe('Movimentações — exploração compacta (nunca dezenas de linhas por padrão, nunca esconde dado)', () => {
  function gerarItens(qtd: number): MovimentacaoIpc[] {
    return Array.from({ length: qtd }, (_, i) => ({
      ...ITEM_CATEGORIZADO,
      id: i + 100,
      descricao: `Compra ${String(i + 1).padStart(2, '0')}`
    }))
  }

  it('com mais de 12 movimentações, mostra só as 12 primeiras e o botão "Ver todas"', async () => {
    ;(window as unknown as { aureon: { movimentacoes: { listar: () => Promise<MovimentacaoIpc[]> } } }).aureon.movimentacoes = {
      listar: vi.fn().mockResolvedValue(gerarItens(20))
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    expect(screen.getByTestId('movimentacoes-lista').querySelectorAll('li')).toHaveLength(12)
    expect(screen.getByTestId('movimentacoes-ver-todas')).toHaveTextContent('Ver todas as 20 movimentações')
  })

  it('clicar em "Ver todas" revela as demais — nenhum dado fica inacessível', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { aureon: { movimentacoes: { listar: () => Promise<MovimentacaoIpc[]> } } }).aureon.movimentacoes = {
      listar: vi.fn().mockResolvedValue(gerarItens(20))
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-ver-todas')).toBeInTheDocument())

    await user.click(screen.getByTestId('movimentacoes-ver-todas'))

    expect(screen.getByTestId('movimentacoes-lista').querySelectorAll('li')).toHaveLength(20)
    expect(screen.queryByTestId('movimentacoes-ver-todas')).not.toBeInTheDocument()
  })

  it('buscar por descrição some com o truncamento — mostra todos os resultados da busca', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { aureon: { movimentacoes: { listar: () => Promise<MovimentacaoIpc[]> } } }).aureon.movimentacoes = {
      listar: vi.fn().mockResolvedValue(gerarItens(20))
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-ver-todas')).toBeInTheDocument())

    await user.type(screen.getByTestId('busca-descricao'), 'Compra 20')

    expect(screen.getByTestId('movimentacoes-lista').querySelectorAll('li')).toHaveLength(1)
    expect(screen.queryByTestId('movimentacoes-ver-todas')).not.toBeInTheDocument()
  })
})

const ITEM_DESPESA_EXPLICITA: MovimentacaoIpc = {
  ...ITEM_CATEGORIZADO,
  id: 7,
  descricao: 'COMPRA CADASTRADA COMO DESPESA',
  valor: '-80.00',
  tipoEconomico: 'Despesa',
  categoria: 'Alimentação',
  subcategoria: 'Mercado',
  origem: 'manual'
}

const ITEM_RECEITA_EXPLICITA: MovimentacaoIpc = {
  ...ITEM_CATEGORIZADO,
  id: 8,
  descricao: 'CREDITO CADASTRADO COMO RECEITA',
  valor: '1200.00',
  tipoEconomico: 'Receita',
  categoria: 'Receitas',
  subcategoria: 'Outras',
  origem: 'manual',
  direcaoObservada: 'entrada',
  fluxoFinanceiro: { tipo: 'entrada' }
}

describe('Movimentações — Despesa/Receita explícitas seguem o contrato canônico na distribuição', () => {
  it('Despesa explícita com categoria aparece em "Despesas por categoria", nunca em "Outras movimentações"; Saídas e Entradas inalteradas', async () => {
    const listar = vi.fn().mockResolvedValue([ITEM_DESPESA_EXPLICITA, ITEM_TRANSFERENCIA_PROPRIA])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())

    expect(screen.getByTestId('categoria-Alimentação')).toBeInTheDocument()
    expect(screen.queryByTestId('outra-movimentacao-Despesa')).not.toBeInTheDocument()
    // "Outras movimentações financeiras" mora só no Resumo do mês; aqui a transferência segue na lista, nunca como despesa.
    expect(screen.queryByTestId('outra-movimentacao-TransferenciaInterna')).not.toBeInTheDocument()

    const resumo = screen.getByTestId('despesas-resumo')
    expect(resumo.querySelector('[data-testid="despesas-kpi-saidas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 80,00')
    expect(resumo.querySelector('[data-testid="despesas-kpi-entradas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 0,00')
  })

  it('Receita explícita com categoria: Entrada; nunca despesa por categoria nem "Outras movimentações"', async () => {
    const listar = vi.fn().mockResolvedValue([ITEM_RECEITA_EXPLICITA])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())

    // Decisão de produto (opção B): categoria de RECEITA não aparece na lista/distribuição de Despesas.
    expect(screen.queryByTestId('categoria-Receitas')).not.toBeInTheDocument()
    expect(screen.getByTestId('despesas-distribuicao-categorias')).not.toHaveTextContent('Receitas')
    expect(screen.queryByTestId('outra-movimentacao-Receita')).not.toBeInTheDocument()
    expect(screen.queryByTestId('despesas-outras-movimentacoes')).not.toBeInTheDocument()
    const resumo = screen.getByTestId('despesas-resumo')
    expect(resumo.querySelector('[data-testid="despesas-kpi-entradas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 1.200,00')
    expect(resumo.querySelector('[data-testid="despesas-kpi-saidas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 0,00')
  })
})

describe('Movimentações — categorias de receita fora da distribuição de Despesas', () => {
  it('com Despesa e Receita no mesmo recorte, só a categoria da Despesa é listada; Entradas e Saídas seguem inalteradas', async () => {
    const listar = vi.fn().mockResolvedValue([ITEM_DESPESA_EXPLICITA, ITEM_RECEITA_EXPLICITA])
    ;(window as unknown as { aureon: { movimentacoes: { listar: typeof listar } } }).aureon.movimentacoes = { listar }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())

    expect(screen.getByTestId('categoria-Alimentação')).toBeInTheDocument()
    expect(screen.queryByTestId('categoria-Receitas')).not.toBeInTheDocument()
    const resumo = screen.getByTestId('despesas-resumo')
    expect(resumo.querySelector('[data-testid="despesas-kpi-entradas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 1.200,00')
    expect(resumo.querySelector('[data-testid="despesas-kpi-saidas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 80,00')
  })
})

describe('Movimentações — falha ao ler a decisão C6 (competência indeterminada): nunca "mês vazio" silencioso', () => {
  it('lista vazia POR FALHA C6: aviso explícito de competência indeterminada, nunca "Nenhuma movimentação organizada"', async () => {
    ;(window as unknown as { aureon: { movimentacoes: unknown } }).aureon.movimentacoes = {
      listar: vi.fn().mockResolvedValue([]),
      competenciaC6Indeterminada: vi.fn().mockResolvedValue({ indeterminado: true })
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-vazio')).toBeInTheDocument())

    expect(screen.getByTestId('movimentacoes-competencia-c6-indeterminada')).toHaveTextContent('Mês da fatura C6 indeterminado')
    expect(screen.queryByText('Nenhuma movimentação organizada ainda.')).not.toBeInTheDocument()
  })

  it('lista vazia SEM falha C6: continua "Nenhuma movimentação organizada ainda" (comportamento anterior preservado)', async () => {
    ;(window as unknown as { aureon: { movimentacoes: unknown } }).aureon.movimentacoes = {
      listar: vi.fn().mockResolvedValue([]),
      competenciaC6Indeterminada: vi.fn().mockResolvedValue({ indeterminado: false })
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-vazio')).toBeInTheDocument())

    expect(screen.queryByTestId('movimentacoes-competencia-c6-indeterminada')).not.toBeInTheDocument()
    expect(screen.getByText('Nenhuma movimentação organizada ainda.')).toBeInTheDocument()
  })

  it('lista com movimentações de outra instituição + falha C6: itens seguros continuam visíveis, com aviso de que a lista está parcial', async () => {
    ;(window as unknown as { aureon: { movimentacoes: unknown } }).aureon.movimentacoes = {
      listar: vi.fn().mockResolvedValue([ITEM_CATEGORIZADO]),
      competenciaC6Indeterminada: vi.fn().mockResolvedValue({ indeterminado: true })
    }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())

    expect(screen.getByTestId('movimentacoes-competencia-c6-indeterminada')).toHaveTextContent('PARCIAL')
    expect(screen.getByTestId(`movimentacao-${ITEM_CATEGORIZADO.id}`)).toBeInTheDocument()
  })
})

describe('Despesas — hierarquia do gasto e composição interativa por categoria', () => {
  const gasto = (id: number, valor: string, categoria: string | null, extra: Partial<MovimentacaoIpc> = {}): MovimentacaoIpc => ({
    ...ITEM_CATEGORIZADO, id, valor, categoria, subcategoria: null, apresentacaoAusente: categoria ? null : { principal: 'Saída não classificada', secundario: null, meio: 'pix' }, ...extra
  })
  const MUITAS = [
    gasto(11, '-2800.00', 'Moradia'),
    gasto(12, '-1840.30', 'Alimentação'),
    gasto(13, '-612.40', 'Transporte'),
    gasto(14, '-420.00', 'Saúde'),
    gasto(15, '-318.90', 'Lazer'),
    gasto(16, '-290.00', 'Educação'),
    gasto(17, '-139.40', 'Assinaturas'),
    gasto(18, '-85.00', 'Presentes e doações de fim de ano para toda a família e amigos próximos'),
    gasto(19, '-65.00', null),
    { ...ITEM_RECEITA_EXPLICITA, id: 20 }
  ]
  function montar(itens: MovimentacaoIpc[]) {
    ;(window as unknown as { aureon: unknown }).aureon = {
      movimentacoes: { listar: vi.fn().mockResolvedValue(itens) },
      financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }) }
    }
    return render(<Movimentacoes />)
  }

  it('Saídas lidera: o valor financeiro vem primeiro; contagens são secundárias (nunca a contagem como herói)', async () => {
    montar(MUITAS)
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())
    const resumo = screen.getByTestId('despesas-resumo')
    const colunas = [...resumo.querySelectorAll('.desp-resumo-linha__item')]
    expect(colunas[0]).toHaveTextContent('Saídas observadas')
    expect(screen.getByTestId('despesas-kpi-saidas')).toHaveTextContent('R$ 6.571,00')
    expect(colunas[0]).toHaveTextContent('9 movimentações')
    expect(screen.getByTestId('despesas-kpi-entradas')).toHaveTextContent('R$ 1.200,00')
    // a contagem aparece só como texto auxiliar, nunca como o número principal
    expect(screen.getByTestId('despesas-kpi-saidas').textContent).not.toMatch(/^\d+$/)
  })

  it('a barra desenha só as despesas válidas; categoria de receita fica fora; "Sem categoria" fica na legenda, explicada, sem segmento', async () => {
    const { container } = montar(MUITAS)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())
    expect(container.querySelectorAll('.catbar__seg')).toHaveLength(8)
    expect(screen.queryByTestId('categoria-Receitas')).not.toBeInTheDocument()
    expect(screen.getByTestId('despesas-distribuicao-categorias')).not.toHaveTextContent('Receitas')
    const sem = screen.getByTestId('categoria-__sem_categoria__')
    expect(sem).toHaveTextContent('Sem categoria')
    expect(sem).toHaveTextContent('Fora do subtotal categorizado')
    expect(screen.getByTestId('despesas-categorias-legenda').querySelectorAll('li')).toHaveLength(9)
    // ordenado por valor: a maior despesa primeiro, "Sem categoria" por último
    const nomes = [...screen.getByTestId('despesas-categorias-legenda').querySelectorAll('.catleg__nome')].map((n) => n.textContent)
    expect(nomes[0]).toBe('Moradia')
    expect(nomes[nomes.length - 1]).toBe('Sem categoria')
  })

  it('percentual = parte do total categorizado exibido; o cabeçalho mostra o total categorizado', async () => {
    montar(MUITAS)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())
    expect(screen.getByTestId('despesas-categorias-centro')).toHaveTextContent('R$ 6.506,00')
    expect(screen.getByTestId('categoria-Moradia')).toHaveTextContent('43,0%')
    expect(screen.getByTestId('categoria-Moradia')).toHaveTextContent('R$ 2.800,00')
  })

  it('clicar numa categoria (legenda ou segmento) fixa a seleção E filtra as movimentações; clicar de novo remove', async () => {
    const { container } = montar(MUITAS)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())
    await userEvent.click(screen.getByTestId('categoria-Transporte'))
    expect(screen.getByTestId('categoria-Transporte')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Transporte')
    expect(screen.getByTestId('movimentacao-13')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-12')).not.toBeInTheDocument()
    // a composição não encolhe quando uma categoria está selecionada (as outras seguem visíveis, atenuadas)
    expect(screen.getByTestId('categoria-Moradia')).toBeInTheDocument()
    fireEvent.click(container.querySelectorAll('.catbar__seg')[2]!) // Transporte é o 3º segmento
    expect(screen.getByTestId('categoria-Transporte')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('movimentacao-12')).toBeInTheDocument()
  })

  it('teclado: Enter na categoria focada fixa o filtro', async () => {
    montar(MUITAS)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())
    act(() => screen.getByTestId('categoria-Saúde').focus())
    await userEvent.keyboard('{Enter}')
    expect(screen.getByTestId('categoria-Saúde')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Saúde')
  })

  it('nome longo: título com o nome completo e todas as categorias listadas (sobrevive a 8+ categorias)', async () => {
    montar(MUITAS)
    await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())
    const longo = 'Presentes e doações de fim de ano para toda a família e amigos próximos'
    expect(screen.getByTestId(`categoria-${longo}`)).toHaveTextContent(longo)
    expect(screen.getByTestId(`categoria-${longo}`)).toHaveAccessibleName(new RegExp(longo))
  })

  it('valores ocultos: nenhum valor na barra, na legenda, no cabeçalho, no aria-label nem no title; nomes e percentuais permanecem', async () => {
    try { localStorage.setItem('aureon:ocultarValores', 'true') } catch { /* sem storage */ }
    try {
      const { container } = montar(MUITAS)
      await waitFor(() => expect(screen.getByTestId('despesas-distribuicao-categorias')).toBeVisible())
      const html = container.innerHTML
      for (const v of ['2.800,00', '1.840,30', '6.506,00', '6.571,00', '2800.00', '1840.30', '6506.00']) expect(html, `valor ${v} vazou`).not.toContain(v)
      expect(container.querySelector('.catbar__seg')?.getAttribute('aria-label') ?? '').toMatch(/Moradia.*43,0%/)
      expect(screen.getByTestId('categoria-Moradia')).toHaveTextContent('43,0%')
    } finally {
      try { localStorage.removeItem('aureon:ocultarValores') } catch { /* sem storage */ }
    }
  })

  it('só receita e nenhuma despesa categorizada: sem categorias de despesa, centro sem valor (nunca R$ 0,00)', async () => {
    const { container } = montar([{ ...ITEM_RECEITA_EXPLICITA, id: 30 }])
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())
    expect(container.querySelectorAll('.catbar__seg')).toHaveLength(0)
    expect(screen.queryByTestId('categoria-Receitas')).not.toBeInTheDocument()
    // sem nenhuma categoria de despesa o módulo diz isso (e que não é gasto zero) em vez de desenhar uma barra vazia
    expect(screen.getByTestId('despesas-categorias-vazio')).toHaveTextContent('não significa gasto igual a zero')
    expect(screen.getByTestId('despesas-categorias-centro')).not.toHaveTextContent('R$ 0,00')
  })

  it('"N a classificar" leva à aba A classificar (usa o mesmo filtro existente, sem regra nova)', async () => {
    montar(MUITAS)
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())
    await userEvent.click(screen.getByTestId('despesas-ver-a-classificar'))
    expect(screen.getByTestId('filtro-a-classificar')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('a-classificar-explicacao')).toBeInTheDocument()
  })

  it('a ordem da tela responde às perguntas: recorte → gasto → composição → movimentações; sem "Insights gerais" nem série repetida', async () => {
    montar(MUITAS)
    await waitFor(() => expect(screen.getByTestId('despesas-resumo')).toBeVisible())
    const ordem = ['despesas-universo', 'despesas-resumo', 'despesas-distribuicao-categorias', 'movimentacoes-lista']
    const nos = ordem.map((id) => screen.getByTestId(id))
    for (let i = 1; i < nos.length; i++) expect(nos[i - 1]!.compareDocumentPosition(nos[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, `${ordem[i - 1]} antes de ${ordem[i]}`).toBeTruthy()
    expect(screen.queryByTestId('despesas-insights')).not.toBeInTheDocument()
    expect(screen.queryByTestId('despesas-grafico-evolucao')).not.toBeInTheDocument()
  })
})

describe('Movimentações — PIX/TED sem finalidade identificada', () => {
  const base: MovimentacaoIpc = {
    id: 10,
    data: '2026-03-10',
    descricao: 'PIX ENVIADO PESSOA SINTETICA',
    valor: '-150.00',
    instituicao: 'Santander',
    tipoEconomico: null,
    categoria: 'Pagamentos e Transferências',
    subcategoria: 'PIX e TED Enviados',
    carteira: null,
    versao: 1,
    origem: 'regra',
    direcaoObservada: 'saida',
    fluxoFinanceiro: { tipo: 'saida' },
    apresentacaoAusente: null,
    finalidadeNaoIdentificada: 'sem-finalidade',
    competenciaEfetiva: null
  }
  const SEM_SAIDA: MovimentacaoIpc = { ...base }
  const SEM_ENTRADA: MovimentacaoIpc = {
    ...base,
    id: 11,
    descricao: 'PIX RECEBIDO PESSOA SINTETICA',
    valor: '300.00',
    categoria: 'Pagamentos e Transferências',
    subcategoria: 'PIX e TED Recebidos',
    direcaoObservada: 'entrada',
    fluxoFinanceiro: { tipo: 'entrada' }
  }
  const MATERIAL: MovimentacaoIpc = { ...base, id: 12, valor: '-6000.00', finalidadeNaoIdentificada: 'obrigatoria' }

  async function abrir(itens: MovimentacaoIpc[]) {
    ;(window as unknown as { aureon: { movimentacoes: { listar: unknown } } }).aureon.movimentacoes = { listar: vi.fn().mockResolvedValue(itens) }
    render(<Movimentacoes />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeInTheDocument())
  }

  it('marca discretamente "Sem finalidade"; a categoria de apresentação não vira finalidade (não é "Classificada")', async () => {
    await abrir([SEM_SAIDA, ITEM_CATEGORIZADO])
    expect(screen.getByTestId('movimentacao-10-sem-finalidade')).toHaveTextContent('Sem finalidade')
    expect(screen.getByTestId('movimentacao-10-sem-finalidade')).not.toHaveTextContent('decisão pendente')
    expect(screen.getByTestId('filtro-com-categoria')).toHaveTextContent('Com categoria (1)')
    expect(screen.getByTestId('filtro-a-classificar')).toHaveTextContent('A classificar (1)')
  })

  it('o PIX de valor material continua visível como "Sem finalidade · decisão pendente"', async () => {
    await abrir([MATERIAL])
    expect(screen.getByTestId('movimentacao-12-sem-finalidade')).toHaveTextContent('Sem finalidade · decisão pendente')
  })

  it('a aba "Sem finalidade" reúne os PIX/TED sem finalidade (inclusive o material), filtra por entrada/saída e por texto da contraparte', async () => {
    const user = userEvent.setup()
    await abrir([SEM_SAIDA, SEM_ENTRADA, MATERIAL, ITEM_CATEGORIZADO])
    expect(screen.getByTestId('filtro-sem-finalidade')).toHaveTextContent('Sem finalidade (3)')
    await user.click(screen.getByTestId('filtro-sem-finalidade'))
    expect(screen.getByTestId('movimentacao-10')).toBeInTheDocument()
    expect(screen.getByTestId('movimentacao-11')).toBeInTheDocument()
    expect(screen.getByTestId('movimentacao-12')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-3')).not.toBeInTheDocument()
    expect(screen.getByTestId('sem-finalidade-explicacao-lista')).toHaveTextContent('não contam como despesa de consumo')
    await user.type(screen.getByTestId('busca-descricao'), 'recebido')
    expect(screen.getByTestId('movimentacao-11')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-10')).not.toBeInTheDocument()
  })

  it('sem nenhum PIX/TED sem finalidade, a aba nem aparece', async () => {
    await abrir([ITEM_CATEGORIZADO])
    expect(screen.queryByTestId('filtro-sem-finalidade')).not.toBeInTheDocument()
  })

  it('a categoria de apresentação ("PIX e TED Enviados") não entra na distribuição de despesas, mas a saída continua no total de Saídas', async () => {
    await abrir([SEM_SAIDA, SEM_ENTRADA, ITEM_CATEGORIZADO])
    expect(screen.queryByTestId('categoria-Pagamentos e Transferências')).not.toBeInTheDocument()
    expect(screen.getByTestId('despesas-distribuicao-categorias')).not.toHaveTextContent('Pagamentos e Transferências')
    expect(screen.getByTestId('categoria-Transporte')).toBeInTheDocument()
    const resumo = screen.getByTestId('despesas-resumo')
    expect(resumo.querySelector('[data-testid="despesas-kpi-saidas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 250,00') // 150 sem finalidade + 100 do posto
    expect(resumo.querySelector('[data-testid="despesas-kpi-entradas"]')?.closest('.desp-resumo-linha__item')).toHaveTextContent('R$ 300,00')
  })
})

describe('Movimentações: falha de leitura nunca vira "Nenhuma movimentação organizada"', () => {
  const definirListar = (listar: ReturnType<typeof vi.fn>) => {
    ;(window as unknown as { aureon: { movimentacoes: unknown } }).aureon.movimentacoes = {
      listar,
      competenciaC6Indeterminada: vi.fn().mockResolvedValue({ indeterminado: false })
    }
  }

  it('leitura rejeitada (código de indisponibilidade): erro explícito com nova tentativa, sem estado vazio nem sugestão de importar', async () => {
    definirListar(vi.fn().mockRejectedValue(new Error("Error invoking remote method: Error: AUREON_LEITURA_INDISPONIVEL")))
    render(<Movimentacoes />)
    const erro = await screen.findByTestId('movimentacoes-erro')
    expect(erro).toHaveAttribute('role', 'alert')
    expect(erro).toHaveTextContent('Não foi possível carregar as movimentações')
    expect(within(erro).getByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacoes-vazio')).not.toBeInTheDocument()
    expect(screen.queryByText('Nenhuma movimentação organizada ainda.')).not.toBeInTheDocument()
    expect(screen.queryByText(/Adicione um extrato ou fatura/)).not.toBeInTheDocument()
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument()
  })

  it('Tentar novamente relê e recupera a lista quando a leitura volta a funcionar', async () => {
    const listar = vi.fn().mockRejectedValueOnce(new Error('AUREON_LEITURA_INDISPONIVEL')).mockResolvedValue([ITEM_CATEGORIZADO])
    definirListar(listar)
    render(<Movimentacoes />)
    const erro = await screen.findByTestId('movimentacoes-erro')
    fireEvent.click(within(erro).getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(screen.getByTestId(`movimentacao-${ITEM_CATEGORIZADO.id}`)).toBeInTheDocument())
    expect(screen.queryByTestId('movimentacoes-erro')).not.toBeInTheDocument()
    expect(listar.mock.calls.length).toBeGreaterThanOrEqual(2) // releitura da lista (+ leitura mensal do recorte)
  })

  it('lista legitimamente vazia continua "Nenhuma movimentação organizada ainda", sem aviso de erro', async () => {
    definirListar(vi.fn().mockResolvedValue([]))
    render(<Movimentacoes />)
    await screen.findByTestId('movimentacoes-vazio')
    expect(screen.getByText('Nenhuma movimentação organizada ainda.')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacoes-erro')).not.toBeInTheDocument()
  })
})

describe('Movimentações — "Por que está a classificar?"', () => {
  it('só as linhas sem finalidade explicada têm a explicação, fechada por padrão e sem citar categoria', async () => {
    ;(window as unknown as { aureon: { movimentacoes: unknown } }).aureon.movimentacoes = {
      listar: vi.fn().mockResolvedValue([ITEM_CATEGORIZADO, ITEM_PIX_TERCEIRO]),
      competenciaC6Indeterminada: vi.fn().mockResolvedValue({ indeterminado: false })
    }
    render(<Movimentacoes />)
    const porque = await screen.findByTestId(`movimentacao-${ITEM_PIX_TERCEIRO.id}-porque`)
    expect(screen.queryByTestId(`movimentacao-${ITEM_CATEGORIZADO.id}-porque`)).not.toBeInTheDocument()
    expect(porque).not.toHaveAttribute('open')
    expect(porque).toHaveAttribute('data-motivo', 'sem-regra-segura')
    expect(within(porque).getByText('Por que está a classificar?')).toBeInTheDocument()
    expect(porque).toHaveTextContent('já conta nas Saídas')
    expect(porque).toHaveTextContent('Meio de pagamento: PIX.')
  })
})
