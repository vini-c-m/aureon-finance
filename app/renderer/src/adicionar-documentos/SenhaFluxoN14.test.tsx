// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AdicionarDocumentos, MENSAGEM_CREDENCIAL_AUSENTE } from './AdicionarDocumentos'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import { avisarCredenciaisMudaram } from './credenciais-estado'
import type { ProcessarArquivoResult, ProtecaoDocumentoIpc, SlotCredencialDocumento } from '../../../application/ipc-contract'

/** Os quatro defeitos relatados — instruções contraditórias, menção a senha inexistente, cards que não atualizam e Cancelar sem volta. */
const recusa = (protecao: ProtecaoDocumentoIpc, mensagem = MENSAGEM_CREDENCIAL_AUSENTE) => ({ reconhecido: false, mensagem, motivoRecusa: 'senha', protecao }) as unknown as ProcessarArquivoResult
const C6: ProtecaoDocumentoIpc = { slots: ['c6Extrato', 'c6Fatura'], guardada: 'nenhuma', digitada: false }
const ITAU: ProtecaoDocumentoIpc = { slots: ['itauFatura'], guardada: 'nenhuma', digitada: false }
const OK = { reconhecido: true, modelo: 'capacidade-unica', origem: 'cartao', formato: 'Fatura de cartão C6', reaproveitado: false, movimentacoesPreparadas: 1, movimentacoesPromovidas: 1 } as unknown as ProcessarArquivoResult

let cadastradas = new Set<SlotCredencialDocumento>()
function configurar(...resultados: ProcessarArquivoResult[]) {
  const processarArquivo = vi.fn()
  for (const r of resultados) processarArquivo.mockResolvedValueOnce(r)
  const listar = vi.fn(async () => ({ estado: 'ok' as const, credenciais: (['c6Extrato', 'c6Fatura', 'itauFatura'] as const).map((slot) => ({ slot, rotulo: slot, estado: cadastradas.has(slot) ? ('cadastrada' as const) : ('ausente' as const) })) }))
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo, listarOrganizados: vi.fn().mockResolvedValue([]) }, credenciaisDocumento: { listar } }
  return processarArquivo
}
async function enviar(...nomes: string[]) {
  const arquivos = (nomes.length ? nomes : ['protegido.xlsx']).map((nome, i) => {
    const a = new File([new Uint8Array([i + 1, 2])], nome)
    Object.defineProperty(a, 'arrayBuffer', { value: async () => new Uint8Array([i + 1, 2]).buffer })
    return a
  })
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: arquivos } })
  await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent(/Importação concluída/))
}
const cartao = (i = 0) => within(screen.getAllByTestId('documento-item')[i]!)

beforeEach(() => { vi.clearAllMocks(); cadastradas = new Set(); reiniciarImportacaoParaTeste() })
afterEach(() => cleanup())

describe('1 e 2 — uma só orientação, sem falar em senha que não existe', () => {
  it('sem senha cadastrada: uma orientação, um único atalho para Configurações e nada sobre senha cadastrada ou "já guardada"', async () => {
    configurar(recusa(C6))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(cartao().queryByTestId('documento-orientacao')).toBeNull()
    expect(cartao().getAllByTestId('documento-cadastrar-senha')).toHaveLength(1)
    const texto = screen.getByTestId('documento-pedir-senha').textContent ?? ''
    expect(texto).toContain('protegido por senha')
    expect(texto).not.toMatch(/senha cadastrada|já guardada|envie o arquivo de novo/i)
  })
  it('digitada errada sem nenhuma cadastrada: não manda conferir senha cadastrada', async () => {
    configurar(recusa(C6), recusa({ ...C6, digitada: true }, 'Não foi possível abrir este documento protegido.'))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    fireEvent.change(screen.getByTestId('documento-senha-campo'), { target: { value: 'errada' } })
    fireEvent.click(screen.getByTestId('documento-senha-enviar'))
    await waitFor(() => expect(screen.getByTestId('documento-pedir-senha-texto')).toHaveTextContent('não abriu este arquivo'))
    expect(screen.getByTestId('documento-pedir-senha').textContent).not.toMatch(/senha cadastrada|já guardada/i)
  })
  it('guardada que não abriu: diz isso, no escopo do tipo do documento, e sem oferecer tentá-la de novo', async () => {
    cadastradas = new Set(['itauFatura'])
    configurar(recusa({ ...ITAU, guardada: 'nao-abriu' }, 'Não foi possível abrir este documento protegido.'))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar('fatura.pdf')
    expect(screen.getByTestId('documento-pedir-senha-texto')).toHaveTextContent('a senha cadastrada para a fatura Itaú não o abriu')
    expect(screen.getByTestId('documento-pedir-senha')).toHaveTextContent('já guardada não é substituída')
    expect(screen.queryByTestId('documento-tentar-cadastrada')).toBeNull()
    expect(screen.queryByTestId('documento-cadastrar-senha')).toBeNull()
  })
})

