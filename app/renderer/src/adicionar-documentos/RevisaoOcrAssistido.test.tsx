// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BotaoPrivacidade } from '../privacidade'
import { RevisaoOcrAssistido } from './RevisaoOcrAssistido'
import type { LinhaOcrAssistidoIpc, ProcessarArquivoResultadoOcrAssistido, ResumoOcrAssistidoIpc } from '../../../application/ipc-contract'

const resumo: ResumoOcrAssistidoIpc = {
  documentoFisicoId: 'a'.repeat(64),
  estado: 'aguardando-revisao',
  reconciliacao: 'pendente',
  paginas: 2,
  linhasDocumentais: 3,
  lancamentosAtuais: 3,
  classificacoes: { A: 1, B: 1, C: 1 },
  pendentes: 3,
  confirmadas: 0,
  rejeitadas: 0,
  promovidas: 0,
  reaproveitado: false
}

function linha(id: number, classificacao: 'A' | 'B' | 'C', valorReais: number | null): LinhaOcrAssistidoIpc {
  return {
    id,
    ordem: id - 1,
    pagina: 1,
    secao: 'lancamentos-atuais',
    bbox: { x: 10, y: 20, largura: 30, altura: 40 },
    classificacao,
    motivoRetencao: classificacao === 'A' ? null : classificacao === 'B' ? 'ambiguidade-critica' : 'evidencia-insuficiente',
    sugestao: { data: id === 3 ? null : `0${id}/02`, descricao: id === 3 ? null : `ITEM ${id}`, parcela: null, valorReais, sinal: valorReais !== null && valorReais < 0 ? 'negativo' : 'positivo' },
    evidencias: [],
    recorteDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    decisao: null,
    promovida: false
  }
}

const resultado: ProcessarArquivoResultadoOcrAssistido = {
  reconhecido: true,
  modelo: 'ocr-assistido',
  formato: 'Fatura Itaú — revisão OCR',
  documentoFisicoId: resumo.documentoFisicoId,
  jobId: null,
  estado: 'aguardando-revisao',
  resumo,
  reaproveitado: false
}

const listar = vi.fn()
const decidir = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  listar.mockResolvedValue({ resumo, linhas: [linha(1, 'A', 10), linha(2, 'B', 20), linha(3, 'C', null)] })
  decidir.mockResolvedValue(resumo)
  ;(window as unknown as { aureon: unknown }).aureon = {
    ocrAssistido: { listar, decidir, cancelar: vi.fn(), onProgresso: vi.fn(() => () => {}) }
  }
})

