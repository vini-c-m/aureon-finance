// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useCallback, useState } from 'react'
import type { DocumentoHistoricoIpc, FinanceiroMensalIpc, MovimentacaoIpc, PeriodoIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { DespesasProvider } from './DespesasContexto'
import { ControlesDespesas } from './ControlesDespesas'
import { FaturasDespesas, faturaDoMes } from './FaturasDespesas'
import { Financeiro } from '../financeiro/Financeiro'
import { Movimentacoes } from '../movimentacoes/Movimentacoes'
import { DESPESAS_SEM_PROVA } from '../financeiro/despesas-fixture'
import { avisarClassificacaoMudou, avisarPendenciasMudaram } from '../home/useDecisoesPendentes'

/**
 * Reorganização de Despesas (auditoria UX 2026-11): mês único das duas abas, pizza que filtra NO LUGAR (sem trocar de aba nem de rolagem), retorno ao Resumo, faixa de pendências,
 * gaveta lateral, faturas do mês e os modos de Movimentações. Só apresentação: nenhum teste recalcula regra financeira.
 */

vi.mock('../home/useDecisoesPendentes', async (original) => {
  const real = await original<typeof import('../home/useDecisoesPendentes')>()
  return {
    ...real,
    useDecisoesPendentes: () => ({
      estado: 'pronto',
      total: 2,
      paraConferir: 1,
      incompleto: false,
      decisoes: [
        { fonte: 'c6', nivel: 'precisa-de-voce', quantidade: 2, titulo: '2 faturas C6 aguardam o mês', detalhe: '' },
        { fonte: 'revisaoSantander', nivel: 'para-conferir', quantidade: 1, titulo: '1 fatura Santander', detalhe: '' },
        { fonte: 'btg', nivel: 'precisa-de-voce', quantidade: 5, titulo: 'BTG (Patrimônio, fora de Despesas)', detalhe: '' }
      ]
    })
  }
})
vi.mock('../pendencias/Pendencias', () => ({ Pendencias: () => <div data-testid="stub-pendencias">pendências de despesas</div> }))
vi.mock('../pendencias/ConciliacaoPagamentosCartao', () => ({ ConciliacaoPagamentosCartao: () => <div data-testid="stub-conciliacao">conciliação</div> }))
vi.mock('../pendencias/CartoesNovosSantander', () => ({ CartoesNovosSantander: () => <div data-testid="stub-cartoes">cartões</div> }))
vi.mock('../pendencias/RevisaoLoteCategorizacao', () => ({
  RevisaoLoteCategorizacao: () => <div data-testid="stub-lote">lote</div>,
  RevisaoPixSemFinalidade: () => <div data-testid="stub-pix">pix</div>
}))
vi.mock('../financeiro/MovimentacoesManuais', () => ({
  MovimentacoesManuais: () => <section data-testid="movimentacoes-manuais"><button type="button" data-testid="movimentacoes-manuais-nova">Adicionar</button></section>,
  AdicionarManualNaDivergencia: () => null
}))

const MARCO: PeriodoIpc = { ano: 2026, mes: 3 }
const ABRIL: PeriodoIpc = { ano: 2026, mes: 4 }

const mov = (id: number, data: string, extra: Partial<MovimentacaoIpc> = {}): MovimentacaoIpc => ({
  id,
  data,
  descricao: `COMPRA ${id}`,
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
  competenciaEfetiva: null,
  ...extra
})
const SEM_FINALIDADE = mov(30, '2026-03-12', { categoria: null, subcategoria: null, descricao: 'PIX FULANO', apresentacaoAusente: { principal: 'Saída via PIX', secundario: null, meio: 'pix' }, finalidadeNaoIdentificada: 'sem-finalidade' })
const A_CLASSIFICAR = mov(31, '2026-03-13', { categoria: null, subcategoria: null, descricao: 'BOLETO', apresentacaoAusente: { principal: 'Saída via boleto', secundario: null, meio: 'boleto' } })
const LINHAS_MARCO = [mov(10, '2026-03-04', { valor: '-300.00' }), mov(11, '2026-03-05', { valor: '-120.00' }), mov(12, '2026-03-06', { valor: '-80.00' }), SEM_FINALIDADE, A_CLASSIFICAR]
const LINHAS_ABRIL = [mov(20, '2026-04-02', { categoria: 'Moradia', subcategoria: 'Condomínio', valor: '-900.00' })]

const VIGENCIA = { estado: 'sem-extrato-santander', extratos: 0, vigentes: 0, naoVigentes: 0, emConflito: 0, naoAvaliados: 0, decisoesForaDaVigencia: 0, correcoesNaoReconhecidas: 0, filtroAtivo: false, totaisSantanderIndeterminados: false, totaisIncluemDocumentosNaoVigentes: false } as const

function resumo(periodo: PeriodoIpc): FinanceiroMensalIpc {
  const marco = periodo.mes === 3
  return {
    periodo,
    temCobertura: true,
    movimentacoesNosTotais: 5,
    receitasIdentificadas: { grupos: [], totalParcial: null, gruposComValor: 0, gruposIndisponiveis: 0, tiposNaoContemplados: [] },
    despesasIdentificadas: DESPESAS_SEM_PROVA,
    integridadePromocao: { estado: 'completa' },
    vigenciaSantander: VIGENCIA,
    fluxo: { entradasQuantidade: 1, entradasValor: '1200.00', saidasQuantidade: 3, saidasValor: '500.00', resultadoValor: '700.00', ambiguosQuantidade: 0, ambiguosValor: '0.00', salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' } },
    despesasPorCategoria: marco ? [{ categoria: 'Transporte', quantidade: 3, valor: '500.00' }] : [{ categoria: 'Moradia', quantidade: 1, valor: '900.00' }],
    outrasMovimentacoes: [],
    comparativo: { disponivel: false, periodoAnterior: { ano: 2026, mes: 2 }, motivo: 'periodo_anterior_sem_cobertura' },
    competenciaItauIndeterminada: false,
    coberturaItauFatura: { estado: 'sem-fatura-no-mes' }
  } as unknown as FinanceiroMensalIpc
}

const DOC = (id: string, nome: string, periodo: DocumentoHistoricoIpc['periodo'], competencia: DocumentoHistoricoIpc['competencia'] = null): DocumentoHistoricoIpc => ({ documentoFisicoId: id, nomeArquivoOriginal: nome, formato: 'Fatura de cartão C6', quantidadeMovimentacoes: 12, quantidadePosicoes: 0, quantidadeReceitas: 0, periodo, competencia, excluivel: true, documentoRef: `ref-${id}` })
// O mês da fatura é a COMPETÊNCIA (vencimento); a fatura "a" tem compras parceladas desde janeiro, mas vence em março
const DOCS = [
  DOC('a', 'Fatura C6 Mar-2026.xlsx', { inicio: { ano: 2026, mes: 1 }, fim: MARCO }, { periodo: MARCO, base: 'vencimento', vencimento: '2026-03-15' }),
  DOC('b', 'Fatura C6 Abr-2026.xlsx', { inicio: ABRIL, fim: ABRIL }, { periodo: ABRIL, base: 'vencimento', vencimento: '2026-04-15' }),
  DOC('c', 'Fatura Santander sem mês.pdf', null)
]

let listarMes: ReturnType<typeof vi.fn>
function configurar(opcoes: { lote?: number; pix?: number; pagamentos?: number; cartoes?: number } = {}) {
  listarMes = vi.fn(async (p?: PeriodoIpc) => (!p ? [...LINHAS_MARCO, ...LINHAS_ABRIL] : p.mes === 3 ? LINHAS_MARCO : LINHAS_ABRIL))
  ;(window as unknown as { aureon: unknown }).aureon = {
    financeiro: {
      mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [MARCO, ABRIL], c6MesesIndeterminados: false }),
      resumoMensal: vi.fn(async (p: PeriodoIpc) => resumo(p)),
      comprasSemCompetencia: vi.fn().mockResolvedValue(0)
    },
    movimentacoes: { listar: listarMes, vigenciaSantander: vi.fn().mockResolvedValue(VIGENCIA), competenciaC6Indeterminada: vi.fn().mockResolvedValue({ indeterminado: false }) },
    conciliacaoCartao: { obter: vi.fn().mockResolvedValue({ estado: 'ok', faturas: [], pagamentos: [], suspeitas: [], resumo: { pagamentos: 13, conciliados: 0, automaticos: 0, ambiguos: 0, semFatura: opcoes.pagamentos ?? 13, faturaNaoImportada: 0, indisponiveis: 0, suspeitas: 0, faturasSemPagamento: 0 } }) },
    revisaoLote: { obter: vi.fn().mockResolvedValue({ estado: 'ok', resumo: {}, grupos: Array.from({ length: opcoes.lote ?? 9 }, (_, i) => ({ ref: `g${i}`, quantidade: 2 })), semFinalidade: [{ ref: 'p1', quantidade: opcoes.pix ?? 66 }], lotes: [] }) },
    cartoesNovosSantander: { listar: vi.fn().mockResolvedValue({ estado: 'ok', cartoes: Array.from({ length: opcoes.cartoes ?? 0 }, (_, i) => ({ cartao: `000${i}`, produto: 'x', compras: 1, totalCentavos: 100 })), substituiveis: [] }) },
    documentos: { listarOrganizados: vi.fn().mockResolvedValue(DOCS) },
    exclusaoDocumento: { listar: vi.fn().mockResolvedValue([]), reverter: vi.fn() }
  }
}

