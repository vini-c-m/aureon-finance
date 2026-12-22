// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PendenciasFaturasItau } from './PendenciasFaturasItau'
import type { CorrespondenciaOcrIpc, PendenciasFaturasItauIpc, ResultadoFaturaItauIpc } from '../../../application/ipc-contract'

/** P0 (dupla contagem PDF × leitura assistida) na tela: só apresenta o DTO, exige reconhecimento exato e nunca aplica em silêncio. */
const TOKEN = 'c' + 'a'.repeat(24)
const corr = (p: Partial<CorrespondenciaOcrIpc> = {}): CorrespondenciaOcrIpc => ({
  correspondencia: TOKEN,
  vencimento: '2026-03-10',
  estado: 'pendente',
  motivo: 'corroboracao-insuficiente',
  linhasConfirmadas: 4,
  linhasCasadas: 4,
  linhasFracas: 0,
  totalIgual: false,
  impressao: 'b'.repeat(32),
  documentoOcr: { origem: 'ocr', nomeArquivo: 'leitura.pdf', importadoEm: '2026-04-01T10:00:00.000Z', lancamentos: 4, total: '11155.72', correcoesManuais: 0, foraDosTotais: false },
  documentoPar: { origem: 'texto', nomeArquivo: 'fatura.pdf', importadoEm: '2026-04-01T09:00:00.000Z', lancamentos: 4, total: '11155.72', correcoesManuais: 0, foraDosTotais: false },
  decisaoAtiva: null,
  decisaoInvalidadaPorMudanca: false,
  ...p
})
const dados = (c: CorrespondenciaOcrIpc[]): PendenciasFaturasItauIpc => ({ estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: c, filtroAtivo: true, itauIndeterminado: false })

function api(decidir: () => Promise<ResultadoFaturaItauIpc> = async () => ({ resultado: 'aplicado' })) {
  const a = { decidirCorrespondenciaOcr: vi.fn(decidir), revogarCorrespondenciaOcr: vi.fn(async (): Promise<ResultadoFaturaItauIpc> => ({ resultado: 'aplicado' })), pendencias: vi.fn() }
  ;(window as unknown as { aureon: unknown }).aureon = { faturasItau: a }
  return a
}