describe('revisão OCR assistida', () => {
  it('mostra recorte/A-B-C/pendências e nunca confirma A silenciosamente', async () => {
    render(<RevisaoOcrAssistido resultado={resultado} />)
    await screen.findByTestId('ocr-linha-1')
    expect(screen.getByTestId('ocr-revisao')).toHaveTextContent('Este documento NÃO está completo')
    expect(screen.getByTestId('ocr-revisao')).toHaveTextContent('A 1 · B 1 · C 1')
    expect(screen.getAllByRole('img')).toHaveLength(3)
    expect(decidir).not.toHaveBeenCalled()

    fireEvent.click(within(screen.getByTestId('ocr-linha-2')).getByRole('button', { name: 'Confirmar linha' }))
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(1))
    expect(decidir.mock.calls[0]![0]).toMatchObject({ linhaId: 2, tipo: 'confirmada', campos: { data: '02/02', descricao: 'ITEM 2', valorReais: 20, sinal: 'positivo' } })

    fireEvent.click(within(screen.getByTestId('ocr-linha-3')).getByRole('button', { name: 'Rejeitar linha' }))
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(2))
    expect(decidir.mock.calls[1]![0]).toMatchObject({ linhaId: 3, tipo: 'rejeitada', campos: null })
  })

  it('prioriza a edição humana existente e bloqueia promoção de linha inválida/zero', async () => {
    const editada = linha(1, 'A', 10)
    editada.decisao = { tipo: 'confirmada', versao: 2, camposHumanos: { data: '09/02', descricao: 'DECISAO HUMANA', parcela: null, valorReais: 99, sinal: 'positivo' } }
    listar.mockResolvedValue({ resumo, linhas: [editada, linha(3, 'C', null)] })
    render(<RevisaoOcrAssistido resultado={resultado} />)
    const primeira = await screen.findByTestId('ocr-linha-1')
    expect(within(primeira).getByLabelText('Data')).toHaveValue('09/02')
    expect(within(primeira).getByLabelText('Descrição')).toHaveValue('DECISAO HUMANA')
    expect(within(primeira).getByLabelText('Valor')).toHaveValue('99,00')

    const invalida = screen.getByTestId('ocr-linha-3')
    expect(within(invalida).getByLabelText('Valor')).toHaveValue('')
    fireEvent.click(within(invalida).getByRole('button', { name: 'Confirmar linha' }))
    // QA-OCR-02: o aviso aponta os campos, e cada campo explica o seu problema.
    expect(await within(invalida).findByRole('alert')).toHaveTextContent('Corrija os campos indicados antes de confirmar: Data, Descrição, Valor.')
    expect(within(invalida).getByTestId('ocr-erro-valor-3')).toHaveTextContent('Informe o valor')
    expect(decidir).not.toHaveBeenCalled()
  })

  it('QA-OCR-02: erro por campo — data fora do formato, mês inválido, valor mal escrito e parcela incompleta; nada é enviado', async () => {
    listar.mockResolvedValue({ resumo, linhas: [linha(1, 'A', 10)] })
    render(<RevisaoOcrAssistido resultado={resultado} />)
    const l = await screen.findByTestId('ocr-linha-1')
    const confirmar = () => fireEvent.click(within(l).getByRole('button', { name: 'Confirmar linha' }))
    fireEvent.change(within(l).getByLabelText('Data'), { target: { value: '5/3' } })
    confirmar()
    expect(await within(l).findByTestId('ocr-erro-data-1')).toHaveTextContent('Use o formato dd/mm, por exemplo 05/03')
    fireEvent.change(within(l).getByLabelText('Data'), { target: { value: '05/13' } })
    expect(within(l).getByTestId('ocr-erro-data-1')).toHaveTextContent('O mês deve estar entre 01 e 12')
    fireEvent.change(within(l).getByLabelText('Data'), { target: { value: '05/03' } })
    fireEvent.change(within(l).getByLabelText('Valor'), { target: { value: '10,5x' } })
    confirmar()
    expect(await within(l).findByTestId('ocr-erro-valor-1')).toHaveTextContent('Valor inválido')
    fireEvent.change(within(l).getByLabelText('Valor'), { target: { value: '10,50' } })
    fireEvent.change(within(l).getByLabelText('Parcela'), { target: { value: '3' } })
    confirmar()
    expect(await within(l).findByTestId('ocr-erro-parcela-1')).toHaveTextContent('Preencha “Parcela” e “De” juntos')
    expect(within(l).getByRole('alert')).toHaveTextContent('Corrija o campo indicado antes de confirmar: Parcela.')
    expect(decidir).not.toHaveBeenCalled()
    // Parcela e De coerentes: a confirmação segue.
    fireEvent.change(within(l).getByLabelText('De'), { target: { value: '6' } })
    confirmar()
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(1))
    expect(decidir.mock.calls[0]![0]).toMatchObject({ tipo: 'confirmada', campos: { data: '05/03', parcela: { parcelaAtual: 3, totalParcelas: 6 } } })
  })

  it('QA-OCR-02: a leitura original do OCR fica visível e os campos alterados pelo usuário são sinalizados', async () => {
    listar.mockResolvedValue({ resumo, linhas: [linha(1, 'A', 10)] })
    render(<RevisaoOcrAssistido resultado={resultado} />)
    const l = await screen.findByTestId('ocr-linha-1')
    expect(within(l).getByTestId('ocr-origem-1').textContent).toContain('Leitura original do OCR (preservada)')
    expect(within(l).getByTestId('ocr-origem-1').textContent).not.toContain('foram alterados')
    fireEvent.change(within(l).getByLabelText('Descrição'), { target: { value: 'OUTRA DESCRICAO' } })
    expect(within(l).getByTestId('ocr-origem-1').textContent).toContain('os campos destacados foram alterados por você')
    expect(within(l).getByTestId('ocr-dica-parcela-1').textContent).toContain('deixe os dois em branco')
  })

  it('Sinal negativo mostra o aviso de crédito (fora de Entradas e Saídas até identificar); sinal positivo não mostra', async () => {
    listar.mockResolvedValue({ resumo, linhas: [linha(1, 'A', 10), linha(2, 'A', -5)] })
    render(<RevisaoOcrAssistido resultado={resultado} />)
    const compra = await screen.findByTestId('ocr-linha-1')
    const credito = screen.getByTestId('ocr-linha-2')
    expect(within(compra).queryByTestId('ocr-sinal-negativo-aviso')).toBeNull()
    const aviso = within(credito).getByTestId('ocr-sinal-negativo-aviso')
    expect(aviso).toHaveTextContent('Na fatura, compra tem valor positivo')
    expect(aviso).toHaveTextContent('fora de Entradas e Saídas até você identificar a natureza')
    fireEvent.change(within(credito).getByLabelText('Sinal'), { target: { value: 'positivo' } })
    expect(within(credito).queryByTestId('ocr-sinal-negativo-aviso')).toBeNull()
  })
})

