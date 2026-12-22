// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdicionarDocumentos } from './AdicionarDocumentos'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import type { ProcessarArquivoInput, ProcessarArquivoResult } from '../../../application/ipc-contract'

/**
 * ANTES do OCR: um PDF escaneado não é lido, a linha fica aguardando a decisão e os demais seguem. A decisão de exigir OCR é do backend; a tela só reage ao contrato.
 */
const EXIGE_OCR: ProcessarArquivoResult = { reconhecido: false, mensagem: 'Este PDF é uma imagem (escaneado).', exigeConfirmacaoOcr: { paginas: 6 } }
const OK = { reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'Extrato Santander', movimentacoesPreparadas: 1, reaproveitado: false } as ProcessarArquivoResult

function arquivo(nome: string) {
  const f = new File([new Uint8Array([1, 2, 3])], nome, { type: 'application/pdf' })
  Object.defineProperty(f, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer })
  return f
}
function enviar(...nomes: string[]) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: nomes.map(arquivo) } })
}
function configurar(responder: (input: ProcessarArquivoInput) => ProcessarArquivoResult) {
  const processarArquivo = vi.fn(async (input: ProcessarArquivoInput) => responder(input))
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo, listarOrganizados: vi.fn().mockResolvedValue([]) } }
  return processarArquivo
}

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste()
})

describe('aviso antes do OCR', () => {
  // A decisão passou para o aviso central (avisos/AvisoOcr.test.tsx); o cartão da linha é só estado, e a tela não oferece mais iniciar OCR.
  it('interrompe: a linha fica aguardando, em linguagem simples e sem botões; a chamada NÃO autoriza OCR', async () => {
    const processar = configurar(() => EXIGE_OCR)
    render(<AdicionarDocumentos onNavigate={() => undefined} />)
    enviar('Visa Azul.pdf')
    const aviso = await screen.findByTestId('aviso-ocr-antes')
    expect(aviso).toHaveTextContent('Este PDF é uma imagem (escaneado)')
    expect(screen.getByTestId('aviso-ocr-texto')).toHaveTextContent('versão digital original')
    expect(screen.getByTestId('aviso-ocr-garantia')).toHaveTextContent('Nada deste arquivo foi importado')
    expect(aviso.querySelectorAll('button')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /continuar mesmo assim/i })).toBeNull()
    expect(processar).toHaveBeenCalledTimes(1)
    expect(processar.mock.calls[0]![0].autorizarOcr).toBeUndefined()
    expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('1 documento aguarda sua decisão')
    expect(screen.queryByTestId('ocr-processando')).toBeNull() // nenhuma leitura iniciou
  })

  it('o aviso não trava a fila: um documento comum importado junto é processado normalmente enquanto o PDF escaneado espera', async () => {
    const processar = configurar((i) => (i.nomeArquivo.startsWith('Visa') && i.autorizarOcr !== true ? EXIGE_OCR : OK))
    render(<AdicionarDocumentos onNavigate={() => undefined} />)
    enviar('Visa Azul.pdf', 'extrato.pdf')
    await screen.findByTestId('aviso-ocr-antes')
    await waitFor(() => expect(processar).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getAllByTestId('documento-item')).toHaveLength(2))
    expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('aguarda sua decisão')
    expect(processar.mock.calls.every((c) => c[0].autorizarOcr === undefined)).toBe(true)
  })
})
