// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DocumentoHistoricoIpc } from '../../../application/ipc-contract'
import { AdicionarDocumentos } from './AdicionarDocumentos'
import { filtrarOrganizados, FILTROS_ORGANIZADOS_PADRAO, situacoesDasAbas } from './organizacao-documentos'

/** Redesenho 12/2026: faixa de importação + cinco abas. Só apresentação sobre o que a tela já lia. */
afterEach(() => cleanup())

const historico = (n: number, extra: Partial<DocumentoHistoricoIpc> = {}): DocumentoHistoricoIpc =>
  ({ documentoFisicoId: `d${n}`, nomeArquivoOriginal: `fatura-${n}.xlsx`, formato: 'c6-fatura', periodo: { inicio: { ano: 2026, mes: 3 }, fim: { ano: 2026, mes: 3 } }, quantidadeMovimentacoes: 2, quantidadePosicoes: 0, quantidadeReceitas: 0, excluivel: true, ...extra }) as DocumentoHistoricoIpc

function instalar(lista: DocumentoHistoricoIpc[] | Error, processarArquivo = vi.fn()) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    documentos: { listarOrganizados: vi.fn(async () => { if (lista instanceof Error) throw lista; return lista }), processarArquivo, recusados: vi.fn(async () => ({ estado: 'ok', documentos: [] })) }
  }
  return processarArquivo
}

describe('Documentos — abas', () => {
  it('base vazia abre em "Esta importação" com estado vazio; o teclado percorre as cinco abas', async () => {
    instalar([])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    expect(await screen.findByText('Nenhum ainda')).toBeInTheDocument()
    expect(screen.getByTestId('docs-aba-importacao')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('docs-importacao-vazio')).toBeVisible()
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'End' })
    expect(screen.getByTestId('docs-aba-mes')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('docs-painel-importacao')).not.toBeVisible()
  })

  it('com acervo abre em "Organizados"; fatura sem competência diz que o intervalo é dos movimentos; filtros só recortam a lista', async () => {
    instalar([historico(1), historico(2, { foraDosTotais: { motivo: 'possivel-reapresentacao' } })])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('docs-aba-organizados')).toHaveAttribute('aria-selected', 'true'))
    expect(screen.getByTestId('documento-organizado-d1-periodo')).toHaveTextContent(/^movimentos de .*2026 · sem mês definido$/)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('docs-f-situacao-fora'))
    expect(screen.queryByTestId('documento-organizado-d1')).toBeNull()
    expect(screen.getByTestId('docs-f-resultado')).toHaveTextContent('Mostrando 1 de 2')
    await user.type(screen.getByTestId('docs-f-busca'), 'inexistente')
    expect(screen.getByTestId('docs-organizados-sem-resultado')).toBeVisible()
    await user.click(screen.getByTestId('docs-f-limpar'))
    expect(screen.getByTestId('documento-organizado-d1')).toBeVisible()
  })

  it('documento com linha aguardando decisão é identificado, sem mudar o recorte dos filtros', async () => {
    instalar([historico(1), historico(2, { movimentacoesAguardandoDecisao: 1 })])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('documento-organizado-d2-aguarda')).toHaveTextContent('Aguarda sua decisão')
    expect(screen.getByTestId('documento-organizado-d2-aguardando')).toHaveTextContent('1 movimentação aguarda sua decisão em Pendências e ainda não entra nos totais.')
    expect(screen.queryByTestId('documento-organizado-d1-aguarda')).toBeNull()
    expect(screen.getByTestId('docs-aba-organizados')).toHaveTextContent('2 documentos · 1 aguarda decisão')
    await userEvent.setup().click(screen.getByTestId('docs-f-situacao-nos-totais'))
    expect(screen.getByTestId('docs-f-resultado')).toHaveTextContent('Mostrando 2 de 2')
  })

  it('soltar um arquivo em qualquer ponto da tela importa e leva à aba do resultado', async () => {
    const processar = instalar([historico(1)], vi.fn(() => new Promise(() => undefined)))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('docs-aba-organizados')).toHaveAttribute('aria-selected', 'true'))
    const arquivo = new File(['x'], 'solto.txt')
    fireEvent.drop(screen.getByTestId('documentos-organizados'), { dataTransfer: { files: [arquivo], items: [], types: ['Files'] } })
    await waitFor(() => expect(screen.getByTestId('docs-aba-importacao')).toHaveAttribute('aria-selected', 'true'))
    await waitFor(() => expect(processar).toHaveBeenCalled())
  })

  it('falha de leitura nunca vira número nem "nenhum"', () => {
    const s = situacoesDasAbas({ documentos: [], loteEmAndamento: false, historico: null, erroHistorico: true, recusados: { estado: 'erro' }, vigentes: { porDocumento: null, carregando: false, erro: true } })
    expect([s.organizados.texto, s.faturas.texto, s.recusados.texto, s.mes.texto]).toEqual(['Não lidos', 'Não lidas', 'Não lidos', 'Não lido'])
  })

  it('o filtro padrão não esconde nada', () => {
    const lista = [historico(1), historico(2)]
    expect(filtrarOrganizados(lista, FILTROS_ORGANIZADOS_PADRAO)).toEqual(lista)
  })
})
