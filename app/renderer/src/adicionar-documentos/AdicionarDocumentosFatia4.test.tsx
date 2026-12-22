// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdicionarDocumentos, MENSAGEM_CREDENCIAL_AUSENTE } from './AdicionarDocumentos'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import type { ProcessarArquivoResult } from '../../../application/ipc-contract'

function configurar(resultado: ProcessarArquivoResult) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    documentos: { processarArquivo: vi.fn().mockResolvedValue(resultado), listarOrganizados: vi.fn().mockResolvedValue([]) }
  }
}
async function enviar() {
  const arquivo = new File([new Uint8Array([1])], 'fatura.pdf', { type: 'application/pdf' })
  Object.defineProperty(arquivo, 'arrayBuffer', { value: async () => new Uint8Array([1]).buffer })
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [arquivo] } })
  await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Importação concluída'))
}

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste()
})

describe('AdicionarDocumentos', () => {
  it('documento protegido sem credencial oferece "Cadastrar senha em Configurações" (navegação existente)', async () => {
    configurar({ reconhecido: false, mensagem: MENSAGEM_CREDENCIAL_AUSENTE })
    const onNavigate = vi.fn()
    render(<AdicionarDocumentos onNavigate={onNavigate} />)
    await enviar()
    fireEvent.click(screen.getByTestId('documento-cadastrar-senha'))
    expect(onNavigate).toHaveBeenCalledWith('configuracoes')
  })

  it('outras falhas NÃO oferecem a ação de senha', async () => {
    configurar({ reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.' })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(screen.queryByTestId('documento-cadastrar-senha')).toBeNull()
  })

  it('multi-capacidade totalmente reapresentada: uma nota única, sem repetir a frase por capacidade', async () => {
    configurar({
      reconhecido: true,
      modelo: 'multi-capacidade',
      formato: 'Posição e receita BTG',
      capacidades: [
        { capacidade: 'posicao', sucesso: true, quantidadePreparada: 3, reaproveitado: true },
        { capacidade: 'receita', sucesso: true, quantidadePreparada: 2, reaproveitado: true }
      ]
    } as unknown as ProcessarArquivoResult)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(screen.getAllByText(/já faz parte da sua base/)).toHaveLength(1)
    expect(screen.getByTestId('capacidade-posicao-reaproveitado')).toHaveTextContent('já na base')
  })

  it('movimentos da conta corrente: texto claro, aponta para a revisão e nunca sugere lançamento, aporte, retirada ou total', async () => {
    configurar({
      reconhecido: true,
      modelo: 'multi-capacidade',
      formato: 'Posição e receita BTG',
      capacidades: [
        { capacidade: 'fluxos-conta', sucesso: true, quantidadePreparada: 54, reaproveitado: false },
        { capacidade: 'renda-recebida', sucesso: true, quantidadePreparada: 5, reaproveitado: false }
      ]
    } as unknown as ProcessarArquivoResult)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    const texto = screen.getByTestId('capacidade-fluxos-conta').textContent ?? ''
    expect(texto).toBe('Movimentos da conta corrente: 54 movimentos lidos e guardados. Só os PIX e transferências que os documentos não provam aparecem em Pendências para sua decisão. Nada foi lançado nem somado.')
    expect(texto).not.toMatch(/evidência|identificadas|aporte|retirada|total|rentabilidade/i)
  })

  it('movimentos da conta corrente: singular', async () => {
    configurar({
      reconhecido: true,
      modelo: 'multi-capacidade',
      formato: 'Posição e receita BTG',
      capacidades: [{ capacidade: 'fluxos-conta', sucesso: true, quantidadePreparada: 1, reaproveitado: false }]
    } as unknown as ProcessarArquivoResult)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(screen.getByTestId('capacidade-fluxos-conta')).toHaveTextContent('1 movimento lido e guardado')
  })

  it('seções na ordem estável: Adicionar → Resultado da importação atual', async () => {
    configurar({ reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'X', reaproveitado: false, movimentacoesPreparadas: 1, movimentacoesPromovidas: 1 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    const a = screen.getByTestId('docs-adicionar')
    const r = screen.getByTestId('docs-resultado')
    expect(a.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('o desfecho de cada arquivo sobrevive a sair da tela e voltar (inclusive rejeições, que não deixam rastro no banco)', async () => {
    configurar({ reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.' })
    const primeira = render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(screen.getByTestId('documento-estado')).toHaveTextContent('não é suportado')
    primeira.unmount() // navegar para outra tela desmonta a experiência
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    expect(screen.getByTestId('documento-item')).toHaveTextContent('fatura.pdf')
    expect(screen.getByTestId('documento-estado')).toHaveTextContent('não é suportado')
  })

  it('o lote em andamento continua e termina mesmo com a tela desmontada', async () => {
    let liberar!: (r: ProcessarArquivoResult) => void
    const processarArquivo = vi.fn().mockImplementation(() => new Promise<ProcessarArquivoResult>((resolve) => (liberar = resolve)))
    ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo, listarOrganizados: vi.fn().mockResolvedValue([]) } }
    const tela = render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    const arquivo = new File([new Uint8Array([1])], 'lote.pdf')
    Object.defineProperty(arquivo, 'arrayBuffer', { value: async () => new Uint8Array([1]).buffer })
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [arquivo] } })
    await waitFor(() => expect(processarArquivo).toHaveBeenCalledTimes(1))
    tela.unmount()
    liberar({ reconhecido: false, mensagem: 'Não foi possível acessar a credencial necessária para abrir este documento.' })
    await new Promise((r) => setTimeout(r, 20))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    expect(screen.getByTestId('documento-estado')).toHaveTextContent('credencial necessária')
    expect(screen.getByTestId('documento-cadastrar-senha')).toBeInTheDocument()
  })

  it('"Limpar resultados" descarta só o que já terminou', async () => {
    configurar({ reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.' })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    fireEvent.click(screen.getByTestId('limpar-resultados'))
    expect(screen.queryByTestId('documento-item')).toBeNull()
    expect(screen.queryByTestId('docs-resultado')).toBeNull()
  })
})

describe('AdicionarDocumentos — contagens coerentes', () => {
  it('receitas BTG: a contagem do cartão separa as com data de pagamento das a receber, sem data', async () => {
    configurar({
      reconhecido: true,
      modelo: 'multi-capacidade',
      formato: 'Posição e receita BTG',
      capacidades: [{ capacidade: 'receita', sucesso: true, quantidadePreparada: 23, reaproveitado: false, aReceberSemData: 1 }]
    } as unknown as ProcessarArquivoResult)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(screen.getByTestId('capacidade-receita')).toHaveTextContent('23 receitas identificadas (22 com data de pagamento; 1 a receber, sem data, fora dos totais)')
  })

  it('fatura Santander: créditos, encargos e tarifas aparecem quando existem (e só então)', async () => {
    configurar({
      reconhecido: true,
      modelo: 'fatura-santander',
      formato: 'Fatura Santander',
      reaproveitado: false,
      comprasPreparadas: 90,
      saquesPreparados: 0,
      pagamentosIdentificados: 1,
      creditosNaoClassificados: 2,
      encargosPreparados: 1,
      tarifasPreparadas: 0,
      parcelasIdentificadas: 55,
      internacionaisIdentificadas: 0,
      reconciliacao: 'exata',
      lancamentosRetidosPorDivergencia: 0,
      diferencaDespesasCentavos: 0
    } as unknown as ProcessarArquivoResult)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    const detalhe = screen.getByTestId('detalhe-fatura-santander')
    expect(detalhe).toHaveTextContent('Créditos e estornos: 2')
    expect(detalhe).toHaveTextContent('Encargos: 1')
    expect(detalhe).not.toHaveTextContent('Tarifas')
  })
})