describe('3 — o card atualiza quando a senha passa a existir, no escopo certo', () => {
  it('cadastrada depois: aparece "Tentar com a senha cadastrada"; nada é importado sem clique; o clique envia só este arquivo, sem senha', async () => {
    const processar = configurar(recusa(C6), OK)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(screen.queryByTestId('documento-tentar-cadastrada')).toBeNull()
    cadastradas = new Set(['c6Fatura'])
    act(() => avisarCredenciaisMudaram())
    await waitFor(() => expect(screen.getByTestId('documento-tentar-cadastrada')).toBeInTheDocument())
    expect(screen.getByTestId('documento-pedir-senha-texto')).toHaveTextContent('Há uma senha cadastrada para documentos C6')
    expect(processar).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('documento-tentar-cadastrada'))
    await waitFor(() => expect(processar).toHaveBeenCalledTimes(2))
    expect(processar.mock.calls[1]![0]).not.toHaveProperty('senha')
    expect(processar.mock.calls[1]![0]).not.toHaveProperty('lembrarSenha')
    await waitFor(() => expect(screen.queryByTestId('documento-pedir-senha')).toBeNull())
    expect(screen.getAllByTestId('documento-item')).toHaveLength(1)
  })
  it('senha do Itaú cadastrada não aparece num card C6; a do C6 não aparece num card Itaú', async () => {
    configurar(recusa(C6), recusa(ITAU))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar('c6.xlsx', 'itau.pdf')
    cadastradas = new Set(['itauFatura'])
    act(() => avisarCredenciaisMudaram())
    await waitFor(() => expect(cartao(1).getByTestId('documento-tentar-cadastrada')).toBeInTheDocument())
    expect(cartao(0).queryByTestId('documento-tentar-cadastrada')).toBeNull()
  })
  it('"Lembrar" bem-sucedido num card atualiza os outros do mesmo tipo', async () => {
    configurar(recusa(C6), recusa(C6), { ...OK, senhaLembrada: true } as unknown as ProcessarArquivoResult)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar('a.xlsx', 'b.xlsx')
    cadastradas = new Set(['c6Fatura'])
    fireEvent.change(cartao(0).getByTestId('documento-senha-campo'), { target: { value: 'segredo' } })
    fireEvent.click(cartao(0).getByTestId('documento-senha-lembrar'))
    fireEvent.click(cartao(0).getByTestId('documento-senha-enviar'))
    await waitFor(() => expect(cartao(1).getByTestId('documento-tentar-cadastrada')).toBeInTheDocument())
  })
})

describe('4 — Cancelar permite nova tentativa; as referências temporárias são soltas', () => {
  it('cancelar fecha o campo sem importar; "Informar a senha" reabre e o envio funciona', async () => {
    const processar = configurar(recusa(C6), OK)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    fireEvent.change(screen.getByTestId('documento-senha-campo'), { target: { value: 'digitada-e-descartada' } })
    fireEvent.click(screen.getByTestId('documento-senha-cancelar'))
    expect(screen.queryByTestId('documento-pedir-senha')).toBeNull()
    expect(screen.getByTestId('documento-senha-cancelada')).toHaveTextContent('Nada deste arquivo foi importado')
    expect(processar).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('documento-senha-informar'))
    expect((screen.getByTestId('documento-senha-campo') as HTMLInputElement).value).toBe('') // a digitada antes não sobrevive
    fireEvent.change(screen.getByTestId('documento-senha-campo'), { target: { value: 'certa' } })
    fireEvent.click(screen.getByTestId('documento-senha-enviar'))
    await waitFor(() => expect(processar).toHaveBeenCalledTimes(2))
    expect(processar.mock.calls[1]![0]).toMatchObject({ nomeArquivo: 'protegido.xlsx', senha: 'certa' })
  })
  it('sessão encerrando (pagehide): a referência ao arquivo é solta e o card pede o reenvio', async () => {
    const processar = configurar(recusa(C6))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(screen.queryByTestId('documento-pedir-senha')).toBeNull()
    expect(screen.getByTestId('documento-senha-sem-arquivo')).toHaveTextContent('envie o arquivo de novo')
    expect(processar).toHaveBeenCalledTimes(1)
  })
  it('aplicativo bloqueado: uma chamada recusada por bloqueio solta todas as referências', async () => {
    const processar = configurar(recusa(C6))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar('a.xlsx')
    processar.mockRejectedValueOnce(new Error("Error invoking remote method 'x': Error: app-bloqueado"))
    await enviar('b.xlsx')
    expect(cartao(0).getByTestId('documento-senha-sem-arquivo')).toBeInTheDocument()
  })
})
