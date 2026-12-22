// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AdicionarDocumentos } from './AdicionarDocumentos'
import { MENSAGEM_BANCO_OCUPADO, reiniciarImportacaoParaTeste } from './importacao-store'
import { CODIGO_BANCO_OCUPADO } from '../../../application/banco-ocupado'
import type { DocumentoHistoricoIpc, ProcessarArquivoResult } from '../../../application/ipc-contract'

/**
 * Cada estado de documento tem o SEU aviso: processando, pendente de processamento, fora dos totais (divergente), formato não suportado,
 * falha técnica, proteção/credencial e banco ocupado. Nenhum é apresentado como "organizado" quando não entrou nos resultados, e todo
 * aviso de "não entrou" diz por quê, o que aconteceu com os dados e o que fazer.
 */
function configurar(processar: () => Promise<ProcessarArquivoResult>, historico: DocumentoHistoricoIpc[] = []) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    documentos: { processarArquivo: vi.fn(processar), listarOrganizados: vi.fn().mockResolvedValue(historico) }
  }
}

async function enviarArquivo() {
  const arquivo = new File([new Uint8Array([1, 2, 3])], 'documento.pdf', { type: 'application/pdf' })
  Object.defineProperty(arquivo, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer })
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [arquivo] } })
  await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Importação concluída'))
}

const SANTANDER = (reconciliacao: 'exata' | 'divergente' | 'indisponivel'): ProcessarArquivoResult => ({
  reconhecido: true,
  modelo: 'fatura-santander',
  formato: 'Fatura de cartão Santander',
  comprasPreparadas: 1,
  saquesPreparados: 0,
  pagamentosIdentificados: 1,
  creditosNaoClassificados: 0,
  encargosPreparados: 0,
  tarifasPreparadas: 0,
  parcelasIdentificadas: 0,
  internacionaisIdentificadas: 0,
  reconciliacao,
  lancamentosRetidosPorDivergencia: reconciliacao === 'exata' ? 0 : 1,
  reaproveitado: false,
  documentoFisicoId: 'doc-fatura'
})

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste()
})

const orientacao = () => screen.getByTestId('documento-orientacao')

describe('avisos de documentos na importação', () => {
  it('fatura Santander que não confere com o resumo: guardada, FORA dos totais, com porquê, dados e próximo passo (nunca "organizado")', async () => {
    configurar(async () => SANTANDER('divergente'))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    const estado = screen.getByTestId('documento-estado')
    expect(estado).toHaveClass('documento-estado--atencao')
    expect(estado).not.toHaveClass('documento-estado--ok')
    expect(estado).toHaveTextContent('Documento guardado, mas fora dos totais')
    expect(estado).not.toHaveTextContent(/organizado/i)
    expect(orientacao()).toHaveTextContent('não confere com o resumo impresso')
    expect(orientacao()).toHaveTextContent('guardados como evidência')
    expect(orientacao()).toHaveTextContent('O que fazer')
  })

  it('fatura Santander sem resumo legível: aviso próprio, também fora dos totais', async () => {
    configurar(async () => SANTANDER('indisponivel'))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-estado')).toHaveClass('documento-estado--atencao')
    expect(orientacao()).toHaveTextContent('resumo impresso desta fatura não pôde ser lido')
  })

  it('fatura Santander que confere: segue como recebida, sem aviso de "fora dos totais"', async () => {
    configurar(async () => SANTANDER('exata'))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-estado')).toHaveClass('documento-estado--ok')
    expect(screen.queryByTestId('documento-orientacao')).toBeNull()
  })

  it('processamento pendente: itens extraídos e guardados, ainda fora dos totais, com o próximo passo e sem pedir decisão', async () => {
    configurar(async () => ({ reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'Extrato Santander', reaproveitado: false, movimentacoesPreparadas: 5, movimentacoesPromovidas: 2 }) as ProcessarArquivoResult)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-processamento-pendente')).toHaveTextContent('3 movimentações extraídas aguardam processamento e ainda não entram nos totais')
    expect(orientacao()).toHaveTextContent('Retomar processamento')
    expect(orientacao()).toHaveTextContent('Não é uma decisão sua')
  })

  it.each([
    ['Este tipo de documento ainda não é suportado pelo Aureon.', 'não reconheceu a estrutura'],
    ['Não foi possível concluir o processamento deste documento.', 'falha ao ler este documento'],
    ['Não foi possível abrir este documento protegido.', 'proteção (senha)'],
    ['Não foi possível acessar a credencial necessária para abrir este documento.', 'senha cadastrada']
  ])('não reconhecido (%s): mensagem original preservada + orientação própria', async (mensagem, trecho) => {
    configurar(async () => ({ reconhecido: false, mensagem }))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-estado')).toHaveTextContent(mensagem)
    expect(screen.getByTestId('documento-estado')).not.toHaveTextContent(/organizado/i)
    expect(orientacao()).toHaveTextContent(trecho)
    expect(orientacao()).toHaveTextContent('Seus dados')
    expect(orientacao()).toHaveTextContent('O que fazer')
    expect(orientacao()).toHaveTextContent('arquivo original')
  })

  it('mensagem desconhecida não ganha orientação inventada', async () => {
    configurar(async () => ({ reconhecido: false, mensagem: 'Uma mensagem qualquer.' }))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.queryByTestId('documento-orientacao')).toBeNull()
  })

  it('banco ocupado: mensagem própria (o que aconteceu, original intacto, tentar de novo) e nunca o código técnico', async () => {
    configurar(async () => {
      throw new Error(`Error invoking remote method 'documentos:processarArquivo': Error: ${CODIGO_BANCO_OCUPADO}`)
    })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    const estado = screen.getByTestId('documento-estado')
    expect(estado).toHaveTextContent(MENSAGEM_BANCO_OCUPADO)
    expect(estado).toHaveTextContent('não foi concluída')
    expect(estado).not.toHaveTextContent(CODIGO_BANCO_OCUPADO)
    expect(estado).not.toHaveTextContent(/organizado/i)
    expect(screen.queryByTestId('documento-orientacao')).toBeNull() // a mensagem já traz porquê, estado e próximo passo
  })
})

