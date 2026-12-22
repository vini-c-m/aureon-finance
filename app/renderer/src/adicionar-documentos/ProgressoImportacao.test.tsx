// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { ProcessarArquivoResult, ProgressoDocumentoIpc } from '../../../application/ipc-contract'
import { enfileirarArquivos, reiniciarImportacaoParaTeste, useImportacaoDaSessao, type DocumentoEmFila } from './importacao-store'
import { IntegridadeDocumento, ProgressoDocumento, ProgressoLote } from './ProgressoImportacao'

const doc = (over: Partial<DocumentoEmFila>): DocumentoEmFila => ({ chave: 'a', nomeArquivo: 'a.pdf', estado: 'identificando', ...over })

afterEach(() => cleanup())

describe('ProgressoDocumento', () => {
  it('aguardando: diz por que espera e quantos arquivos estão à frente', () => {
    const lista = [doc({ chave: 'a', estado: 'identificando' }), doc({ chave: 'b', estado: 'aguardando' }), doc({ chave: 'c', estado: 'aguardando' })]
    render(<ProgressoDocumento doc={lista[2]!} lista={lista} />)
    expect(screen.getByTestId('documento-estado')).toHaveTextContent('Aguardando na fila')
    expect(screen.getByTestId('documento-aguardando-motivo')).toHaveTextContent('um arquivo por vez')
    expect(screen.getByTestId('documento-aguardando-motivo')).toHaveTextContent('2 arquivos na sua frente')
  })

  it('etapa sem total: barra indeterminada, sem porcentagem', () => {
    render(<ProgressoDocumento doc={doc({ progresso: { etapa: 'extracao' } })} lista={[]} />)
    expect(screen.getByTestId('documento-estado')).toHaveTextContent('Organizando este documento')
    expect(screen.getByTestId('documento-etapa')).toHaveTextContent('Extraindo os lançamentos')
    const barra = screen.getByTestId('documento-progresso')
    expect(barra).toHaveAttribute('data-percentual', 'indeterminado')
    expect(barra).not.toHaveAttribute('aria-valuenow')
  })

  it('etapa com total conhecido (OCR): barra determinada com a contagem real', () => {
    render(<ProgressoDocumento doc={doc({ progresso: { etapa: 'ocr', atual: 3, total: 8 } })} lista={[]} />)
    expect(screen.getByTestId('documento-etapa')).toHaveTextContent('(OCR) — 3 de 8')
    const barra = screen.getByTestId('documento-progresso')
    expect(barra).toHaveAttribute('aria-valuenow', '38')
    expect(barra).toHaveAttribute('data-percentual', '38')
  })

  it('antes de qualquer evento mostra "Preparando", indeterminado — nunca 0% nem 100% inventados', () => {
    render(<ProgressoDocumento doc={doc({})} lista={[]} />)
    expect(screen.getByTestId('documento-etapa')).toHaveTextContent('Preparando')
    expect(screen.getByTestId('documento-progresso')).toHaveAttribute('data-percentual', 'indeterminado')
  })
})

describe('ProgressoLote', () => {
  it('barra do lote = arquivos efetivamente finalizados; ressalvas só ao terminar', () => {
    const integral: ProcessarArquivoResult = { reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'F', movimentacoesPreparadas: 1, reaproveitado: false, integridade: { nivel: 'integral', mensagem: 'ok' } }
    const parcial: ProcessarArquivoResult = { ...integral, integridade: { nivel: 'parcial', mensagem: 'm' } }
    const andamento = [doc({ chave: '1', estado: 'concluido', resultado: integral }), doc({ chave: '2', estado: 'identificando' }), doc({ chave: '3', estado: 'aguardando' })]
    const { rerender } = render(<ProgressoLote documentos={andamento} />)
    expect(screen.getByTestId('progresso-lote')).toHaveAttribute('data-percentual', '33')
    expect(screen.queryByTestId('lote-ressalvas')).toBeNull()
    rerender(<ProgressoLote documentos={[doc({ chave: '1', estado: 'concluido', resultado: parcial }), doc({ chave: '2', estado: 'nao_processado', resultado: { reconhecido: false, mensagem: 'x' } })]} />)
    expect(screen.getByTestId('progresso-lote')).toHaveAttribute('data-percentual', '100')
    expect(screen.getByTestId('lote-ressalvas')).toHaveTextContent('1 arquivo precisa de conferência')
    expect(screen.getByTestId('lote-ressalvas')).toHaveTextContent('1 arquivo não foi importado')
  })
})

