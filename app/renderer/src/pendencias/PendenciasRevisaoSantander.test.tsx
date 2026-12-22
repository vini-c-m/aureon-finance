// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PendenciasRevisaoSantander, useRevisaoSantanderAberta } from './PendenciasRevisaoSantander'
import type { PendenciasRevisaoSantanderIpc, RevisaoSantanderIpc } from '../../../application/ipc-contract'

const ID = 'c'.repeat(64)
const documento = { documentoFisicoId: ID, nomeArquivo: 'fatura.pdf', estadoDocumento: 'em-revisao' as const, pendentes: 2, totalLinhas: 5 }
const revisao: RevisaoSantanderIpc = {
  documentoFisicoId: ID, nomeArquivo: 'fatura.pdf', estado: 'pronto-para-incorporar', pendentes: 0, totalLinhas: 5, cartoes: [],
  conferencia: { despesas: { declaradoCentavos: 1, lidoCentavos: 1 }, pagamentos: { declaradoCentavos: 0, lidoCentavos: 0 }, creditos: { declaradoCentavos: 0, lidoCentavos: 0 }, exata: true },
  podeIncorporar: true, motivoNaoPode: null, cartoesAceitaveisEmLote: 0, propostaFechamento: { tipo: 'nenhuma' }, linhas: []
}

function Hospedeira({ dados, onAtualizar = () => {} }: { dados: PendenciasRevisaoSantanderIpc; onAtualizar?: () => void }) {
  const controle = useRevisaoSantanderAberta()
  return <PendenciasRevisaoSantander dados={dados} onAtualizar={onAtualizar} controle={controle} />
}

const incorporar = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  incorporar.mockResolvedValue({ resultado: 'incorporada', itensCriados: 4, conferencia: revisao.conferencia })
  ;(window as unknown as { aureon: unknown }).aureon = { revisaoSantander: { obter: vi.fn().mockResolvedValue(revisao), decidir: vi.fn(), aceitarCartoes: vi.fn(), incorporar, pendentes: vi.fn() } }
})

describe('Pendências — faturas Santander retidas em revisão', () => {
  it('lista a fatura com o que falta e diz que ela está fora dos totais', () => {
    render(<Hospedeira dados={{ estado: 'ok', documentos: [documento] }} />)
    expect(screen.getByTestId('pendencias-revisao-santander-cabecalho')).toHaveTextContent('1 fatura Santander com partes para conferir precisa de você')
    expect(screen.getByTestId(`pendencia-revisao-santander-resumo-${ID}`)).toHaveTextContent('2 linhas aguardam sua decisão · 5 linhas · fora dos totais até a incorporação')
  })

  it('falha de leitura nunca vira "nenhuma pendência"; sem documentos não renderiza nada', () => {
    const { rerender, container } = render(<Hospedeira dados={{ estado: 'erro' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Isso não significa que não haja nenhuma')
    rerender(<Hospedeira dados={{ estado: 'ok', documentos: [] }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('depois de incorporar, a fatura sai da fila mas a revisão aberta continua na tela com o resultado, até ser fechada', async () => {
    const { rerender } = render(<Hospedeira dados={{ estado: 'ok', documentos: [documento] }} />)
    fireEvent.click(screen.getByTestId(`pendencia-revisao-santander-abrir-${ID}`))
    fireEvent.click(await screen.findByTestId('rev-san-incorporar'))
    await waitFor(() => expect(incorporar).toHaveBeenCalledWith(ID))
    // A página relê as pendências: a fatura incorporada deixou de ser pendência.
    rerender(<Hospedeira dados={{ estado: 'ok', documentos: [] }} />)
    expect(screen.getByTestId('pendencias-revisao-santander-cabecalho')).toHaveTextContent('Revisão de fatura Santander concluída')
    expect(screen.getByTestId(`pendencia-revisao-santander-resumo-${ID}`)).toHaveTextContent('Revisão concluída')
    expect(await screen.findByTestId('rev-san-resultado')).toHaveTextContent('4 lançamentos entraram')
    fireEvent.click(screen.getByTestId(`pendencia-revisao-santander-abrir-${ID}`))
    rerender(<Hospedeira dados={{ estado: 'ok', documentos: [] }} />)
    expect(screen.queryByTestId('pendencias-revisao-santander')).toBeNull()
  })
})
