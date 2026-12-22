// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ConciliacaoPagamentosCartao } from './ConciliacaoPagamentosCartao'
import type { ConciliacaoCartaoIpc, FaturaConciliacaoIpc, PagamentoConciliacaoIpc, ResultadoConciliacaoCartaoIpc, SuspeitaConciliacaoIpc } from '../../../application/ipc-contract'

/**
 * Conciliação pagamento de cartão × fatura (Pacote 1). O renderer só apresenta o que o backend devolveu e devolve a decisão com a impressão
 * do estado visto. Coincidência de valor é pista, nunca prova; nada aqui promete alterar totais.
 */
const fatura = (p: Partial<FaturaConciliacaoIpc> = {}): FaturaConciliacaoIpc => ({
  ref: 'f1',
  emissor: 'c6',
  vencimento: null,
  mes: null,
  lancamentos: 3,
  comprasCentavos: 5000,
  liquidoCentavos: 5000,
  pagamentosVinculados: 0,
  pagoCentavos: 0,
  situacaoPagamento: 'sem-pagamento-vinculado',
  ...p
})

const pagamento = (p: Partial<PagamentoConciliacaoIpc> = {}): PagamentoConciliacaoIpc => ({
  ref: 'p1',
  data: '2026-03-10',
  centavos: 5000,
  instituicao: 'C6',
  situacao: 'conciliado-automatico',
  decisao: null,
  faturaRef: null,
  valorConfereComVinculo: null,
  candidatas: [{ faturaRef: 'f1', confianca: 'media', valorConfere: 'compras', dataProximaDoVencimento: null, emissorCompativel: true, alternativasDoPagamento: 1, alternativasDaFatura: 1 }],
  historico: [],
  impressao: 'a'.repeat(32),
  ...p
})

const dados = (p: Partial<Extract<ConciliacaoCartaoIpc, { estado: 'ok' }>> = {}): Extract<ConciliacaoCartaoIpc, { estado: 'ok' }> => ({
  estado: 'ok',
  faturas: [fatura(), fatura({ ref: 'f2', emissor: 'itau', vencimento: '2026-03-10', comprasCentavos: 15050, liquidoCentavos: 15050 })],
  pagamentos: [pagamento()],
  suspeitas: [],
  resumo: { pagamentos: 1, conciliados: 0, automaticos: 1, ambiguos: 0, semFatura: 0, faturaNaoImportada: 0, indisponiveis: 0, suspeitas: 0, faturasSemPagamento: 2 },
  ...p
})

const suspeita = (p: Partial<SuspeitaConciliacaoIpc> = {}): SuspeitaConciliacaoIpc => ({
  ref: 's1',
  entidadeDefinitivaId: 77,
  versaoClassificacao: 3,
  data: '2026-03-11',
  centavos: 15050,
  instituicao: 'C6',
  faturaRef: 'f2',
  confianca: 'media',
  dataProximaDoVencimento: null,
  ...p
})

const obter = vi.fn<() => Promise<ConciliacaoCartaoIpc>>()
const vincular = vi.fn<(i: unknown) => Promise<ResultadoConciliacaoCartaoIpc>>()
const desfazer = vi.fn<(i: unknown) => Promise<ResultadoConciliacaoCartaoIpc>>()
const corrigir = vi.fn<(i: unknown) => Promise<{ sucesso: boolean; mensagem?: string }>>()

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { aureon: unknown }).aureon = { conciliacaoCartao: { obter, vincular, desfazer }, classificacao: { corrigir } }
})

