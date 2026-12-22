// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RevisaoFluxosContaBtg } from './RevisaoFluxosContaBtg'
import type { FluxoRevisaoIpc, RevisaoFluxosContaIpc, ResultadoDecisaoFluxoContaIpc } from '../../../application/ipc-contract'

/**
 *  (UX) — revisão dos movimentos da Conta BTG. O renderer só apresenta o que o backend devolveu e devolve a decisão com a
 * impressão do estado visto. Nada aqui calcula, soma ou interpreta texto de aviso para criar regra financeira.
 */

const OPCOES_ENVIO: FluxoRevisaoIpc['opcoes'] = [
  { natureza: 'aporte-externo', permitida: false, motivoRecusa: 'natureza-incompativel-com-o-sentido' },
  { natureza: 'retirada-externa', permitida: true, motivoRecusa: null },
  { natureza: 'transferencia-interna', permitida: false, motivoRecusa: 'interna-exige-contraparte-provada-no-escopo' },
  { natureza: 'transferencia-entre-titulares', permitida: true, motivoRecusa: null },
  { natureza: 'nao-identificado', permitida: true, motivoRecusa: null }
]

const fluxo = (p: Partial<FluxoRevisaoIpc> = {}): FluxoRevisaoIpc => ({
  ref: 'f1',
  conta: 'Conta BTG 1',
  meio: 'transferencia-btg-envio',
  data: '2026-03-05',
  sentido: 'saida',
  valorCentavos: 360000,
  origem: { periodoInicio: '2026-03-01', periodoFim: '2026-03-31', linha: 12 },
  natureza: null,
  efeito: { tipo: 'nao-resolvido', motivo: 'sem-decisao' },
  candidatas: [{ tipo: 'btg-btg', confianca: 'media', contraparte: 'Conta BTG 2', alternativasNoOutroLado: 1 }],
  opcoes: OPCOES_ENVIO,
  comprovadoPorDocumentos: false,
  historico: [],
  impressao: 'a'.repeat(32),
  ...p
})

const dados = (fluxos: FluxoRevisaoIpc[], escopo = ['a1']): Extract<RevisaoFluxosContaIpc, { estado: 'ok' }> => ({
  estado: 'ok',
  contas: [
    { ref: 'a1', rotulo: 'Conta BTG 1', coberturaInicio: '2026-03-01', coberturaFim: '2026-04-30', totalFluxos: 2, noEscopo: escopo.includes('a1') },
    { ref: 'a2', rotulo: 'Conta BTG 2', coberturaInicio: '2026-03-01', coberturaFim: '2026-03-31', totalFluxos: 1, noEscopo: escopo.includes('a2') }
  ],
  escopo,
  fluxos,
  resumo: { total: fluxos.length, semDecisao: fluxos.filter((f) => f.natureza === null && !f.comprovadoPorDocumentos).length, comDecisao: fluxos.filter((f) => f.natureza !== null).length, comprovadosPorDocumentos: fluxos.filter((f) => f.natureza === null && f.comprovadoPorDocumentos).length, naoResolvidos: fluxos.length, movimentosDeAplicacao: 3 }
})

const revisao = vi.fn<(i?: { escopo?: string[] }) => Promise<RevisaoFluxosContaIpc>>()
const decidir = vi.fn<(i: unknown) => Promise<ResultadoDecisaoFluxoContaIpc>>()
const desfazer = vi.fn<(i: unknown) => Promise<ResultadoDecisaoFluxoContaIpc>>()

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { aureon: unknown }).aureon = { fluxosConta: { revisao, decidir, desfazer } }
})

