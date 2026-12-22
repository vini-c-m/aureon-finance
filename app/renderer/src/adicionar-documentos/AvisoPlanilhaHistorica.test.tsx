// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AdicionarDocumentos } from './AdicionarDocumentos'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import type { ProcessarArquivoResult } from '../../../application/ipc-contract'

/** Planilha histórica de referência recusada pelo backend: a tela só mostra a mensagem simples e o botão "Entendi" (que tira o item da lista). */
const RECUSADA: ProcessarArquivoResult = {
  reconhecido: false,
  mensagem: 'Esta planilha já foi utilizada para preparar o Aureon. As informações necessárias já fazem parte do aplicativo. Você não precisa importar este arquivo.',
  planilhaReferenciaHistorica: true
}

function enviar(nome: string) {
  const f = new File([new Uint8Array([1, 2, 3])], nome)
  Object.defineProperty(f, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer })
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [f] } })
}

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste()
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo: vi.fn().mockResolvedValue(RECUSADA), listarOrganizados: vi.fn().mockResolvedValue([]) } }
})

describe('aviso da planilha histórica', () => {
  it('mostra a mensagem simples (não a de erro genérico) e "Entendi" remove o item', async () => {
    render(<AdicionarDocumentos onNavigate={() => undefined} />)
    enviar('qualquer-nome.xlsx')
    const aviso = await screen.findByTestId('aviso-planilha-historica')
    expect(aviso).toHaveTextContent('Esta planilha já foi utilizada para preparar o Aureon.')
    expect(screen.getByTestId('aviso-planilha-historica-texto')).toHaveTextContent('As informações necessárias já fazem parte do aplicativo. Você não precisa importar este arquivo.')
    expect(screen.queryByTestId('documento-estado')).toBeNull() // sem o bloco de erro genérico
    await userEvent.click(screen.getByRole('button', { name: 'Entendi' }))
    await waitFor(() => expect(screen.queryByTestId('aviso-planilha-historica')).toBeNull())
    expect(screen.queryByTestId('documento-item')).toBeNull()
  })

  it('um erro comum continua mostrando a mensagem de erro, sem o aviso da planilha', async () => {
    ;(window as unknown as { aureon: { documentos: { processarArquivo: ReturnType<typeof vi.fn> } } }).aureon.documentos.processarArquivo.mockResolvedValue({ reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.' })
    render(<AdicionarDocumentos onNavigate={() => undefined} />)
    enviar('x.xlsx')
    await waitFor(() => expect(screen.getByTestId('documento-estado')).toHaveTextContent('não é suportado'))
    expect(screen.queryByTestId('aviso-planilha-historica')).toBeNull()
  })
})