describe('Conciliação de pagamentos de cartão', () => {
  it('explica que o pagamento não é despesa, chama o valor igual de pista e nunca promete alterar totais', async () => {
    obter.mockResolvedValue(dados())
    render(<ConciliacaoPagamentosCartao />)
    expect(await screen.findByTestId('conciliacao-cartao')).toBeTruthy()
    const t = screen.getByTestId('conciliacao-cartao-explicacao').textContent ?? ''
    expect(t).toContain('não é somado como despesa')
    expect(t).toContain('pista, não uma prova')
    expect(t).toContain('nada aqui altera Entradas, Saídas ou Resultado')
    expect(screen.getByTestId('pagamento-p1-situacao').textContent).toContain('Vinculado automaticamente')
    expect(screen.getByTestId('pagamento-p1-valor').textContent).toContain('R$ 50,00')
    expect(screen.getByTestId('pagamento-p1-candidatas').textContent).toContain('É uma coincidência, não uma prova')
    expect(screen.getByTestId('pagamento-p1-candidatas').textContent).toContain('o rótulo do extrato aponta para este emissor')
  })

  it('emissor incompatível e ambiguidade são ditos com todas as letras', async () => {
    obter.mockResolvedValue(
      dados({
        pagamentos: [
          pagamento({
            situacao: 'ambiguo',
            candidatas: [
              { faturaRef: 'f1', confianca: 'baixa', valorConfere: 'compras', dataProximaDoVencimento: null, emissorCompativel: true, alternativasDoPagamento: 2, alternativasDaFatura: 1 },
              { faturaRef: 'f2', confianca: 'baixa', valorConfere: 'compras', dataProximaDoVencimento: true, emissorCompativel: false, alternativasDoPagamento: 2, alternativasDaFatura: 1 }
            ]
          })
        ]
      })
    )
    render(<ConciliacaoPagamentosCartao />)
    const c = (await screen.findByTestId('pagamento-p1-candidatas')).textContent ?? ''
    expect(c).toContain('MAS o rótulo do extrato aponta para outro emissor')
    expect(c).toContain('Há 2 faturas com este valor')
    expect(screen.getByTestId('pagamento-p1-situacao').textContent).toContain('o Aureon não escolhe sozinho')
  })

  it('vincular exige confirmação, envia a impressão vista e recarrega; o resultado vem do servidor', async () => {
    obter.mockResolvedValueOnce(dados()).mockResolvedValue(dados({ pagamentos: [pagamento({ situacao: 'conciliado', decisao: 'vinculada', faturaRef: 'f1', valorConfereComVinculo: true, candidatas: [] })] }))
    vincular.mockResolvedValue({ resultado: 'aplicado' })
    const avisos = vi.fn()
    window.addEventListener('aureon:pendencias-mudaram', avisos)
    render(<ConciliacaoPagamentosCartao />)
    fireEvent.click(await screen.findByTestId('pagamento-p1-vincular-f1'))
    expect(vincular).not.toHaveBeenCalled()
    expect(avisos).not.toHaveBeenCalled()
    expect(screen.getByTestId('pagamento-p1-confirmacao').textContent).toContain('Nada disso altera Entradas, Saídas ou Resultado')
    fireEvent.click(screen.getByTestId('pagamento-p1-confirmar'))
    await waitFor(() => expect(vincular).toHaveBeenCalledTimes(1))
    const enviado = vincular.mock.calls[0]![0] as Record<string, unknown>
    expect(enviado).toMatchObject({ pagamentoRef: 'p1', decisao: 'vinculada', faturaRef: 'f1', impressao: 'a'.repeat(32) })
    expect(String(enviado['chaveSolicitacao'])).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    await waitFor(() => expect(screen.getByTestId('pagamento-p1-situacao').textContent).toContain('Conferido por você'))
    expect(screen.getByTestId('pagamento-p1-fatura').textContent).toContain('O valor confere com o total lido')
    // AI (lacuna comprovada): o alerta de integridade do cartão no Resumo e o selo dependem do vínculo; a decisão avisa o resto do app.
    expect(avisos).toHaveBeenCalledTimes(1)
    window.removeEventListener('aureon:pendencias-mudaram', avisos)
  })

  it('escolher OUTRA fatura de valor diferente avisa antes de confirmar; cancelar não envia nada', async () => {
    obter.mockResolvedValue(dados({ pagamentos: [pagamento({ situacao: 'sem-fatura', candidatas: [] })] }))
    render(<ConciliacaoPagamentosCartao />)
    const select = (await screen.findByTestId('pagamento-p1-outra')) as HTMLSelectElement
    expect((screen.getByTestId('pagamento-p1-vincular-outra') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(select, { target: { value: 'f2' } })
    fireEvent.click(screen.getByTestId('pagamento-p1-vincular-outra'))
    expect(screen.getByTestId('pagamento-p1-confirmacao').textContent).toContain('O valor do pagamento é diferente do total lido dessa fatura')
    fireEvent.click(screen.getByTestId('pagamento-p1-cancelar'))
    expect(vincular).not.toHaveBeenCalled()
    expect(screen.queryByTestId('pagamento-p1-confirmacao')).toBeNull()
  })

  it('"fatura não importada" e "desfazer" pedem confirmação; vínculo com valor diferente é sinalizado', async () => {
    obter.mockResolvedValue(dados({ pagamentos: [pagamento({ situacao: 'sem-fatura', candidatas: [] })] }))
    vincular.mockResolvedValue({ resultado: 'aplicado' })
    const a = render(<ConciliacaoPagamentosCartao />)
    fireEvent.click(await screen.findByTestId('pagamento-p1-nao-importada'))
    expect(screen.getByTestId('pagamento-p1-confirmacao').textContent).toContain('continuam fora das Despesas')
    fireEvent.click(screen.getByTestId('pagamento-p1-confirmar'))
    await waitFor(() => expect(vincular).toHaveBeenCalledWith(expect.objectContaining({ decisao: 'fatura-nao-importada', faturaRef: null })))
    a.unmount()

    obter.mockResolvedValue(dados({ pagamentos: [pagamento({ situacao: 'conciliado', decisao: 'vinculada', faturaRef: 'f2', valorConfereComVinculo: false, candidatas: [], historico: [{ decisao: 'vinculada', estado: 'ativa', alteradoEm: '2026-10-15T12:00:00.000Z' }] })] }))
    desfazer.mockResolvedValue({ resultado: 'aplicado' })
    render(<ConciliacaoPagamentosCartao />)
    expect((await screen.findByTestId('pagamento-p1-fatura')).textContent).toContain('O valor do pagamento é diferente do total lido')
    expect(screen.getByTestId('pagamento-p1-historico').textContent).toContain('Histórico desta decisão (1)')
    fireEvent.click(screen.getByTestId('pagamento-p1-desfazer'))
    expect(desfazer).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('pagamento-p1-confirmar'))
    await waitFor(() => expect(desfazer).toHaveBeenCalledTimes(1))
  })

  it('recusa do servidor e falha de comunicação aparecem sem simular sucesso', async () => {
    obter.mockResolvedValue(dados())
    vincular.mockResolvedValueOnce({ resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'Os documentos mudaram. Nada foi alterado.', requerRevisao: true })
    render(<ConciliacaoPagamentosCartao />)
    fireEvent.click(await screen.findByTestId('pagamento-p1-vincular-f1'))
    fireEvent.click(screen.getByTestId('pagamento-p1-confirmar'))
    expect((await screen.findByTestId('pagamento-p1-mensagem')).textContent).toContain('Nada foi alterado')
    expect(obter.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(screen.getByTestId('pagamento-p1-situacao').textContent).not.toContain('Conferido por você')

    vincular.mockRejectedValueOnce(new Error('x'))
    fireEvent.click(screen.getByTestId('pagamento-p1-vincular-f1'))
    fireEvent.click(screen.getByTestId('pagamento-p1-confirmar'))
    await waitFor(() => expect(screen.getByTestId('pagamento-p1-mensagem').textContent).toContain('Não foi possível falar com o aplicativo'))
  })

  it('pagamento sem fatura gera alerta de cobertura; falha de leitura é estado próprio; sem nada, a seção não aparece', async () => {
    obter.mockResolvedValue(dados({ pagamentos: [pagamento({ situacao: 'sem-fatura', candidatas: [] })], resumo: { pagamentos: 1, conciliados: 0, automaticos: 0, ambiguos: 0, semFatura: 1, faturaNaoImportada: 0, indisponiveis: 0, suspeitas: 0, faturasSemPagamento: 2 } }))
    const a = render(<ConciliacaoPagamentosCartao />)
    expect((await screen.findByTestId('conciliacao-cartao-alerta')).textContent).toContain('podem não estar nas Despesas')
    a.unmount()

    obter.mockResolvedValue({ estado: 'erro' })
    const b = render(<ConciliacaoPagamentosCartao />)
    expect((await screen.findByTestId('conciliacao-cartao-erro')).textContent).toContain('Isso não significa que esteja tudo conferido')
    b.unmount()

    obter.mockResolvedValue(dados({ pagamentos: [], faturas: [], resumo: { pagamentos: 0, conciliados: 0, automaticos: 0, ambiguos: 0, semFatura: 0, faturaNaoImportada: 0, indisponiveis: 0, suspeitas: 0, faturasSemPagamento: 0 } }))
    const { container } = render(<ConciliacaoPagamentosCartao />)
    await waitFor(() => expect(obter).toHaveBeenCalled())
    expect(container.querySelector('[data-testid="conciliacao-cartao"]')).toBeNull()
  })

  it('saída não tipada com valor de fatura: alerta de dupla contagem; marcar usa a correção existente "só desta vez" (nunca ensina regra)', async () => {
    obter.mockResolvedValue(dados({ pagamentos: [], suspeitas: [suspeita()], resumo: { pagamentos: 0, conciliados: 0, automaticos: 0, ambiguos: 0, semFatura: 0, faturaNaoImportada: 0, indisponiveis: 0, suspeitas: 1, faturasSemPagamento: 2 } }))
    corrigir.mockResolvedValue({ sucesso: true })
    const avisoPendencias = vi.fn()
    const avisoClassificacao = vi.fn()
    window.addEventListener('aureon:pendencias-mudaram', avisoPendencias)
    window.addEventListener('aureon:classificacao-mudou', avisoClassificacao)
    render(<ConciliacaoPagamentosCartao />)
    const s = await screen.findByTestId('conciliacao-suspeita-s1')
    expect(s.textContent).toContain('É uma coincidência, não uma prova')
    expect(screen.getByTestId('conciliacao-cartao-suspeitas').textContent).toContain('dupla contagem')
    fireEvent.click(screen.getByTestId('conciliacao-suspeita-s1-marcar'))
    expect(corrigir).not.toHaveBeenCalled()
    expect(screen.getByTestId('conciliacao-suspeita-s1-confirmacao').textContent).toContain('não ensina nenhuma regra')
    fireEvent.click(screen.getByTestId('conciliacao-suspeita-s1-confirmar'))
    await waitFor(() => expect(corrigir).toHaveBeenCalledTimes(1))
    expect(corrigir.mock.calls[0]![0]).toEqual({ entidadeDefinitivaId: 77, versaoEsperada: 3, tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' }, soDestaVez: true })
    // o tipo econômico mudou (muda totais do mês): Resumo, selo e Central precisam reler
    expect(avisoClassificacao).toHaveBeenCalledTimes(1)
    expect(avisoPendencias).toHaveBeenCalledTimes(1)
    window.removeEventListener('aureon:pendencias-mudaram', avisoPendencias)
    window.removeEventListener('aureon:classificacao-mudou', avisoClassificacao)
  })
})
