// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdicionarDocumentos, LIMITE_LISTA_COMPACTA } from './AdicionarDocumentos'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import type { ProcessarArquivoResult } from '../../../application/ipc-contract'

/**
 * Em lote grande, o que terminou sem nada a decidir vira uma linha (o cartão completo abre sob demanda); tudo que pede atenção mantém o cartão inteiro
 * lote pequeno não muda. A contagem de itens da lista é a mesma (um item por arquivo).
 */
const OK = (n: number) => ({ reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: `Extrato ficticio ${n}`, reaproveitado: false, movimentacoesPreparadas: 2, movimentacoesPromovidas: 2 }) as unknown as ProcessarArquivoResult
const JA_NA_BASE = { reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'Extrato ficticio', reaproveitado: true, movimentacoesPreparadas: 2 } as unknown as ProcessarArquivoResult
const RECUSADO = { reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.', motivoRecusa: 'nao_reconhecido' } as unknown as ProcessarArquivoResult

function configurar(resultados: ProcessarArquivoResult[]) {
  const processarArquivo = vi.fn()
  for (const r of resultados) processarArquivo.mockResolvedValueOnce(r)
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo, listarOrganizados: vi.fn().mockResolvedValue([]) } }
}
async function enviarVarios(n: number) {
  const arquivos = Array.from({ length: n }, (_, i) => {
    const f = new File([new Uint8Array([i + 1])], `arquivo-${i + 1}.xlsx`)
    Object.defineProperty(f, 'arrayBuffer', { value: async () => new Uint8Array([i + 1]).buffer })
    return f
  })
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: arquivos } })
  await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent(/Importação concluída/), { timeout: 8000 })
}

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste()
})

describe('lista de resultados em lote grande', () => {
  it('lote pequeno: todos os cartões completos, como sempre', async () => {
    configurar(Array.from({ length: 3 }, (_, i) => OK(i)))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarVarios(3)
    expect(screen.queryAllByTestId('documento-expandir')).toHaveLength(0)
    expect(screen.getAllByTestId('documento-item')).toHaveLength(3)
  })

  it('lote grande: o que terminou sem pendência vira linha; recusado fica com o cartão completo; "Ver detalhes" abre e "Recolher" fecha', async () => {
    const n = LIMITE_LISTA_COMPACTA + 3
    configurar([RECUSADO, ...Array.from({ length: n - 2 }, (_, i) => OK(i)), JA_NA_BASE])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarVarios(n)
    expect(screen.getAllByTestId('documento-item')).toHaveLength(n) // um item por arquivo, sempre
    expect(screen.getAllByTestId('documento-expandir')).toHaveLength(n - 1) // todos menos o recusado
    expect(screen.getByTestId('documento-motivo-recusa')).toBeInTheDocument() // a recusa mantém o cartão completo
    expect(screen.queryAllByTestId('documento-estado')[0]).toBeTruthy()
    const ultimo = screen.getAllByTestId('documento-item')[n - 1]!
    expect(ultimo).toHaveTextContent('já na base')
    fireEvent.click(screen.getAllByTestId('documento-expandir')[0]!)
    expect(screen.getByTestId('documento-recolher')).toBeInTheDocument()
    expect(screen.getAllByTestId('documento-expandir')).toHaveLength(n - 2)
    fireEvent.click(screen.getByTestId('documento-recolher'))
    expect(screen.getAllByTestId('documento-expandir')).toHaveLength(n - 1)
  })
})