/** Mesma cola do App: um mês único, o provedor do grupo e a troca de aba/retorno. */
function Harness({ abaInicial = 'financeiro', mesInicial = null, recarga = 0 }: { abaInicial?: 'financeiro' | 'movimentacoes'; mesInicial?: PeriodoIpc | null; recarga?: number }) {
  const [aba, setAba] = useState<ExperienceDefinition['id']>(abaInicial)
  const [mes, setMes] = useState<PeriodoIpc | null>(mesInicial)
  const [payload, setPayload] = useState<NavegacaoPayload | undefined>(undefined)
  const navegar = useCallback((id: ExperienceDefinition['id'], p?: NavegacaoPayload) => {
    setPayload(p)
    if (p?.periodo) setMes(p.periodo)
    setAba(id)
  }, [])
  return (
    <DespesasProvider ativo mes={mes} setMes={setMes} navegar={navegar} recarga={recarga}>
      <div className="app-abas">
        <button type="button" data-testid="aba-financeiro" onClick={() => navegar('financeiro')}>Resumo</button>
        <button type="button" data-testid="aba-movimentacoes" onClick={() => navegar('movimentacoes')}>Movimentações</button>
        <ControlesDespesas />
      </div>
      <div className="app-content__corpo" data-testid="corpo" key={aba}>
        {aba === 'financeiro' ? <Financeiro onNavigate={navegar} /> : aba === 'movimentacoes' ? <Movimentacoes key={`${payload?.periodo?.mes ?? ''}:${payload?.categoria ?? ''}`} categoriaInicial={payload?.categoria} /> : <p>outra tela: {aba}</p>}
      </div>
    </DespesasProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  configurar()
})