describe('orientação da fatura Santander retida: aponta a revisão só quando ela existe', () => {
  it('com revisão disponível, manda abrir Pendências; sem ela (documento antigo), continua dizendo que nenhum ajuste resolve', async () => {
    configurar(async () => ({ ...SANTANDER('divergente'), revisaoDisponivel: true }))
    const { unmount } = render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(orientacao()).toHaveTextContent('Abra Pendências e revise esta fatura')
    expect(orientacao()).not.toHaveTextContent('Nenhum ajuste seu resolve isto agora')
    unmount()
    reiniciarImportacaoParaTeste()
    configurar(async () => SANTANDER('divergente'))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(orientacao()).toHaveTextContent('Nenhum ajuste seu resolve isto agora')
  })
  it('o histórico persistido também aponta a revisão quando ela existe', async () => {
    configurar(async () => ({ reconhecido: false, mensagem: 'x' }), [{ documentoFisicoId: 'rev', nomeArquivoOriginal: 'f.pdf', formato: 'Fatura de cartão Santander', quantidadeMovimentacoes: 0, quantidadePosicoes: 0, quantidadeReceitas: 0, periodo: null, foraDosTotais: { motivo: 'nao-confere-com-resumo', revisaoDisponivel: true } }])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    const cartao = await screen.findByTestId('documento-organizado-rev')
    expect(within(cartao).getByTestId('documento-orientacao')).toHaveTextContent('Abra Pendências e revise esta fatura')
  })
})

describe('histórico de documentos (persistido)', () => {
  const doc = (extra: Partial<DocumentoHistoricoIpc>): DocumentoHistoricoIpc => ({
    documentoFisicoId: 'abc',
    nomeArquivoOriginal: 'fatura.pdf',
    formato: 'Fatura de cartão Santander',
    quantidadeMovimentacoes: 0,
    quantidadePosicoes: 0,
    quantidadeReceitas: 0,
    periodo: null,
    ...extra
  })

  it('documento fora dos totais NÃO aparece como "✓ Organizado": selo de atenção + orientação', async () => {
    configurar(async () => ({ reconhecido: false, mensagem: 'x' }), [doc({ foraDosTotais: { motivo: 'nao-confere-com-resumo' } }), doc({ documentoFisicoId: 'ok', nomeArquivoOriginal: 'outra.pdf' })])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    const cartao = await screen.findByTestId('documento-organizado-abc')
    expect(within(cartao).getByTestId('documento-organizado-abc-fora-dos-totais')).toHaveTextContent('Guardado — fora dos totais')
    expect(cartao).not.toHaveTextContent('✓ Organizado')
    expect(within(cartao).getByTestId('documento-orientacao')).toHaveTextContent('não confere com o resumo impresso')
    const normal = screen.getByTestId('documento-organizado-ok')
    expect(normal).toHaveTextContent('✓ Organizado')
    expect(within(normal).queryByTestId('documento-orientacao')).toBeNull()
  })
})
