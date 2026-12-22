// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Pendencias } from './Pendencias'
import { comporDecisoes } from '../home/useDecisoesPendentes'
import { HomeDecisoes } from '../home/HomeDecisoes'
import type { LinhaOcrAssistidoIpc, PendenciasOcrIpc, ResumoOcrAssistidoIpc } from '../../../application/ipc-contract'

/**
 * Revisão OCR pendente continua acessível e sinalizada (Home, selo, Pendências); nunca "Tudo certo" com revisão pendente; a
 * contagem de decisões nunca se mistura com "A classificar"; retomar abre a MESMA revisão persistida (sem reprocessar).
 */
const DOC = 'd'.repeat(64)
const resumo = (pendentes: number): ResumoOcrAssistidoIpc => ({
  documentoFisicoId: DOC,
  estado: 'parcialmente-revisado',
  reconciliacao: 'pendente',
  paginas: 1,
  linhasDocumentais: 3,
  lancamentosAtuais: 3,
  classificacoes: { A: 3, B: 0, C: 0 },
  pendentes,
  confirmadas: 3 - pendentes,
  rejeitadas: 0,
  promovidas: 3 - pendentes,
  reaproveitado: true
})
// Documento com linha de classe C (não lida com segurança) PRECISA de você; só classe B é conferência opcional.
const OCR_UM_C: PendenciasOcrIpc = { estado: 'ok', documentos: [{ documentoFisicoId: DOC, nomeArquivo: 'fatura.pdf', resumo: { ...resumo(2), classificacoes: { A: 3, B: 0, C: 2 } } }] }
const OCR_UM: PendenciasOcrIpc = { estado: 'ok', documentos: [{ documentoFisicoId: DOC, nomeArquivo: 'fatura.pdf', resumo: resumo(2) }] }
const OCR_VAZIO: PendenciasOcrIpc = { estado: 'ok', documentos: [] }
const ITENS_VAZIO = { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] }
const SANT_VAZIO = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] }
const ITAU_VAZIO = { estado: 'ok', filtroAtivo: false, grupos: [], semResolucao: [], correspondenciasOcr: [] }
const C6_VAZIO = { estado: 'ok', pendentes: [], decisoesAtivas: [], documentos: [] }
const FONTES = { itens: ITENS_VAZIO as never, santander: SANT_VAZIO as never, itau: ITAU_VAZIO as never, c6: C6_VAZIO as never }

function linha(id: number): LinhaOcrAssistidoIpc {
  return {
    id,
    ordem: id - 1,
    pagina: 1,
    secao: 'lancamentos-atuais',
    bbox: { x: 1, y: 1, largura: 1, altura: 1 },
    classificacao: 'A',
    motivoRetencao: null,
    sugestao: { data: `0${id}/03`, descricao: `ITEM ${id}`, parcela: null, valorReais: 10 * id, sinal: 'positivo' },
    evidencias: [],
    recorteDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    decisao: null,
    promovida: false
  }
}

const listar = vi.fn()
const decidir = vi.fn()
const pendentes = vi.fn()

function configurar(ocr: PendenciasOcrIpc | 'falha' | undefined, semFinalidade = 0) {
  pendentes.mockReset()
  if (ocr === 'falha') pendentes.mockRejectedValue(new Error('x'))
  else pendentes.mockResolvedValue(ocr)
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: { documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]) }, // fonte de competências (Pendências): sem ela a tela é incompleta e, de propósito, nunca diz "Tudo certo"
    pendencias: { resumo: vi.fn().mockResolvedValue(ITENS_VAZIO), aplicarDecisao: vi.fn() },
    vigenciaSantander: { pendencias: vi.fn().mockResolvedValue(SANT_VAZIO) },
    faturasItau: { pendencias: vi.fn().mockResolvedValue(ITAU_VAZIO) },
    faturaC6: { pendencias: vi.fn().mockResolvedValue(C6_VAZIO) },
    home: { resumo: vi.fn().mockResolvedValue({ movimentacoesSemFinalidade: semFinalidade }) },
    ocrAssistido: { pendentes, listar, decidir, cancelar: vi.fn(), onProgresso: vi.fn(() => () => {}) }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  listar.mockResolvedValue({ resumo: resumo(2), linhas: [linha(1), linha(2)] })
  decidir.mockResolvedValue(resumo(1))
})
afterEach(() => localStorage.removeItem('aureon:ocultarValores'))

