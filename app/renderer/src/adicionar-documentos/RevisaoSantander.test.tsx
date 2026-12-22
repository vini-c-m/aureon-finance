// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BotaoPrivacidade } from '../privacidade'
import { RevisaoSantander } from './RevisaoSantander'
import type { LinhaRevisaoSantanderIpc, RevisaoSantanderIpc } from '../../../application/ipc-contract'

const ID = 'b'.repeat(64)
const A = '1111 XXXX XXXX 1111'
const B = '2222 XXXX XXXX 2222'

function linha(registroId: number, extra: Partial<LinhaRevisaoSantanderIpc> = {}): LinhaRevisaoSantanderIpc {
  return {
    registroId, ordem: registroId - 1, pagina: 1, situacao: null, motivo: null, exigeValor: false, exigeCartao: false, aguardaDecisao: false,
    descricao: `LOJA ${registroId}`, atual: { dataOriginal: '06/03', valorReais: 100, cartao: A },
    candidatos: { camada: null, ocrColuna: null, ocrLinha: null }, cartaoExtraido: A, cartaoSugerido: A, recorteDataUrl: null, decisao: null, ...extra
  }
}

const incerta = linha(1, {
  situacao: 'incerta', motivo: 'as duas leituras de imagem divergem entre si', exigeValor: true, aguardaDecisao: true,
  candidatos: { camada: { data: '06/03', valor: '100,00' }, ocrColuna: { data: '06/03', valor: '108,00' }, ocrLinha: null },
  recorteDataUrl: 'data:image/png;base64,iVBORw0KGgo='
})
const soCartao = linha(2, { exigeCartao: true, aguardaDecisao: true, cartaoSugerido: B })

function revisao(extra: Partial<RevisaoSantanderIpc> = {}): RevisaoSantanderIpc {
  return {
    documentoFisicoId: ID, nomeArquivo: 'fatura.pdf', estado: 'em-revisao', pendentes: 2, totalLinhas: 3, cartoes: [A, B],
    conferencia: { despesas: { declaradoCentavos: 38_000, lidoCentavos: 15_500 }, pagamentos: { declaradoCentavos: 0, lidoCentavos: 0 }, creditos: { declaradoCentavos: 0, lidoCentavos: 0 }, exata: false },
    podeIncorporar: false, motivoNaoPode: 'linhas-aguardam-decisao', cartoesAceitaveisEmLote: 1, propostaFechamento: { tipo: 'nenhuma' }, linhas: [incerta, soCartao, linha(3)], ...extra
  }
}

const obter = vi.fn()
const decidir = vi.fn()
const aceitarCartoes = vi.fn()
const incorporar = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  obter.mockResolvedValue(revisao())
  decidir.mockResolvedValue(revisao())
  aceitarCartoes.mockResolvedValue(revisao({ cartoesAceitaveisEmLote: 0 }))
  incorporar.mockResolvedValue({ resultado: 'incorporada', itensCriados: 3, conferencia: revisao().conferencia })
  ;(window as unknown as { aureon: unknown }).aureon = { revisaoSantander: { obter, decidir, aceitarCartoes, incorporar, pendentes: vi.fn() } }
})

