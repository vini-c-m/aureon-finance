// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdicionarDocumentos } from './AdicionarDocumentos'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import type { CompetenciaDeclaradaIpc, ProcessarArquivoResult } from '../../../application/ipc-contract'

/** A pergunta do mês só aparece ao fim do lote, porque o XP do mesmo lote pode identificar o mês. Dados sintéticos; backend simulado no limite do IPC. */
const ID = 'doc-ativos'
const ATIVOS: ProcessarArquivoResult = { reconhecido: true, modelo: 'multi-capacidade', formato: 'Carteira de ativos', capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: 4, reaproveitado: false }], documentoFisicoId: ID, precisaCompetenciaDeclarada: true }
const XP: ProcessarArquivoResult = { reconhecido: true, modelo: 'multi-capacidade', formato: 'Posição XP', capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: 1, reaproveitado: false }], documentoFisicoId: 'doc-xp' }
const pergunta = () => document.querySelector('[data-testid^="declarar-competencia-"]')

function preparar(mesesAoFinal: CompetenciaDeclaradaIpc[]) {
  let liberar: (r: ProcessarArquivoResult) => void = () => undefined
  const processarArquivo = vi.fn().mockResolvedValueOnce(ATIVOS).mockImplementationOnce(() => new Promise<ProcessarArquivoResult>((r) => { liberar = r }))
  let lista: CompetenciaDeclaradaIpc[] = []
  ;(window as unknown as { aureon: unknown }).aureon = {
    documentos: { processarArquivo, listarOrganizados: vi.fn(async () => []) },
    patrimonio: { competenciasDeclaradas: vi.fn(async () => lista), fontesParaTitularidade: vi.fn().mockResolvedValue([]) }
  }
  return { processarArquivo, concluir: (r: ProcessarArquivoResult) => { lista = mesesAoFinal; liberar(r) } }
}

function enviar(nomes: string[]) {
  const arquivos = nomes.map((nome) => {
    const f = new File([new Uint8Array([1])], nome)
    Object.defineProperty(f, 'arrayBuffer', { value: async () => new Uint8Array([1]).buffer })
    return f
  })
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: arquivos } })
}

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste()
  document.body.innerHTML = ''
})

describe('Pergunta do mês ao fim do lote', () => {
  it('não pergunta durante o lote e, se o XP identificou o mês, não pergunta nunca', async () => {
    const b = preparar([{ documentoFisicoId: ID, nomeArquivoOriginal: 'a.xls', periodo: { ano: 2026, mes: 2 }, versao: 1, origem: 'identificada-pelo-xp', historico: [] }])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    enviar(['a.xls', 'xp.xlsx'])
    await waitFor(() => expect(b.processarArquivo).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getAllByTestId('documento-item')[0]).toHaveTextContent('Documento organizado'))
    expect(pergunta()).toBeNull()
    b.concluir(XP)
    await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Importação concluída'))
    await waitFor(() => expect(screen.getByTestId('competencia-declarada-confirmacao')).toHaveTextContent('identificado pelo Aureon'))
    expect(pergunta()).toBeNull()
  })

  it('sem evidência no lote, pergunta ao terminar', async () => {
    const b = preparar([])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    enviar(['a.xls', 'outro.xlsx'])
    await waitFor(() => expect(b.processarArquivo).toHaveBeenCalledTimes(2))
    expect(pergunta()).toBeNull()
    b.concluir(XP)
    await waitFor(() => expect(pergunta()).not.toBeNull())
  })
})
