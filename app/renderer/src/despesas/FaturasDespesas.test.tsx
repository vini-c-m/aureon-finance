// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PreviaExclusaoDocumentoIpc } from '../../../application/ipc-contract'
import { ExcluirFatura } from './ExcluirFatura'
import { RevisarFatura } from './RevisarFatura'
import { FaturasDespesas } from './FaturasDespesas'

const DOC = 'a'.repeat(64)
const PREVIA: PreviaExclusaoDocumentoIpc = {
  nomeArquivo: 'fatura.pdf', lancamentos: 12, valorComprasCentavos: 123456, decisoesManuais: 3, classificacoesAutomaticas: 5, lotesAfetados: 1, pagamentosVinculados: 1,
  decisoesVigenciaAfetadas: 0, regrasDesativadas: 1, regrasComMenosEvidencia: 0, equivalentesDependentes: [], leituraImagem: null, temCopiaRetida: true, copiaRemovivel: true, bloqueio: null
}
afterEach(() => cleanup())

describe('ExcluirFatura', () => {
  let previa: ReturnType<typeof vi.fn>
  let excluir: ReturnType<typeof vi.fn>
  beforeEach(() => {
    previa = vi.fn(async () => PREVIA)
    excluir = vi.fn(async () => ({ resultado: 'excluida', exclusaoId: 1, modo: 'reimportar', lancamentos: 12, copiaRemovida: false }))
    ;(window as unknown as { aureon: unknown }).aureon = { exclusaoDocumento: { previa, excluir } }
  })

  it('mostra a prévia, avisa que a auditoria permanece e só exclui depois da confirmação; a lista só é atualizada ao fechar', async () => {
    const onExcluida = vi.fn()
    render(<ExcluirFatura documentoFisicoId={DOC} nomeArquivo="fatura.pdf" onFechar={() => undefined} onExcluida={onExcluida} />)
    expect(await screen.findByTestId('excluir-fatura-lancamentos')).toHaveTextContent('12')
    expect(screen.getByTestId('excluir-fatura-manuais')).toHaveTextContent('3')
    expect(screen.getByTestId('excluir-fatura-aviso-auditoria')).toHaveTextContent('não é um apagamento físico')
    expect(screen.getByTestId('excluir-executar')).toBeDisabled()
    await userEvent.click(screen.getByTestId('excluir-confirmar'))
    await userEvent.click(screen.getByTestId('excluir-executar'))
    expect(excluir).toHaveBeenCalledWith(expect.objectContaining({ documentoFisicoId: DOC, modo: 'reimportar', confirmar: true, confirmarRemocaoDaCopia: false }))
    expect(await screen.findByTestId('excluir-fatura-resultado')).toHaveTextContent('Fatura excluída')
    expect(onExcluida).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('excluir-fatura-resultado-fechar'))
    expect(onExcluida).toHaveBeenCalled()
  })

  it('modo "remover do aplicativo" exige confirmar também a remoção da cópia guardada', async () => {
    render(<ExcluirFatura documentoFisicoId={DOC} nomeArquivo={null} onFechar={() => undefined} onExcluida={() => undefined} />)
    await screen.findByTestId('excluir-fatura-previa')
    await userEvent.click(screen.getByTestId('excluir-modo-definitiva'))
    await userEvent.click(screen.getByTestId('excluir-confirmar'))
    expect(screen.getByTestId('excluir-executar')).toBeDisabled()
    await userEvent.click(screen.getByTestId('excluir-confirmar-copia'))
    expect(screen.getByTestId('excluir-executar')).toBeEnabled()
    await userEvent.click(screen.getByTestId('excluir-executar'))
    expect(excluir).toHaveBeenCalledWith(expect.objectContaining({ modo: 'definitiva', confirmarRemocaoDaCopia: true }))
  })

  it('fatura lida por imagem (OCR) também pode ser excluída: mostra o que a revisão tinha e executa como qualquer outra', async () => {
    previa.mockResolvedValueOnce({ ...PREVIA, leituraImagem: { linhas: 81, decididas: 36, pendentes: 45 } })
    render(<ExcluirFatura documentoFisicoId={DOC} nomeArquivo="Visa Azul.pdf" onFechar={() => undefined} onExcluida={() => undefined} />)
    expect(await screen.findByTestId('excluir-fatura-ocr')).toHaveTextContent('81 linhas')
    expect(screen.getByTestId('excluir-fatura-ocr')).toHaveTextContent('36 já confirmadas ou rejeitadas')
    expect(screen.getByTestId('excluir-fatura-ocr')).toHaveTextContent('45 pendentes')
    expect(screen.getByTestId('excluir-fatura-ocr')).toHaveTextContent('recomeça do zero')
    expect(screen.queryByTestId('excluir-fatura-bloqueio')).toBeNull()
    await userEvent.click(screen.getByTestId('excluir-confirmar'))
    await userEvent.click(screen.getByTestId('excluir-executar'))
    expect(excluir).toHaveBeenCalledWith(expect.objectContaining({ documentoFisicoId: DOC, modo: 'reimportar', confirmar: true }))
  })

  it('bloqueio (cópia equivalente dependente): explica e não oferece excluir', async () => {
    previa.mockResolvedValueOnce({ ...PREVIA, bloqueio: 'equivalente-dependente', equivalentesDependentes: ['copia.pdf'] })
    render(<ExcluirFatura documentoFisicoId={DOC} nomeArquivo="fatura.pdf" onFechar={() => undefined} onExcluida={() => undefined} />)
    expect(await screen.findByTestId('excluir-fatura-bloqueio')).toHaveTextContent('copia.pdf')
    expect(screen.queryByTestId('excluir-executar')).toBeNull()
  })
})