describe('IntegridadeDocumento', () => {
  it('parcial e conferência são avisos explícitos; integral é discreto; linhas só quando medidas', () => {
    const { rerender } = render(<IntegridadeDocumento integridade={{ nivel: 'parcial', mensagem: 'Faltou incluir.' }} />)
    expect(screen.getByTestId('documento-integridade')).toHaveAttribute('data-nivel', 'parcial')
    expect(screen.getByTestId('documento-integridade')).toHaveAttribute('role', 'status')
    expect(screen.getByTestId('documento-integridade')).toHaveTextContent('Importado parcialmente')
    expect(screen.queryByTestId('documento-integridade-linhas')).toBeNull()
    rerender(<IntegridadeDocumento integridade={{ nivel: 'integral', mensagem: 'ok', linhas: { lidas: 12, aproveitadas: 10, ignoradas: 2, rejeitadas: 0 } }} />)
    expect(screen.getByTestId('documento-integridade')).not.toHaveAttribute('role')
    expect(screen.getByTestId('documento-integridade-linhas')).toHaveTextContent('12 linhas lidas · 10 aproveitadas · 2 ignoradas')
    rerender(<IntegridadeDocumento integridade={{ nivel: 'integral', mensagem: 'ok', linhas: { lidas: 1, aproveitadas: 1, ignoradas: 1, rejeitadas: 1 } }} />)
    expect(screen.getByTestId('documento-integridade-linhas')).toHaveTextContent('1 linha lida · 1 aproveitada · 1 ignorada de propósito (marcadores de saldo) · 1 rejeitada')
  })
})

describe('store: progresso vindo do backend', () => {
  let emitir: (e: ProgressoDocumentoIpc) => void
  let resolver: (r: ProcessarArquivoResult) => void
  let requisicao: string | undefined
  function Lista() {
    const docs = useImportacaoDaSessao()
    return <ul>{docs.map((d) => <li key={d.chave} data-testid="i">{`${d.estado}|${d.progresso?.etapa ?? '-'}|${d.progresso?.atual ?? '-'}`}</li>)}</ul>
  }
  beforeEach(() => {
    reiniciarImportacaoParaTeste()
    ;(window as unknown as { aureon: unknown }).aureon = {
      documentos: {
        onProgresso: (cb: (e: ProgressoDocumentoIpc) => void) => { emitir = cb; return () => undefined },
        processarArquivo: vi.fn(async (input: { requisicaoId?: string }) => { requisicao = input.requisicaoId; return new Promise<ProcessarArquivoResult>((r) => { resolver = r }) })
      }
    }
  })

  it('o evento do arquivo em processamento atualiza a etapa; ao concluir o progresso é limpo e eventos atrasados são ignorados', async () => {
    render(<Lista />)
    const arquivo = new File([new Uint8Array([1, 2, 3])], 'a.pdf')
    await act(async () => { enfileirarArquivos([arquivo]); await new Promise((r) => setTimeout(r, 20)) })
    expect(requisicao).toBeTruthy()
    expect(screen.getByTestId('i')).toHaveTextContent('identificando|-|-')
    act(() => emitir({ requisicaoId: requisicao!, etapa: 'ocr', atual: 2, total: 6 }))
    expect(screen.getByTestId('i')).toHaveTextContent('identificando|ocr|2')
    act(() => emitir({ requisicaoId: 'outro-arquivo', etapa: 'gravacao' })) // de outro arquivo: ignorado
    expect(screen.getByTestId('i')).toHaveTextContent('identificando|ocr|2')
    await act(async () => { resolver({ reconhecido: false, mensagem: 'x' }); await new Promise((r) => setTimeout(r, 5)) })
    expect(screen.getByTestId('i')).toHaveTextContent('nao_processado|-|-')
    act(() => emitir({ requisicaoId: requisicao!, etapa: 'gravacao' })) // atrasado: não reabre
    expect(screen.getByTestId('i')).toHaveTextContent('nao_processado|-|-')
  })
})