describe('Despesas — mês único para as duas abas', () => {
  it('"Limpar filtros" mantém o mês do cabeçalho — cabeçalho e resultados mostram o mesmo mês; "Todos os meses" continua no intervalo', async () => {
    const user = userEvent.setup()
    render(<Harness abaInicial="movimentacoes" mesInicial={MARCO} />)
    await screen.findByTestId('movimentacoes-lista')
    await waitFor(() => expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Março de 2026'))
    await user.selectOptions(screen.getByLabelText('Instituição'), 'C6')
    await user.type(screen.getByTestId('busca-descricao'), 'COMPRA 10')
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026')
    await waitFor(() => expect(screen.getByTestId('despesas-universo')).toHaveTextContent(`${LINHAS_MARCO.length} movimentações no recorte`))
    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Março de 2026')
    expect((screen.getByTestId('busca-descricao') as HTMLInputElement).value).toBe('')
    expect(screen.getByTestId('movimentacao-10')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-20')).not.toBeInTheDocument() // abril não aparece sob o cabeçalho de março
    // "Todos os meses" continua disponível, por escolha explícita
    await user.click(screen.getByTestId('despesas-intervalo'))
    await user.click(screen.getByRole('button', { name: 'Todos os meses' }))
    await waitFor(() => expect(screen.getByTestId('movimentacao-20')).toBeInTheDocument())
  })

  it('trocar o mês na barra vale para o Resumo e para Movimentações, sem perder o mês ao trocar de aba', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Abril de 2026') // último mês disponível
    await user.click(screen.getByTestId('financeiro-mes-anterior'))
    await waitFor(() => expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026'))
    // o Resumo não tem um segundo seletor
    expect(screen.getAllByTestId('financeiro-seletor-mes')).toHaveLength(1)
    await user.click(screen.getByTestId('aba-movimentacoes'))
    await screen.findByTestId('movimentacoes-lista')
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026')
    await waitFor(() => expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Março de 2026'))
    expect(screen.getByTestId('movimentacao-10')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-20')).not.toBeInTheDocument()
    // e o caminho de volta
    await user.click(screen.getByTestId('financeiro-mes-seguinte'))
    await waitFor(() => expect(screen.getByTestId('movimentacao-20')).toBeInTheDocument())
    await user.click(screen.getByTestId('aba-financeiro'))
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Abril de 2026')
  })

  it('clicar num mês do fluxo mensal troca o mês das duas abas', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await screen.findByTestId('financeiro-serie-mensal')
    await user.click(screen.getByTestId('financeiro-grafico-mes-2026-03'))
    await waitFor(() => expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026'))
    await user.click(screen.getByTestId('aba-movimentacoes'))
    await waitFor(() => expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Março de 2026'))
  })

  it('o intervalo escolhido em Movimentações leva o Resumo ao último mês do intervalo', async () => {
    const user = userEvent.setup()
    render(<Harness abaInicial="movimentacoes" />)
    await screen.findByTestId('movimentacoes-lista')
    await user.click(screen.getByTestId('despesas-intervalo'))
    const meses = screen.getByLabelText('Selecionar meses')
    // o mês único (abril) vira o começo do intervalo; um clique em março o estende
    await user.click(within(meses).getByRole('button', { name: 'Março de 2026' }))
    await waitFor(() => expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Março de 2026 a Abril de 2026'))
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Abril de 2026')
    await user.click(screen.getByTestId('aba-financeiro'))
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Abril de 2026')
  })
})

describe('Resumo do mês — a pizza filtra no lugar', () => {
  async function irParaMarco(user: ReturnType<typeof userEvent.setup>) {
    render(<Harness />)
    await screen.findByTestId('financeiro-resumo')
    await user.click(screen.getByTestId('financeiro-mes-anterior'))
    await screen.findByTestId('financeiro-categoria-Transporte')
  }

  it('clicar na categoria abre o detalhe aqui mesmo: não troca de aba e não mexe na rolagem', async () => {
    const user = userEvent.setup()
    await irParaMarco(user)
    const corpo = screen.getByTestId('corpo')
    corpo.scrollTop = 321
    await user.click(screen.getByTestId('financeiro-categoria-Transporte'))
    const detalhe = await screen.findByTestId('despesas-detalhe-categoria')
    expect(screen.getByTestId('despesas-detalhe-titulo')).toHaveTextContent('Transporte em março de 2026')
    expect(detalhe).toHaveTextContent('3 movimentações')
    // continua no Resumo (nada de Movimentações), com a mesma rolagem
    expect(screen.getByTestId('financeiro-resumo')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacoes-lista')).not.toBeInTheDocument()
    expect(corpo.scrollTop).toBe(321)
    expect(screen.getByTestId('aba-financeiro')).toBeInTheDocument()
    // as maiores movimentações da categoria, em ordem de valor, sem PIX sem finalidade nem outra categoria
    await waitFor(() => expect(screen.getByTestId('despesas-detalhe-lista')).toBeInTheDocument())
    const itens = within(screen.getByTestId('despesas-detalhe-lista')).getAllByRole('listitem')
    expect(itens).toHaveLength(3)
    expect(itens[0]).toHaveTextContent('COMPRA 10')
    expect(screen.queryByText(/PIX FULANO/)).not.toBeInTheDocument()
  })

  it('clicar de novo, "Soltar categoria" e Esc soltam a categoria', async () => {
    const user = userEvent.setup()
    await irParaMarco(user)
    await user.click(screen.getByTestId('financeiro-categoria-Transporte'))
    await screen.findByTestId('despesas-detalhe-categoria')
    await user.click(screen.getByTestId('financeiro-categoria-Transporte'))
    expect(screen.queryByTestId('despesas-detalhe-categoria')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('financeiro-categoria-Transporte'))
    await user.click(screen.getByTestId('despesas-soltar-categoria'))
    expect(screen.queryByTestId('despesas-detalhe-categoria')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('financeiro-categoria-Transporte'))
    await screen.findByTestId('despesas-detalhe-categoria')
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('despesas-detalhe-categoria')).not.toBeInTheDocument()
  })

  it('"Ver as N em Movimentações" abre a lista já filtrada, com "Voltar ao Resumo" que restaura a categoria e a rolagem', async () => {
    const user = userEvent.setup()
    await irParaMarco(user)
    screen.getByTestId('corpo').scrollTop = 640
    await user.click(screen.getByTestId('financeiro-categoria-Transporte'))
    await user.click(await screen.findByTestId('despesas-ver-em-movimentacoes'))
    await screen.findByTestId('movimentacoes-lista')
    expect(screen.getByTestId('despesas-universo')).toHaveTextContent('Transporte')
    expect(screen.getByTestId('filtro-todas')).toHaveAttribute('aria-pressed', 'true') // não liga "Classificadas" sozinho
    expect(screen.getByTestId('movimentacao-10')).toBeInTheDocument()
    expect(screen.queryByTestId('movimentacao-30')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('despesas-voltar-resumo'))
    await screen.findByTestId('financeiro-resumo')
    await screen.findByTestId('despesas-detalhe-categoria') // categoria continua fixada
    await waitFor(() => expect(screen.getByTestId('corpo').scrollTop).toBe(640), { timeout: 2000 })
    expect(screen.getByTestId('financeiro-mes-atual')).toHaveTextContent('Março de 2026')
  })

  it('trocar para um mês sem a categoria solta a seleção e avisa, sem deixar filtro escondido', async () => {
    const user = userEvent.setup()
    await irParaMarco(user)
    await user.click(screen.getByTestId('financeiro-categoria-Transporte'))
    await screen.findByTestId('despesas-detalhe-categoria')
    await user.click(screen.getByTestId('financeiro-mes-seguinte'))
    await screen.findByTestId('financeiro-categoria-Moradia')
    expect(screen.queryByTestId('despesas-detalhe-categoria')).not.toBeInTheDocument()
    expect(screen.getByTestId('despesas-categoria-solta')).toHaveTextContent('Transporte')
  })

  it('o bloco recolhido que o usuário abriu continua aberto quando o mês muda', async () => {
    const user = userEvent.setup()
    await irParaMarco(user)
    const bloco = screen.getByTestId('financeiro-identificadas-recolhivel')
    await user.click(within(bloco).getByText(/Receitas identificadas/, { selector: 'summary *, summary' }))
    await waitFor(() => expect(screen.getByTestId('financeiro-identificadas-recolhivel')).toHaveAttribute('open'))
    await user.click(screen.getByTestId('financeiro-mes-seguinte'))
    await screen.findByTestId('financeiro-categoria-Moradia')
    expect(screen.getByTestId('financeiro-identificadas-recolhivel')).toHaveAttribute('open')
  })

  it('o Resumo recolhe os blocos de detalhe e leva o "a classificar" para Movimentações já na sub-aba certa', async () => {
    const user = userEvent.setup()
    await irParaMarco(user)
    expect(screen.getByTestId('financeiro-identificadas-recolhivel').tagName).toBe('DETAILS')
    expect(screen.getByTestId('financeiro-identificadas-recolhivel')).not.toHaveAttribute('open')
    const link = await screen.findByTestId('financeiro-ver-a-classificar')
    expect(link).toHaveTextContent('2 a classificar') // PIX sem finalidade + boleto
    await user.click(link)
    await screen.findByTestId('movimentacoes-lista')
    await waitFor(() => expect(screen.getByTestId('filtro-a-classificar')).toHaveAttribute('aria-pressed', 'true'))
  })
})

describe('Faixa de pendências e gaveta lateral', () => {
  it('mostra só as decisões de Despesas (mesma contagem do selo) e as pílulas "para conferir" com as contagens reais', async () => {
    render(<Harness abaInicial="movimentacoes" />)
    const faixa = await screen.findByTestId('faixa-pendencias')
    await waitFor(() => expect(within(faixa).getByTestId('faixa-pagamentos')).toBeInTheDocument())
    expect(within(faixa).getByTestId('faixa-precisa')).toHaveTextContent('2 decisões precisam de você') // as 5 do BTG são do Patrimônio
    expect(within(faixa).getByTestId('faixa-pagamentos')).toHaveTextContent('13 pagamentos sem fatura conferida')
    expect(within(faixa).getByTestId('faixa-lote')).toHaveTextContent('9 grupos em lote')
    expect(within(faixa).getByTestId('faixa-pix')).toHaveTextContent('66 PIX/TED sem finalidade')
    expect(within(faixa).getByTestId('faixa-santander')).toHaveTextContent('1 fatura Santander')
    expect(within(faixa).queryByTestId('faixa-cartoes')).not.toBeInTheDocument() // sem cartão novo, sem pílula
  })

  it('o clique abre a gaveta com o componente real, o Esc fecha e devolve o foco ao botão que abriu', async () => {
    const user = userEvent.setup()
    render(<Harness abaInicial="movimentacoes" />)
    const pilula = await screen.findByTestId('faixa-pagamentos')
    await user.click(pilula)
    const gaveta = screen.getByTestId('gaveta-pagamentos')
    expect(gaveta).toHaveAttribute('role', 'dialog')
    expect(within(gaveta).getByTestId('stub-conciliacao')).toBeInTheDocument()
    expect(within(gaveta).getByRole('button', { name: /Abrir na Central de pendências/ })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('gaveta-pagamentos')).not.toBeInTheDocument()
    await waitFor(() => expect(pilula).toHaveFocus())
    // clique no fundo também fecha
    await user.click(screen.getByTestId('faixa-precisa'))
    expect(within(screen.getByTestId('gaveta-pendencias')).getByTestId('stub-pendencias')).toBeInTheDocument()
    await user.click(screen.getByTestId('gaveta-fundo'))
    expect(screen.queryByTestId('gaveta-pendencias')).not.toBeInTheDocument()
  })

  it('"Abrir na Central de pendências" fecha a gaveta e navega para Pendências', async () => {
    const user = userEvent.setup()
    render(<Harness abaInicial="movimentacoes" />)
    await user.click(await screen.findByTestId('faixa-precisa'))
    await user.click(screen.getByRole('button', { name: /Abrir na Central de pendências/ }))
    expect(screen.queryByTestId('gaveta-pendencias')).not.toBeInTheDocument()
    expect(screen.getByText('outra tela: pendencias')).toBeInTheDocument()
  })

  it('a gaveta prende o foco (Tab no último volta ao primeiro)', async () => {
    const user = userEvent.setup()
    render(<Harness abaInicial="movimentacoes" />)
    await user.click(await screen.findByTestId('faixa-pagamentos'))
    const gaveta = screen.getByRole('dialog')
    const botoes = within(gaveta).getAllByRole('button')
    act(() => botoes[botoes.length - 1]!.focus())
    await user.tab()
    expect(botoes[0]).toHaveFocus()
  })

  it('a pílula de lote abre Movimentações na sub-aba "A classificar" com a gaveta de lote; a de PIX abre "Sem finalidade"', async () => {
    const user = userEvent.setup()
    render(<Harness mesInicial={MARCO} />)
    await screen.findByTestId('financeiro-resumo')
    await user.click(await screen.findByTestId('faixa-lote'))
    await screen.findByTestId('movimentacoes-lista')
    await waitFor(() => expect(screen.getByTestId('filtro-a-classificar')).toHaveAttribute('aria-pressed', 'true'))
    expect(screen.getByTestId('stub-lote')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(await screen.findByTestId('faixa-pix'))
    await waitFor(() => expect(screen.getByTestId('filtro-sem-finalidade')).toHaveAttribute('aria-pressed', 'true'))
  })

  it('sem nenhuma pendência a faixa fica calma, mas ainda oferece o caminho para a gaveta', async () => {
    configurar({ lote: 0, pix: 0, pagamentos: 0 })
    const mod = await import('../home/useDecisoesPendentes')
    const espiao = vi.spyOn(mod, 'useDecisoesPendentes').mockReturnValue({ estado: 'pronto', total: 0, paraConferir: 0, incompleto: false, decisoes: [] })
    try {
      const user = userEvent.setup()
      render(<Harness abaInicial="movimentacoes" />)
      expect(await screen.findByTestId('faixa-calma')).toHaveTextContent('Nenhuma decisão precisa de você em Despesas')
      await user.click(await screen.findByTestId('faixa-ver-tudo'))
      expect(within(screen.getByTestId('gaveta-pendencias')).getByTestId('stub-pendencias')).toBeInTheDocument()
    } finally {
      espiao.mockRestore()
    }
  })

  it('fonte de decisão que falhou nunca vira "nada pendente"', async () => {
    const mod = await import('../home/useDecisoesPendentes')
    const espiao = vi.spyOn(mod, 'useDecisoesPendentes').mockReturnValue({ estado: 'pronto', total: 0, paraConferir: 0, incompleto: true, decisoes: [] })
    try {
      render(<Harness abaInicial="movimentacoes" />)
      expect(await screen.findByTestId('faixa-incompleto')).toHaveTextContent('não pôde ser verificada')
      expect(screen.queryByTestId('faixa-calma')).not.toBeInTheDocument()
    } finally {
      espiao.mockRestore()
    }
  })
})

describe('Movimentações — o conteúdo vem primeiro e os modos de lote e PIX vivem na lista', () => {
  it('não renderiza mais a parede de faturas nem a cópia de Pendências no topo', async () => {
    render(<Harness abaInicial="movimentacoes" mesInicial={MARCO} />)
    await screen.findByTestId('movimentacoes-lista')
    expect(screen.queryByTestId('faturas-despesas')).not.toBeInTheDocument()
    expect(screen.queryByTestId('decisoes-despesas')).not.toBeInTheDocument()
    expect(screen.queryByTestId('movimentacoes-ajuda-conceitos')).not.toBeInTheDocument()
    // a ordem responde às perguntas: faixa → recorte → resumo → categorias → lista
    const ordem = ['faixa-pendencias', 'despesas-universo', 'despesas-resumo', 'despesas-distribuicao-categorias', 'movimentacoes-lista']
    const nos = ordem.map((id) => screen.getByTestId(id))
    for (let i = 1; i < nos.length; i++) expect(nos[i - 1]!.compareDocumentPosition(nos[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, `${ordem[i - 1]} antes de ${ordem[i]}`).toBeTruthy()
  })

  it('"A classificar" oferece o lote e "Sem finalidade" oferece "Classificar por pessoa", ambos na gaveta', async () => {
    const user = userEvent.setup()
    render(<Harness abaInicial="movimentacoes" mesInicial={MARCO} />)
    await screen.findByTestId('movimentacoes-lista')
    await user.click(screen.getByTestId('filtro-a-classificar'))
    await user.click(screen.getByTestId('abrir-lote'))
    expect(within(screen.getByTestId('gaveta-lote')).getByTestId('stub-lote')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(screen.getByTestId('filtro-sem-finalidade'))
    expect(screen.getByTestId('sem-finalidade-explicacao-lista')).toHaveTextContent('Classificar por pessoa')
    await user.click(screen.getByTestId('abrir-pix-por-pessoa'))
    expect(within(screen.getByTestId('gaveta-pix')).getByTestId('stub-pix')).toBeInTheDocument()
  })

  it('as movimentações adicionadas por você moram aqui, e "+ Adicionar movimentação" abre o formulário delas', async () => {
    const user = userEvent.setup()
    render(<Harness abaInicial="movimentacoes" />)
    await screen.findByTestId('movimentacoes-lista')
    expect(screen.getByTestId('movimentacoes-manuais')).toBeInTheDocument()
    const nova = screen.getByTestId('movimentacoes-manuais-nova')
    const clique = vi.fn()
    nova.addEventListener('click', clique)
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    await user.click(screen.getByTestId('movimentacoes-adicionar'))
    expect(clique).toHaveBeenCalledTimes(1)
  })

  it('a lista é agrupada por dia, na ordem em que o backend entrega (mais recente primeiro)', async () => {
    render(<Harness abaInicial="movimentacoes" mesInicial={MARCO} />)
    await screen.findByTestId('movimentacoes-lista')
    const dias = (await screen.findAllByTestId('movimentacoes-dia')).map((d) => d.textContent)
    expect(dias).toEqual(['04/03/2026', '05/03/2026', '06/03/2026', '12/03/2026', '13/03/2026']) // um cabeçalho por dia consecutivo
  })
})

describe('Faturas importadas em tabela', () => {
  it('Lista todas com o MÊS da competência ("mar/2026 · venc. 15/03"); com mês, só as daquele mês; as sem competência ficam numa seção própria', async () => {
    const { rerender } = render(<FaturasDespesas />)
    const tabela = await screen.findByTestId('faturas-tabela')
    expect(within(tabela).getAllByTestId('fatura-item')).toHaveLength(3)
    expect(within(tabela).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(expect.arrayContaining(['Arquivo', 'Tipo', 'Mês', 'Compras']))
    expect(within(tabela).getAllByTestId('fatura-competencia')[0]).toHaveTextContent('mar/2026 · venc. 15/03')
    expect(within(tabela).getByTestId('fatura-periodo-movimentos')).toHaveTextContent('compras de')
    expect(within(tabela).getByTestId('fatura-sem-mes')).toHaveTextContent('sem mês definido')
    rerender(<FaturasDespesas mes={MARCO} />)
    await waitFor(() => expect(screen.getAllByTestId('fatura-item')).toHaveLength(1))
    expect(screen.getByText('Fatura C6 Mar-2026.xlsx')).toBeInTheDocument()
    expect(screen.queryByText('Fatura C6 Abr-2026.xlsx')).not.toBeInTheDocument()
    // a fatura sem competência NUNCA entra no mês: aparece à parte, para decidir o mês
    expect(screen.getByTestId('faturas-sem-competencia')).toHaveTextContent('Fatura Santander sem mês.pdf')
    expect(screen.getAllByTestId('fatura-revisar')).toHaveLength(1)
    expect(screen.getAllByTestId('fatura-excluir')).toHaveLength(1)
  })

  it('faturaDoMes: pela competência; parcelas antigas não espalham a fatura por vários meses; sem competência nunca pertence a um mês', () => {
    expect(faturaDoMes(DOCS[0]!, MARCO)).toBe(true)
    expect(faturaDoMes(DOCS[0]!, { ano: 2026, mes: 1 })).toBe(false)
    expect(faturaDoMes(DOCS[0]!, ABRIL)).toBe(false)
    expect(faturaDoMes(DOCS[2]!, MARCO)).toBe(false)
    expect(faturaDoMes(DOCS[2]!, null)).toBe(true)
  })

  it('A coluna Compras mostra compras (sem créditos/pagamentos/encargos) e os créditos à parte', async () => {
    const api = (window as unknown as { aureon: { documentos: { listarOrganizados: ReturnType<typeof vi.fn> } } }).aureon
    api.documentos.listarOrganizados.mockResolvedValue([{ ...DOCS[0]!, quantidadeMovimentacoes: 95, comprasFatura: { compras: 91, creditos: 2 } }])
    render(<FaturasDespesas />)
    const celula = await screen.findByTestId('fatura-compras')
    expect(celula).toHaveTextContent('91')
    expect(celula).toHaveTextContent('+2 créditos')
    expect(celula).not.toHaveTextContent('95')
  })

  it('o atalho "Faturas do mês" abre a gaveta com a tabela do mês e o link para Documentos', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await screen.findByTestId('financeiro-resumo')
    const atalho = await screen.findByTestId('faixa-faturas')
    await waitFor(() => expect(atalho).toHaveTextContent('Faturas do mês (1)')) // só a de competência abril
    await user.click(atalho)
    const gaveta = screen.getByTestId('gaveta-faturas')
    await waitFor(() => expect(within(gaveta).getAllByTestId('fatura-item')).toHaveLength(1))
    expect(within(gaveta).getByTestId('faturas-sem-competencia')).toBeInTheDocument()
    await user.click(within(gaveta).getByRole('button', { name: /Ver todas em Documentos/ }))
    expect(screen.getByText('outra tela: adicionar-documentos')).toBeInTheDocument()
  })
})

describe('Uma decisão confirmada atualiza o Resumo e Movimentações na hora, sem trocar de aba', () => {
  /** O backend passa a devolver o estado DEPOIS da decisão (as Saídas mudaram); a tela só o mostra se reler. */
  function decisaoRegistradaNoBanco() {
    const api = (window as unknown as { aureon: { financeiro: { resumoMensal: ReturnType<typeof vi.fn> } } }).aureon
    api.financeiro.resumoMensal.mockImplementation(async (p: PeriodoIpc) => {
      const r = resumo(p)
      return { ...r, fluxo: { ...r.fluxo, saidasQuantidade: 2, saidasValor: '123.45', resultadoValor: '1076.92' }, despesasPorCategoria: [{ categoria: 'Mercado', quantidade: 2, valor: '123.45' }] } as FinanceiroMensalIpc
    })
    listarMes.mockImplementation(async (p?: PeriodoIpc) => (!p || p.mes === 4 ? [mov(21, '2026-04-03', { categoria: 'Mercado', subcategoria: 'Feira', valor: '-123.45' })] : LINHAS_MARCO))
  }

  it('Resumo: KPIs, contagem e pizza relêem quando a revisão em lote avisa que a classificação mudou (gaveta ainda aberta)', async () => {
    render(<Harness />)
    await screen.findByTestId('financeiro-resumo')
    expect(screen.getByTestId('financeiro-saidas')).toHaveTextContent('R$ 500,00')
    decisaoRegistradaNoBanco()
    act(() => avisarClassificacaoMudou())
    await waitFor(() => expect(screen.getByTestId('financeiro-saidas')).toHaveTextContent('R$ 123,45'))
    expect(screen.getByTestId('financeiro-resultado')).toHaveTextContent('R$ 1.076,92')
    await waitFor(() => expect(screen.getByTestId('financeiro-categoria-Mercado')).toHaveTextContent('R$ 123,45'))
    expect(screen.queryByTestId('financeiro-categoria-Moradia')).not.toBeInTheDocument()
  })

  it('Resumo: fechar a gaveta (versão do grupo) também relê os totais, não só as linhas', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await screen.findByTestId('financeiro-resumo')
    await user.click(screen.getByTestId('faixa-precisa'))
    await screen.findByTestId('stub-pendencias')
    decisaoRegistradaNoBanco()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByTestId('financeiro-saidas')).toHaveTextContent('R$ 123,45'))
  })

  it('Movimentações: a lista e o resumo do mês relêem quando uma decisão é avisada com a tela aberta', async () => {
    render(<Harness abaInicial="movimentacoes" />)
    await screen.findByTestId('movimentacoes-lista')
    await waitFor(() => expect(screen.getByTestId('movimentacao-20')).toBeInTheDocument())
    decisaoRegistradaNoBanco()
    act(() => avisarPendenciasMudaram())
    await waitFor(() => expect(screen.getByTestId('movimentacao-21')).toBeInTheDocument())
    expect(screen.queryByTestId('movimentacao-20')).not.toBeInTheDocument()
  })
})

describe('"Atualizar" do aviso global também recupera os meses do grupo Despesas', () => {
  it('meses que falharam com o banco ocupado são relidos quando o shell pede atualização (sem precisar do "Tentar novamente" local)', async () => {
    const api = (window as unknown as { aureon: { financeiro: { mesesDisponiveis: ReturnType<typeof vi.fn> } } }).aureon
    api.financeiro.mesesDisponiveis.mockRejectedValueOnce(new Error('AUREON_BANCO_OCUPADO'))
    const { rerender } = render(<Harness abaInicial="movimentacoes" />)
    expect(await screen.findByTestId('despesas-meses-erro')).toBeInTheDocument()
    // o botão Atualizar do shell sobe `recarga` no provedor (e remonta a tela)
    rerender(<Harness abaInicial="movimentacoes" recarga={1} />)
    await waitFor(() => expect(screen.queryByTestId('despesas-meses-erro')).not.toBeInTheDocument())
    await screen.findByTestId('movimentacoes-lista')
    await waitFor(() => expect(screen.getByTestId('movimentacao-20')).toBeInTheDocument())
  })
})