describe('RevisarFatura', () => {
  it('marca, escolhe categoria, vê a prévia, aplica e pode desfazer; decisão manual só entra com pedido explícito', async () => {
    const itens = [
      { id: 1, data: '06/03', descricao: 'LOJA UM', valor: '100.00', categoria: null, subcategoria: null, origem: null, documentoRef: 'dREF' },
      { id: 2, data: '07/03', descricao: 'LOJA DOIS', valor: '250.00', categoria: 'Casa', subcategoria: 'Mercado', origem: 'manual', documentoRef: 'dREF' },
      { id: 3, data: '08/03', descricao: 'OUTRA FATURA', valor: '9.00', categoria: null, subcategoria: null, origem: null, documentoRef: 'dOUTRA' }
    ]
    const previa = vi.fn(async () => ({ resultado: 'ok', selecionadas: 2, aAlterar: 2, semMudanca: 0, manuaisSobrescritas: 1, manuaisProtegidas: 0, naoSelecionadasPreservadas: 0, totalValor: '350.00', mudaFluxo: false, saidasAntes: '350.00', saidasDepois: '350.00', entradasAntes: '0.00', entradasDepois: '0.00' }))
    const aplicar = vi.fn(async () => ({ resultado: 'aplicado', loteRef: 'l7', aplicados: 2, manuaisSobrescritas: 1 }))
    const desfazer = vi.fn(async () => ({ resultado: 'revertido', revertidos: 2, naoRevertidos: 0 }))
    ;(window as unknown as { aureon: unknown }).aureon = {
      movimentacoes: { listar: async () => itens },
      taxonomia: { listar: async () => [{ categoria: 'Casa', subcategoria: 'Mercado' }] },
      revisaoDocumento: { previa, aplicar },
      revisaoLote: { desfazer }
    }
    const onAlterou = vi.fn()
    render(<RevisarFatura documentoFisicoId={DOC} documentoRef="dREF" nomeArquivo="f.pdf" onFechar={() => undefined} onAlterou={onAlterou} />)
    await screen.findByTestId('revisar-fatura-lista')
    expect(screen.queryByTestId('revisar-item-3')).toBeNull() // só as compras desta fatura
    await userEvent.click(screen.getByTestId('revisar-marcar-todas'))
    await userEvent.selectOptions(screen.getByTestId('revisar-categoria'), 'Casa')
    await userEvent.selectOptions(screen.getByTestId('revisar-subcategoria'), 'Mercado')
    expect(screen.getByTestId('revisar-manuais')).toHaveTextContent('1 das marcadas é uma decisão sua')
    await userEvent.click(screen.getByTestId('revisar-incluir-manuais'))
    await userEvent.click(screen.getByTestId('revisar-conferir'))
    expect(previa).toHaveBeenCalledWith(expect.objectContaining({ documentoFisicoId: DOC, entidadeIds: [1, 2], categoria: 'Casa', subcategoria: 'Mercado', incluirDecisoesManuais: true }))
    expect(await screen.findByTestId('revisar-previa-manuais')).toHaveTextContent('substituídas: 1')
    await userEvent.click(screen.getByTestId('revisar-aplicar'))
    expect(aplicar).toHaveBeenCalledWith(expect.objectContaining({ chaveSolicitacao: expect.any(String) }))
    expect(await screen.findByTestId('revisar-mensagem')).toHaveTextContent('2 compras atualizadas')
    expect(onAlterou).toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('revisar-desfazer'))
    expect(desfazer).toHaveBeenCalledWith(expect.objectContaining({ loteRef: 'l7' }))
    await waitFor(() => expect(screen.getByTestId('revisar-mensagem')).toHaveTextContent('Desfeito'))
  })
})