describe('Composição das decisões com revisão OCR pendente', () => {
  it('conta a revisão OCR como decisão (por documento) e nunca como "A classificar"', () => {
    const c = comporDecisoes({ ...FONTES, ocr: OCR_UM_C })
    expect(c.total).toBe(1)
    expect(c.decisoes).toEqual([expect.objectContaining({ fonte: 'ocr', quantidade: 1, nivel: 'precisa-de-voce' })])
    expect(c.incompleto).toBe(false)
  })

  it('Fatura OCR sem linha de classe C é só "para conferir": não entra no total do selo nem do "precisam de você"', () => {
    const c = comporDecisoes({ ...FONTES, ocr: OCR_UM })
    expect(c).toMatchObject({ total: 0, paraConferir: 1 })
    expect(c.decisoes).toEqual([expect.objectContaining({ fonte: 'ocrConferir', quantidade: 1, nivel: 'para-conferir' })])
  })

  it('sem revisão pendente não conta; fonte ausente é ignorada; falha da fonte torna a leitura incompleta (nunca "Tudo certo")', () => {
    expect(comporDecisoes({ ...FONTES, ocr: OCR_VAZIO }).total).toBe(0)
    expect(comporDecisoes(FONTES)).toMatchObject({ total: 0, incompleto: false })
    expect(comporDecisoes({ ...FONTES, ocr: 'erro' })).toMatchObject({ total: 0, incompleto: true })
    expect(comporDecisoes({ ...FONTES, ocr: { estado: 'erro' } })).toMatchObject({ incompleto: true })
  })

  it('a Home não diz "Tudo certo" com revisão OCR pendente e separa "A classificar"', () => {
    render(<HomeDecisoes decisoes={comporDecisoes({ ...FONTES, ocr: OCR_UM_C })} aClassificar={4} onNavigate={vi.fn()} />)
    expect(screen.queryByTestId('home-sem-pendencias')).toBeNull()
    expect(screen.getByTestId('home-decisao-ocr')).toHaveTextContent('1 fatura tem linha que o Aureon não conseguiu ler com segurança')
    expect(screen.getByTestId('home-pendencias')).toHaveTextContent('1 decisão precisa de você')
    expect(screen.getByTestId('home-a-classificar')).toHaveTextContent('4 movimentações aguardam classificação')
  })
})

describe('Pendências lista e retoma a revisão OCR persistida', () => {
  it('com revisão pendente: nada de "Tudo certo"; cabeçalho e seção sinalizam; "A classificar" fora da contagem', async () => {
    configurar(OCR_UM_C, 3)
    render(<Pendencias onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('pendencias-ocr')).toBeInTheDocument()
    expect(screen.queryByTestId('pendencias-vazio')).toBeNull()
    expect(screen.getByTestId('pendencias-cabecalho')).toHaveTextContent('1 decisão precisa de você')
    expect(screen.getByTestId('pendencias-tipos')).toHaveTextContent('1 fatura com linha de leitura incerta (OCR)')
    expect(screen.getByTestId('pendencias-ocr-cabecalho')).toHaveTextContent('1 revisão de fatura precisa de você')
    expect(screen.getByTestId(`pendencia-ocr-resumo-${DOC}`)).toHaveTextContent('2 linhas aguardam sua decisão · 1 confirmadas · 0 rejeitadas')
    expect(screen.getByTestId('pendencias-a-classificar')).toHaveTextContent('3 movimentações a classificar')
    expect(screen.getByTestId('pendencias-cabecalho')).not.toHaveTextContent('4')
  })

  it('sem revisão pendente: "Tudo certo" e a verificação declara as revisões OCR', async () => {
    configurar(OCR_VAZIO)
    render(<Pendencias onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('pendencias-vazio')).toBeInTheDocument()
    expect(screen.getByTestId('pendencias-verificadas')).toHaveTextContent('revisões de fatura (OCR)')
  })

  it('falha ao ler as revisões OCR nunca vira "Tudo certo"', async () => {
    configurar('falha')
    render(<Pendencias onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('pendencias-ocr-erro')).toHaveTextContent('Isso não significa que não haja nenhuma')
    expect(screen.queryByTestId('pendencias-vazio')).toBeNull()
  })

  it('"Retomar revisão" abre a MESMA revisão persistida (listar, sem reprocessar) e cada decisão relê a contagem', async () => {
    configurar(OCR_UM)
    render(<Pendencias onNavigate={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(`pendencia-ocr-retomar-${DOC}`))
    const primeira = await screen.findByTestId('ocr-linha-1')
    expect(listar).toHaveBeenCalledWith(DOC)
    expect(within(primeira).getByRole('img').getAttribute('src')).toContain('data:image/png')
    const antes = pendentes.mock.calls.length
    fireEvent.click(within(primeira).getByRole('button', { name: 'Confirmar linha' }))
    await waitFor(() => expect(decidir).toHaveBeenCalledTimes(1))
    expect(decidir.mock.calls[0]![0]).toMatchObject({ linhaId: 1, tipo: 'confirmada' })
    await waitFor(() => expect(pendentes.mock.calls.length).toBeGreaterThan(antes))
  })

  it('retomada respeita "Ocultar valores": sem recorte nem valor no DOM', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    configurar(OCR_UM)
    const { container } = render(<Pendencias onNavigate={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(`pendencia-ocr-retomar-${DOC}`))
    await screen.findByTestId('ocr-linha-1')
    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(container.innerHTML).not.toMatch(/10,00|20,00|10\.00|20\.00/)
  })
})