describe('revisão OCR assistida — privacidade (Ocultar valores) e recorte', () => {
  const VALOR = 1234.56
  const PNG = 'data:image/png;base64,iVBORw0KGgo='
  afterEach(() => localStorage.removeItem('aureon:ocultarValores'))

  /** Procura o valor (qualquer formatação) em TODO o DOM: texto, atributos (value, placeholder, title, aria-*, src, alt…). */
  const vazamentos = (container: HTMLElement) => {
    const html = container.innerHTML
    const props = [...container.querySelectorAll('input, textarea, select')].map((e) => (e as HTMLInputElement).value).join('|')
    return ['1.234,56', '1234,56', '1234.56', '1.234.56'].filter((f) => html.includes(f) || props.includes(f))
  }

  function montar(oculto: boolean) {
    if (oculto) localStorage.setItem('aureon:ocultarValores', 'true')
    listar.mockResolvedValue({ resumo, linhas: [linha(1, 'A', VALOR), linha(2, 'A', 10)] })
    return render(<><BotaoPrivacidade /><RevisaoOcrAssistido resultado={resultado} /></>)
  }

  it('visível: recorte (data:) correto por linha e campo Valor editável', async () => {
    const { container } = montar(false)
    const primeira = await screen.findByTestId('ocr-linha-1')
    const img = within(primeira).getByRole('img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(PNG)
    expect(img.alt).toBe('Recorte da linha 1 na página 1')
    expect(within(screen.getByTestId('ocr-linha-2')).getByRole('img').getAttribute('alt')).toBe('Recorte da linha 2 na página 1')
    expect(within(primeira).getByLabelText('Valor')).toHaveValue('1.234,56')
    expect(vazamentos(container).length).toBeGreaterThan(0) // sanidade: o detector enxerga o valor quando visível
  })

  it('oculto: NENHUM valor em texto, value, placeholder, title, aria-*, src ou alt; sem imagem do recorte; sem input de valor', async () => {
    const { container } = montar(true)
    const primeira = await screen.findByTestId('ocr-linha-1')
    expect(vazamentos(container)).toEqual([])
    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(container.innerHTML).not.toContain('data:image')
    expect(within(primeira).queryByLabelText('Valor')).toBeNull()
    expect(within(primeira).getByTestId('ocr-valor-oculto-1')).toHaveTextContent('Oculto')
    expect(screen.getByTestId('ocr-recorte-oculto-1')).toHaveTextContent('Recorte oculto')
    // O valor de OUTRA linha (10,00) também não aparece.
    expect(container.innerHTML).not.toMatch(/10,00|10\.00/)
  })

  it('oculto: confirmar exige "Mostrar valores" (nunca confirma às cegas); rejeitar continua possível', async () => {
    montar(true)
    const primeira = await screen.findByTestId('ocr-linha-1')
    expect(within(primeira).getByRole('button', { name: 'Confirmar linha' })).toBeDisabled()
    expect(within(primeira).getByRole('button', { name: 'Rejeitar linha' })).toBeEnabled()
    fireEvent.click(within(primeira).getByRole('button', { name: 'Mostrar valores' }))
    expect(within(primeira).getByLabelText('Valor')).toHaveValue('1.234,56')
    expect(within(primeira).getByRole('button', { name: 'Confirmar linha' })).toBeEnabled()
  })

  it('oculto → visível não altera nenhum dado: a edição feita antes de ocultar volta intacta e a decisão usa o valor real', async () => {
    const { container } = montar(false)
    const primeira = await screen.findByTestId('ocr-linha-1')
    fireEvent.change(within(primeira).getByLabelText('Valor'), { target: { value: '99,90' } })
    fireEvent.change(within(primeira).getByLabelText('Descrição'), { target: { value: 'EDITADA' } })
    fireEvent.click(screen.getByTestId('botao-ocultar-valores'))
    await waitFor(() => expect(within(primeira).queryByLabelText('Valor')).toBeNull())
    expect(container.innerHTML).not.toMatch(/99,90|99\.90/)
    fireEvent.click(screen.getByTestId('botao-ocultar-valores'))
    expect(within(primeira).getByLabelText('Valor')).toHaveValue('99,90')
    expect(within(primeira).getByLabelText('Descrição')).toHaveValue('EDITADA')
    expect((within(primeira).getByRole('img') as HTMLImageElement).getAttribute('src')).toBe(PNG)
    await act(async () => fireEvent.click(within(primeira).getByRole('button', { name: 'Confirmar linha' })))
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(1))
    expect(decidir.mock.calls[0]![0]).toMatchObject({ linhaId: 1, tipo: 'confirmada', campos: { descricao: 'EDITADA', valorReais: 99.9 } })
  })

  it('explica os motivos de retenção da leitura cruzada do valor e da vírgula reconstruída', async () => {
    listar.mockResolvedValue({
      resumo,
      linhas: [
        { ...linha(1, 'B', 16.68), motivoRetencao: 'valor-divergente-entre-leitores' },
        { ...linha(2, 'B', 122.41), motivoRetencao: 'virgula-reconstruida' }
      ]
    })
    render(<RevisaoOcrAssistido resultado={resultado} />)
    await screen.findByTestId('ocr-linha-1')
    expect(screen.getByTestId('ocr-linha-1')).toHaveTextContent('duas leituras do valor divergem')
    expect(screen.getByTestId('ocr-linha-2')).toHaveTextContent('vírgula do valor não aparecia na imagem e foi reconstruída')
  })
})