describe('FaturasDespesas', () => {
  it('lista só faturas excluíveis, com revisar/excluir, e a exclusão feita com "Desfazer" quando seguro', async () => {
    const reverter = vi.fn(async () => ({ resultado: 'revertida', restauradas: 3 }))
    ;(window as unknown as { aureon: unknown }).aureon = {
      documentos: { listarOrganizados: async () => [
        { documentoFisicoId: DOC, nomeArquivoOriginal: 'fatura.pdf', formato: 'Fatura de cartão Santander', quantidadeMovimentacoes: 3, quantidadePosicoes: 0, quantidadeReceitas: 0, periodo: null, excluivel: true },
        { documentoFisicoId: 'c'.repeat(64), nomeArquivoOriginal: 'extrato.xlsx', formato: 'Extrato', quantidadeMovimentacoes: 9, quantidadePosicoes: 0, quantidadeReceitas: 0, periodo: null, excluivel: false }
      ] },
      exclusaoDocumento: { listar: async () => [{ exclusaoId: 4, documentoFisicoId: 'd'.repeat(64), nomeArquivo: 'antiga.pdf', modo: 'reimportar', estado: 'ativa', criadoEm: 't', podeReverter: true, lancamentos: 3 }], reverter }
    }
    render(<FaturasDespesas />)
    expect(await screen.findAllByTestId('fatura-item')).toHaveLength(1)
    expect(screen.getByTestId('fatura-excluida-4')).toHaveTextContent('antiga.pdf')
    await userEvent.click(screen.getByTestId('fatura-excluida-4-desfazer'))
    expect(reverter).toHaveBeenCalledWith(4)
    expect(await screen.findByTestId('faturas-mensagem')).toHaveTextContent('Exclusão desfeita')
  })
})

describe('Falha de leitura nunca vira "nenhuma fatura" nem "fatura sem compras"', () => {
  const FATURA = { documentoFisicoId: DOC, documentoRef: 'ref-1', nomeArquivoOriginal: 'fatura.pdf', formato: 'Fatura de cartão Santander', quantidadeMovimentacoes: 3, quantidadePosicoes: 0, quantidadeReceitas: 0, periodo: null, excluivel: true }

  it('releitura que falha preserva a lista já carregada, declarada como não atualizada, e Tentar novamente recupera', async () => {
    const listarOrganizados = vi.fn().mockResolvedValueOnce([FATURA]).mockRejectedValueOnce(new Error('AUREON_LEITURA_INDISPONIVEL')).mockResolvedValue([FATURA])
    ;(window as unknown as { aureon: unknown }).aureon = { documentos: { listarOrganizados }, exclusaoDocumento: { listar: async () => [] } }
    const { rerender } = render(<FaturasDespesas recarregarEm={1} />)
    expect(await screen.findAllByTestId('fatura-item')).toHaveLength(1)
    rerender(<FaturasDespesas recarregarEm={2} />)
    expect(await screen.findByTestId('faturas-erro')).toHaveTextContent('última leitura')
    expect(screen.getAllByTestId('fatura-item')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(screen.queryByTestId('faturas-erro')).not.toBeInTheDocument())
    expect(screen.getAllByTestId('fatura-item')).toHaveLength(1)
  })

  it('primeira leitura que falha mostra erro com nova tentativa (nunca some em silêncio)', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { documentos: { listarOrganizados: vi.fn().mockRejectedValue(new Error('AUREON_LEITURA_INDISPONIVEL')) }, exclusaoDocumento: { listar: async () => [] } }
    render(<FaturasDespesas />)
    expect(await screen.findByTestId('faturas-erro')).toHaveTextContent('Não foi possível carregar as faturas importadas')
  })

  it('RevisarFatura: leitura que falha nunca diz "Esta fatura não tem compras"', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {
      movimentacoes: { listar: vi.fn().mockRejectedValue(new Error('AUREON_LEITURA_INDISPONIVEL')) },
      taxonomia: { listar: async () => [] }
    }
    render(<RevisarFatura documentoFisicoId={DOC} documentoRef="ref-1" nomeArquivo="fatura.pdf" onFechar={() => undefined} onAlterou={() => undefined} />)
    expect(await screen.findByTestId('revisar-fatura-erro')).toHaveTextContent('Não foi possível carregar as compras desta fatura')
    expect(screen.queryByTestId('revisar-fatura-vazio')).not.toBeInTheDocument()
  })
})