describe('CorrespondenciaOcrCard (dentro de PendenciasFaturasItau)', () => {
  it('pendente: declara que as duas continuam somadas até decidir e não vaza identificador técnico', () => {
    api()
    render(<PendenciasFaturasItau dados={dados([corr()])} onAtualizar={async () => {}} />)
    expect(screen.getByTestId('faturas-itau-cabecalho')).toHaveTextContent('1 grupo de faturas Itaú precisa de você')
    const resumo = screen.getByTestId(`correspondencia-resumo-${TOKEN}`)
    expect(resumo).toHaveTextContent('as duas continuam somadas nos totais')
    expect(resumo).toHaveTextContent('4 de 4 lançamentos confirmados coincidem; totais não conferem')
    expect(document.body.textContent).not.toMatch(/[0-9a-f]{32}/)
  })

  it('equivalente-automática: explica que não soma de novo, sem contar como pendência, e deixa corrigir', () => {
    api()
    render(<PendenciasFaturasItau dados={dados([corr({ estado: 'equivalente-automatica', motivo: 'prova-completa', totalIgual: true, documentoOcr: { ...corr().documentoOcr, foraDosTotais: true } })])} onAtualizar={async () => {}} />)
    expect(screen.getByTestId('faturas-itau-cabecalho')).toHaveTextContent('Resolução de faturas Itaú')
    expect(screen.getByTestId(`correspondencia-resumo-${TOKEN}`)).toHaveTextContent('A leitura assistida não é somada de novo')
    expect(screen.getByTestId(`correspondencia-escolha-${TOKEN}`)).toHaveTextContent('Corrigir se não for a mesma fatura')
    expect(screen.getByTestId(`correspondencia-doc-${TOKEN}-a`)).toHaveTextContent('fora dos totais')
  })

  it('só confirma depois de escolher e envia a escolha com a impressão opaca do estado', async () => {
    const a = api()
    render(<PendenciasFaturasItau dados={dados([corr()])} onAtualizar={async () => {}} />)
    const confirmar = () => screen.queryByTestId(`correspondencia-confirmar-${TOKEN}`)
    expect(confirmar()).toBeNull()
    await userEvent.click(screen.getByTestId(`correspondencia-opcao-${TOKEN}-contar-par`))
    await userEvent.click(confirmar()!)
    await waitFor(() => expect(a.decidirCorrespondenciaOcr).toHaveBeenCalledWith({ correspondencia: TOKEN, impressao: 'b'.repeat(32), escolha: 'contar-par', correcoesReconhecidas: 0 }))
  })

  it('correção manual na fatura que sai: exige reconhecimento da quantidade exata antes de habilitar', async () => {
    const a = api()
    const c = corr({ documentoOcr: { ...corr().documentoOcr, correcoesManuais: 2 } })
    render(<PendenciasFaturasItau dados={dados([c])} onAtualizar={async () => {}} />)
    await userEvent.click(screen.getByTestId(`correspondencia-opcao-${TOKEN}-contar-par`))
    expect(screen.getByTestId(`correspondencia-confirmar-${TOKEN}`)).toBeDisabled()
    await userEvent.click(screen.getByTestId(`correspondencia-reconhecimento-${TOKEN}`))
    await userEvent.click(screen.getByTestId(`correspondencia-confirmar-${TOKEN}`))
    await waitFor(() => expect(a.decidirCorrespondenciaOcr).toHaveBeenCalledWith(expect.objectContaining({ escolha: 'contar-par', correcoesReconhecidas: 2 })))
    // escolher a OUTRA fatura (que não tem correções) não exige reconhecimento
    await userEvent.click(screen.getByTestId(`correspondencia-opcao-${TOKEN}-contar-ocr`))
    expect(screen.queryByTestId(`correspondencia-reconhecimento-${TOKEN}`)).toBeNull()
  })

  it('recusa por estado antigo: mostra a mensagem e pede nova revisão', async () => {
    api(async () => ({ resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'O conteúdo destas faturas mudou.', requerRevisao: true }))
    render(<PendenciasFaturasItau dados={dados([corr()])} onAtualizar={async () => {}} />)
    await userEvent.click(screen.getByTestId(`correspondencia-opcao-${TOKEN}-contar-ambos`))
    await userEvent.click(screen.getByTestId(`correspondencia-confirmar-${TOKEN}`))
    const msg = await screen.findByTestId(`correspondencia-mensagem-${TOKEN}`)
    expect(msg).toHaveTextContent('O conteúdo destas faturas mudou.')
    expect(msg).toHaveTextContent('Reveja os dados atualizados')
  })

  it('decisão invalidada por mudança de conteúdo é sinalizada e não é reaplicada; decisão ativa pode ser revogada com confirmação', async () => {
    const a = api()
    const { rerender } = render(<PendenciasFaturasItau dados={dados([corr({ decisaoInvalidadaPorMudanca: true })])} onAtualizar={async () => {}} />)
    expect(screen.getByTestId(`correspondencia-revisao-${TOKEN}`)).toHaveTextContent('não vale mais e não foi reaplicada')
    rerender(<PendenciasFaturasItau dados={dados([corr({ estado: 'decidida', decisaoAtiva: { id: 7, escolha: 'contar-par' } })])} onAtualizar={async () => {}} />)
    expect(screen.getByTestId(`correspondencia-decisao-${TOKEN}`)).toHaveTextContent('Escolha registrada')
    await userEvent.click(screen.getByTestId(`correspondencia-revogar-${TOKEN}`))
    await userEvent.click(screen.getByTestId(`correspondencia-confirmar-revogacao-${TOKEN}`))
    await waitFor(() => expect(a.revogarCorrespondenciaOcr).toHaveBeenCalledWith({ correspondencia: TOKEN, decisao: 7 }))
  })
})