describe('revisão assistida Santander (UI)', () => {
  it('mostra o recorte, as leituras candidatas e a conferência; nada é decidido sozinho e a incorporação fica bloqueada', async () => {
    render(<RevisaoSantander documentoFisicoId={ID} />)
    const card = await screen.findByTestId('rev-san-linha-1')
    expect(screen.getByTestId('rev-san-estado-documento')).toHaveTextContent('Em revisão — fora dos totais')
    expect(within(card).getByRole('img')).toBeInTheDocument()
    expect(card).toHaveTextContent('108,00') // candidato da leitura da coluna
    expect(card).toHaveTextContent('Leitura incerta')
    expect(screen.getByTestId('rev-san-conferencia')).toHaveTextContent('Resumo impresso')
    expect(screen.getByTestId('rev-san-motivo')).toHaveTextContent('nunca são incorporadas só porque a soma fecha')
    expect(screen.getByTestId('rev-san-incorporar')).toBeDisabled()
    expect(decidir).not.toHaveBeenCalled()
    expect(aceitarCartoes).not.toHaveBeenCalled()
    expect(incorporar).not.toHaveBeenCalled()
  })

  it('confirmar com valor corrigido envia só os campos que mudaram; rejeitar envia sem campos', async () => {
    render(<RevisaoSantander documentoFisicoId={ID} />)
    const card = await screen.findByTestId('rev-san-linha-1')
    fireEvent.change(within(card).getByLabelText('Valor'), { target: { value: '108,00' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Confirmar linha' }))
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(1))
    expect(decidir.mock.calls[0]![0]).toMatchObject({ registroId: 1, tipo: 'confirmada', versaoEsperada: 0, campos: { dataOriginal: null, descricao: null, valorReais: 108, cartao: null } })

    fireEvent.click(within(screen.getByTestId('rev-san-linha-2')).getByRole('button', { name: 'Esta linha não existe na fatura' }))
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(2))
    expect(decidir.mock.calls[1]![0]).toMatchObject({ registroId: 2, tipo: 'rejeitada', campos: null })
  })

  it('linha só com cartão em dúvida: o cartão em ordem de leitura vem sugerido e a decisão o registra', async () => {
    render(<RevisaoSantander documentoFisicoId={ID} />)
    const card = await screen.findByTestId('rev-san-linha-2')
    expect(card).toHaveTextContent('pertence ao cartão final 2222')
    expect(within(card).getByTestId('rev-san-cartao-2')).toHaveValue(B)
    fireEvent.click(within(card).getByRole('button', { name: 'Confirmar linha' }))
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(1))
    expect(decidir.mock.calls[0]![0]).toMatchObject({ registroId: 2, tipo: 'confirmada', campos: { cartao: B, valorReais: null, dataOriginal: null } })
  })

  it('o lote só existe com linhas elegíveis, explica o que faz e registra uma ação', async () => {
    render(<RevisaoSantander documentoFisicoId={ID} />)
    const lote = await screen.findByTestId('rev-san-lote')
    expect(lote).toHaveTextContent('leitura de valor e data confirmada')
    fireEvent.click(screen.getByTestId('rev-san-aceitar-cartoes'))
    await waitFor(() => expect(aceitarCartoes).toHaveBeenCalledTimes(1))
    expect(aceitarCartoes.mock.calls[0]![0]).toMatchObject({ documentoFisicoId: ID })
    await waitFor(() => expect(screen.queryByTestId('rev-san-lote')).toBeNull())
  })

  it('pronta para incorporar: só então o botão libera, e o resultado é mostrado sem prometer mais do que aconteceu', async () => {
    obter.mockResolvedValue(revisao({ estado: 'pronto-para-incorporar', pendentes: 0, podeIncorporar: true, motivoNaoPode: null, cartoesAceitaveisEmLote: 0, linhas: [linha(1), linha(2), linha(3)] }))
    render(<RevisaoSantander documentoFisicoId={ID} />)
    const botao = await screen.findByTestId('rev-san-incorporar')
    await waitFor(() => expect(botao).toBeEnabled())
    fireEvent.click(botao)
    await waitFor(() => expect(incorporar).toHaveBeenCalledWith(ID))
    expect(await screen.findByTestId('rev-san-resultado')).toHaveTextContent('3 lançamentos entraram pelo fluxo normal de confirmação')
  })

  it('recusa da incorporação explica o motivo; equivalente existente não promete lançamentos novos', async () => {
    obter.mockResolvedValue(revisao({ estado: 'pronto-para-incorporar', pendentes: 0, podeIncorporar: true, motivoNaoPode: null, cartoesAceitaveisEmLote: 0, linhas: [linha(1)] }))
    incorporar.mockResolvedValueOnce({ resultado: 'recusada', motivo: 'reconciliacao-nao-comprovada' })
    render(<RevisaoSantander documentoFisicoId={ID} />)
    fireEvent.click(await screen.findByTestId('rev-san-incorporar'))
    expect(await screen.findByTestId('rev-san-resultado')).toHaveTextContent('a soma ainda não bate com o resumo impresso')

    incorporar.mockResolvedValueOnce({ resultado: 'equivalente-existente', itensCriados: 0, conferencia: revisao().conferencia })
    fireEvent.click(screen.getByTestId('rev-san-incorporar'))
    await waitFor(() => expect(screen.getByTestId('rev-san-resultado')).toHaveTextContent('Nada foi duplicado'))
  })

  it('documento incorporado fica somente leitura', async () => {
    obter.mockResolvedValue(revisao({ estado: 'incorporado', pendentes: 0, podeIncorporar: false, motivoNaoPode: null, cartoesAceitaveisEmLote: 0, linhas: [linha(1, { decisao: { tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: null, cartao: null }, versao: 1 } })] }))
    render(<RevisaoSantander documentoFisicoId={ID} />)
    await screen.findByTestId('rev-san')
    expect(screen.getByTestId('rev-san-estado-documento')).toHaveTextContent('Incorporada aos totais')
    expect(screen.queryByTestId('rev-san-incorporar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Confirmar linha' })).toBeNull()
  })

  it('valores ocultos: nenhum valor, candidato nem recorte existe no DOM e confirmar fica bloqueado até mostrar', async () => {
    render(<><BotaoPrivacidade /><RevisaoSantander documentoFisicoId={ID} /></>)
    const card = await screen.findByTestId('rev-san-linha-1')
    expect(card).toHaveTextContent('108,00')
    fireEvent.click(screen.getByRole('button', { name: /ocultar valores/i }))
    await waitFor(() => expect(screen.queryByRole('img')).toBeNull())
    const html = document.body.innerHTML
    expect(html).not.toContain('108,00')
    expect(html).not.toContain('100,00')
    expect(html).not.toContain('380,00')
    expect(within(screen.getByTestId('rev-san-linha-1')).getByRole('button', { name: 'Confirmar linha' })).toBeDisabled()
  })

  describe('sugestão de fechamento', () => {
    const proposta = { tipo: 'unica' as const, alteracoes: [{ registroId: 1, valorReais: 280 }] }
    // o teste de valores ocultos acima deixa a preferência de privacidade gravada
    beforeEach(() => localStorage.clear())

    it('mostra a linha e o valor sugerido, mas só preenche o campo: nada é decidido até a pessoa confirmar', async () => {
      obter.mockResolvedValue(revisao({ propostaFechamento: proposta }))
      render(<RevisaoSantander documentoFisicoId={ID} />)
      const bloco = await screen.findByTestId('rev-san-proposta')
      expect(bloco).toHaveTextContent('única combinação')
      expect(screen.getByTestId('rev-san-proposta-1')).toHaveTextContent('de 100,00 para 280,00')
      expect(bloco).toHaveTextContent('não altera nenhum valor sozinho')
      const card = screen.getByTestId('rev-san-linha-1')
      expect(within(card).getByLabelText('Valor')).toHaveValue('100,00')
      fireEvent.click(screen.getByTestId('rev-san-usar-sugestao-1'))
      expect(within(card).getByLabelText('Valor')).toHaveValue('280,00')
      expect(decidir).not.toHaveBeenCalled()
      expect(incorporar).not.toHaveBeenCalled()
      fireEvent.click(within(card).getByRole('button', { name: 'Confirmar linha' }))
      await waitFor(() => expect(decidir).toHaveBeenCalledTimes(1))
      expect(decidir.mock.calls[0]![0]).toMatchObject({ registroId: 1, tipo: 'confirmada', campos: { valorReais: 280 } })
    })

    it('sem combinação única não há bloco nem botão; valores ocultos não vazam a sugestão', async () => {
      obter.mockResolvedValue(revisao({ propostaFechamento: { tipo: 'ambigua' } }))
      const { unmount } = render(<RevisaoSantander documentoFisicoId={ID} />)
      await screen.findByTestId('rev-san')
      expect(screen.queryByTestId('rev-san-proposta')).toBeNull()
      expect(screen.queryByTestId('rev-san-usar-sugestao-1')).toBeNull()
      unmount()

      obter.mockResolvedValue(revisao({ propostaFechamento: proposta }))
      render(<><BotaoPrivacidade /><RevisaoSantander documentoFisicoId={ID} /></>)
      await screen.findByTestId('rev-san-proposta')
      fireEvent.click(screen.getByRole('button', { name: /ocultar valores/i }))
      await waitFor(() => expect(screen.getByTestId('rev-san-proposta-1')).toHaveTextContent('valor oculto'))
      expect(document.body.innerHTML).not.toContain('280,00')
      expect(screen.queryByTestId('rev-san-usar-sugestao-1')).toBeNull()
    })
  })
})