describe('Revisão dos movimentos da Conta BTG', () => {
  it('apresenta escopo, evidência e candidata sem prometer cálculo; opções recusadas mostram o motivo', async () => {
    revisao.mockResolvedValue(dados([fluxo()]))
    render(<RevisaoFluxosContaBtg />)
    expect(await screen.findByTestId('fluxos-conta')).toBeTruthy()
    expect(screen.getByTestId('fluxos-conta-explicacao').textContent).toContain('nunca decide sozinho')
    expect(screen.getByTestId('fluxos-conta-explicacao').textContent).toContain('não calcula rentabilidade')
    expect(screen.getByTestId('fluxos-conta-escopo-atual').textContent).toContain('Conta BTG 1')
    expect(screen.getByTestId('fluxo-f1').textContent).toContain('05/03/2026')
    expect(screen.getByTestId('fluxo-f1-valor').textContent).toContain('R$ 3.600,00')
    expect(screen.getByTestId('fluxo-f1-situacao').textContent).toContain('não resolvido')
    const cand = screen.getByTestId('fluxo-f1-candidatas').textContent ?? ''
    expect(cand).toContain('confiança média')
    expect(cand).toContain('coincidência, não uma prova')
    expect((screen.getByTestId('fluxo-f1-transferencia-interna') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('fluxo-f1-transferencia-interna-motivo').textContent).toContain('outro lado aparece')
    expect(screen.queryByTestId('fluxo-f1-aporte-externo')).toBeNull() // incompatível com o sentido: nem é oferecida
    expect((screen.getByTestId('fluxo-f1-retirada-externa') as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByTestId('fluxos-conta-resumo').textContent).toContain('3 movimentos de fundos e renda fixa não precisam de decisão')
  })

  it('ambiguidade da candidata é dita; sem candidata declara que o outro lado não está documentado', async () => {
    revisao.mockResolvedValue(
      dados([
        fluxo({ candidatas: [{ tipo: 'btg-santander', confianca: 'baixa', contraparte: 'Lançamento do extrato Santander', alternativasNoOutroLado: 3 }] }),
        fluxo({ ref: 'f2', candidatas: [] })
      ])
    )
    render(<RevisaoFluxosContaBtg />)
    expect((await screen.findByTestId('fluxo-f1-candidatas')).textContent).toContain('3 lançamentos iguais do outro lado')
    expect(screen.getByTestId('fluxo-f2-candidatas').textContent).toContain('não está documentado')
  })

  it('decidir exige confirmação, envia a impressão vista e o escopo, e recarrega', async () => {
    revisao.mockResolvedValueOnce(dados([fluxo()])).mockResolvedValue(dados([fluxo({ natureza: 'retirada-externa', efeito: { tipo: 'externo-saida', motivo: null }, impressao: 'b'.repeat(32) })]))
    decidir.mockResolvedValue({ resultado: 'aplicado' })
    const avisos = vi.fn()
    window.addEventListener('aureon:pendencias-mudaram', avisos)
    render(<RevisaoFluxosContaBtg />)
    fireEvent.click(await screen.findByTestId('fluxo-f1-retirada-externa'))
    expect(decidir).not.toHaveBeenCalled() // só pede confirmação
    expect(avisos).not.toHaveBeenCalled()
    expect(screen.getByTestId('fluxo-f1-confirmacao').textContent).toContain('vale só para este conjunto de contas')
    fireEvent.click(screen.getByTestId('fluxo-f1-confirmar'))
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(1))
    const enviado = decidir.mock.calls[0]![0] as Record<string, unknown>
    expect(enviado).toMatchObject({ fluxoRef: 'f1', escopo: ['a1'], natureza: 'retirada-externa', impressao: 'a'.repeat(32) })
    expect(String(enviado['chaveSolicitacao'])).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    await waitFor(() => expect(screen.getByTestId('fluxo-f1-situacao').textContent).toContain('Decisão: Retirada'))
    expect(screen.getByTestId('fluxo-f1-situacao').textContent).toContain('saiu para fora')
    // a contagem "movimentos sem decisão" entra no selo, na faixa e na Home: a decisão avisa o resto do app
    expect(avisos).toHaveBeenCalledTimes(1)
    window.removeEventListener('aureon:pendencias-mudaram', avisos)
  })

  it('cancelar não envia nada', async () => {
    revisao.mockResolvedValue(dados([fluxo()]))
    render(<RevisaoFluxosContaBtg />)
    fireEvent.click(await screen.findByTestId('fluxo-f1-nao-identificado'))
    fireEvent.click(screen.getByTestId('fluxo-f1-cancelar'))
    expect(decidir).not.toHaveBeenCalled()
    expect(screen.queryByTestId('fluxo-f1-confirmacao')).toBeNull()
  })

  it('recusa do servidor aparece com a mensagem e requer nova leitura; nada é dado como decidido', async () => {
    revisao.mockResolvedValue(dados([fluxo()]))
    decidir.mockResolvedValue({ resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'Os extratos ou a decisão mudaram. Nada foi alterado.', requerRevisao: true })
    render(<RevisaoFluxosContaBtg />)
    fireEvent.click(await screen.findByTestId('fluxo-f1-retirada-externa'))
    fireEvent.click(screen.getByTestId('fluxo-f1-confirmar'))
    expect((await screen.findByTestId('fluxo-f1-mensagem')).textContent).toContain('Nada foi alterado')
    expect(revisao.mock.calls.length).toBeGreaterThanOrEqual(2) // releu o estado
    expect(screen.getByTestId('fluxo-f1-situacao').textContent).not.toContain('Decisão:')
  })

  it('falha de comunicação nunca parece sucesso', async () => {
    revisao.mockResolvedValue(dados([fluxo()]))
    decidir.mockRejectedValue(new Error('x'))
    render(<RevisaoFluxosContaBtg />)
    fireEvent.click(await screen.findByTestId('fluxo-f1-retirada-externa'))
    fireEvent.click(screen.getByTestId('fluxo-f1-confirmar'))
    expect((await screen.findByTestId('fluxo-f1-mensagem')).textContent).toContain('Nada foi alterado')
  })

  it('decisão ativa mostra "Desfazer" (com confirmação) e o histórico', async () => {
    const decidido = fluxo({
      natureza: 'retirada-externa',
      efeito: { tipo: 'externo-saida', motivo: null },
      historico: [
        { natureza: 'retirada-externa', estado: 'ativa', alteradoEm: '2026-10-15T10:30:00.000Z' },
        { natureza: 'retirada-externa', estado: 'revogada', alteradoEm: '2026-10-15T11:00:00.000Z' },
        { natureza: 'retirada-externa', estado: 'ativa', alteradoEm: '2026-10-15T12:00:00.000Z' }
      ]
    })
    revisao.mockResolvedValue(dados([decidido]))
    desfazer.mockResolvedValue({ resultado: 'aplicado' })
    render(<RevisaoFluxosContaBtg />)
    expect((await screen.findByTestId('fluxo-f1-historico')).textContent).toContain('Histórico desta decisão (3)')
    expect(screen.getByTestId('fluxo-f1-historico').textContent).toContain('Decisão desfeita')
    // a decisão atual não pode ser "decidida de novo" pelo mesmo botão
    expect((screen.getByTestId('fluxo-f1-retirada-externa') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByTestId('fluxo-f1-desfazer'))
    expect(desfazer).not.toHaveBeenCalled()
    expect(screen.getByTestId('fluxo-f1-confirmacao').textContent).toContain('volta a ficar sem decisão')
    fireEvent.click(screen.getByTestId('fluxo-f1-confirmar'))
    await waitFor(() => expect(desfazer).toHaveBeenCalledTimes(1))
    expect(desfazer.mock.calls[0]![0]).toMatchObject({ fluxoRef: 'f1', escopo: ['a1'], impressao: 'a'.repeat(32) })
  })

  it('mudar o escopo relê com as contas marcadas; o último não pode ser desmarcado', async () => {
    revisao.mockResolvedValue(dados([fluxo()]))
    render(<RevisaoFluxosContaBtg />)
    const a1 = (await screen.findByTestId('fluxos-conta-escopo-a1')) as HTMLInputElement
    expect(a1.disabled).toBe(true) // única conta marcada
    revisao.mockResolvedValue(dados([fluxo()], ['a1', 'a2']))
    fireEvent.click(screen.getByTestId('fluxos-conta-escopo-a2'))
    await waitFor(() => expect(revisao).toHaveBeenLastCalledWith({ escopo: ['a1', 'a2'] }))
    await waitFor(() => expect(screen.getByTestId('fluxos-conta-escopo-atual').textContent).toContain('Conta BTG 1 + Conta BTG 2'))
  })

  it('falha de leitura é estado próprio, nunca "nenhum movimento"; sem contas, a seção não aparece', async () => {
    revisao.mockResolvedValue({ estado: 'erro' })
    const { unmount } = render(<RevisaoFluxosContaBtg />)
    expect((await screen.findByTestId('fluxos-conta-erro')).textContent).toContain('Isso não significa que não haja nenhum')
    expect(screen.queryByTestId('fluxos-conta-vazio')).toBeNull()
    unmount()
    revisao.mockResolvedValue({ estado: 'ok', contas: [], escopo: [], fluxos: [], resumo: { total: 0, semDecisao: 0, comDecisao: 0, comprovadosPorDocumentos: 0, naoResolvidos: 0, movimentosDeAplicacao: 0 } })
    const { container } = render(<RevisaoFluxosContaBtg />)
    await waitFor(() => expect(revisao).toHaveBeenCalled())
    expect(container.querySelector('[data-testid="fluxos-conta"]')).toBeNull()
  })

  it('o filtro "só sem decisão" esconde os decididos sem apagá-los', async () => {
    revisao.mockResolvedValue(dados([fluxo(), fluxo({ ref: 'f2', natureza: 'nao-identificado', efeito: { tipo: 'nao-resolvido', motivo: 'nao-identificado' } })]))
    render(<RevisaoFluxosContaBtg />)
    await screen.findByTestId('fluxo-f2')
    fireEvent.click(screen.getByTestId('fluxos-conta-so-sem-decisao'))
    expect(screen.queryByTestId('fluxo-f2')).toBeNull()
    expect(screen.getByTestId('fluxo-f1')).toBeTruthy()
  })

  it('fluxo comprovado pelos documentos aparece como resolvido (sem decisão humana), sai de "sem decisão" e continua podendo ser decidido por você', async () => {
    revisao.mockResolvedValue(
      dados([
        fluxo({ ref: 'f1', sentido: 'entrada', comprovadoPorDocumentos: true, efeito: { tipo: 'externo-entrada', motivo: null }, candidatas: [] }),
        fluxo({ ref: 'f2' })
      ])
    )
    render(<RevisaoFluxosContaBtg />)
    const situacao = (await screen.findByTestId('fluxo-f1-situacao')).textContent ?? ''
    expect(situacao).toContain('Comprovado pelos documentos')
    expect(situacao).toContain('dinheiro que entrou de fora')
    expect(screen.getByTestId('fluxo-f1').getAttribute('data-estado')).toBeNull() // não é "decisão": nada foi gravado
    expect(screen.getByTestId('fluxos-conta-resumo').textContent).toContain('1 sem decisão')
    expect(screen.getByTestId('fluxos-conta-resumo').textContent).toContain('1 resolvidos pelos documentos')
    fireEvent.click(screen.getByTestId('fluxos-conta-so-sem-decisao'))
    expect(screen.queryByTestId('fluxo-f1')).toBeNull()
    expect(screen.getByTestId('fluxo-f2')).toBeTruthy()
  })
})
