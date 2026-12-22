// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdicionarDocumentos, MENSAGEM_CREDENCIAL_AUSENTE } from './AdicionarDocumentos'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import type { ProcessarArquivoResult } from '../../../application/ipc-contract'

/**
 * A senha é pedida no card, a nova tentativa envia só ESTE arquivo, senha incorreta é tratada, cancelar fecha o campo, "lembrar" só vai com consentimento
 * e a senha nunca fica no estado da tela depois do envio.
 */
const RECUSA_SENHA = { reconhecido: false, mensagem: MENSAGEM_CREDENCIAL_AUSENTE, motivoRecusa: 'senha' } as unknown as ProcessarArquivoResult
const INCORRETA = { reconhecido: false, mensagem: 'A senha informada não abriu este documento.', motivoRecusa: 'senha' } as unknown as ProcessarArquivoResult
const OK = { reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'Extrato C6', reaproveitado: false, movimentacoesPreparadas: 3, movimentacoesPromovidas: 3, senhaLembrada: true } as unknown as ProcessarArquivoResult

function configurar(...resultados: ProcessarArquivoResult[]) {
  const processarArquivo = vi.fn()
  for (const r of resultados) processarArquivo.mockResolvedValueOnce(r)
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo, listarOrganizados: vi.fn().mockResolvedValue([]) } }
  return processarArquivo
}
async function enviar(nome = 'extrato.xlsx') {
  const arquivo = new File([new Uint8Array([1, 2])], nome)
  Object.defineProperty(arquivo, 'arrayBuffer', { value: async () => new Uint8Array([1, 2]).buffer })
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [arquivo] } })
  await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent(/Importação concluída/))
}

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste()
})

describe('AdicionarDocumentos — senha pedida no card', () => {
  it('recusa por senha mostra o campo; tentar de novo envia só este arquivo com a senha, limpa o campo e importa', async () => {
    const processar = configurar(RECUSA_SENHA, OK)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(screen.getByTestId('documento-pedir-senha-texto')).toHaveTextContent('protegido por senha')
    const campo = screen.getByTestId('documento-senha-campo') as HTMLInputElement
    expect(campo.type).toBe('password')
    expect(screen.getByTestId('documento-senha-enviar')).toBeDisabled()
    fireEvent.change(campo, { target: { value: 'segredo-de-teste' } })
    expect(campo.value).toBe('segredo-de-teste')
    fireEvent.click(screen.getByTestId('documento-senha-enviar'))
    expect(campo.value).toBe('segredo-de-teste') // ainda é o nó antigo; o formulário inteiro (e o estado da senha) é desmontado no envio
    await waitFor(() => expect(processar).toHaveBeenCalledTimes(2))
    expect(processar.mock.calls[1]![0]).toMatchObject({ nomeArquivo: 'extrato.xlsx', senha: 'segredo-de-teste' })
    expect(processar.mock.calls[1]![0]).not.toHaveProperty('lembrarSenha') // sem consentimento, nada de guardar
    await waitFor(() => expect(screen.queryByTestId('documento-pedir-senha')).toBeNull())
    expect(screen.queryByTestId('documento-senha-lembrada')).not.toBeNull() // o backend confirmou que guardou (OK traz senhaLembrada)
  })

  it('"Lembrar neste computador" só vai ao backend quando marcado', async () => {
    const processar = configurar(RECUSA_SENHA, OK)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    fireEvent.change(screen.getByTestId('documento-senha-campo'), { target: { value: 'x1' } })
    fireEvent.click(screen.getByTestId('documento-senha-lembrar'))
    fireEvent.click(screen.getByTestId('documento-senha-enviar'))
    await waitFor(() => expect(processar).toHaveBeenCalledTimes(2))
    expect(processar.mock.calls[1]![0]).toMatchObject({ senha: 'x1', lembrarSenha: true })
  })

  it('senha incorreta: avisa, mantém o campo para outra tentativa e não conta como importado', async () => {
    const processar = configurar(RECUSA_SENHA, INCORRETA)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    fireEvent.change(screen.getByTestId('documento-senha-campo'), { target: { value: 'errada' } })
    fireEvent.click(screen.getByTestId('documento-senha-enviar'))
    await waitFor(() => expect(processar).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId('documento-pedir-senha-texto')).toHaveTextContent('não abriu este arquivo'))
    expect((screen.getByTestId('documento-senha-campo') as HTMLInputElement).value).toBe('') // formulário novo: a senha anterior não sobrevive
    expect(screen.getByTestId('lote-ressalvas')).toHaveTextContent('1 arquivo não foi importado')
  })

  // Descartar o arquivo ao cancelar era o próprio defeito relatado (impedia nova tentativa). Agora só o campo fecha; ver SenhaFluxoN14.test.
  it('cancelar fecha o campo sem importar; o card permite informar de novo e o atalho de Configurações continua', async () => {
    const processar = configurar(RECUSA_SENHA)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    fireEvent.click(screen.getByTestId('documento-senha-cancelar'))
    expect(screen.queryByTestId('documento-pedir-senha')).toBeNull()
    expect(screen.getByTestId('documento-senha-informar')).toBeTruthy()
    expect(screen.getByTestId('documento-cadastrar-senha')).toBeTruthy()
    expect(processar).toHaveBeenCalledTimes(1)
  })

  for (const [motivo, trecho] of [['outra-ja-guardada', 'Ela foi mantida'], ['nao-abre', 'Nada foi alterado'], ['nao-aplicavel', 'não guarda senha'], ['falhou', 'Não foi possível guardar']] as const) {
    it(`pedido de lembrar não atendido ("${motivo}") é informado, nunca silenciado`, async () => {
      configurar(RECUSA_SENHA, { ...OK, senhaLembrada: undefined, senhaNaoGuardada: motivo } as unknown as ProcessarArquivoResult)
      render(<AdicionarDocumentos onNavigate={vi.fn()} />)
      await enviar()
      fireEvent.change(screen.getByTestId('documento-senha-campo'), { target: { value: 'qualquer' } })
      fireEvent.click(screen.getByTestId('documento-senha-lembrar'))
      fireEvent.click(screen.getByTestId('documento-senha-enviar'))
      await waitFor(() => expect(screen.getByTestId('documento-senha-nao-guardada')).toHaveTextContent(trecho))
      expect(screen.queryByTestId('documento-senha-lembrada')).toBeNull()
    })
  }

  it('outras recusas (formato não reconhecido) não pedem senha', async () => {
    configurar({ reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.', motivoRecusa: 'nao_reconhecido' } as unknown as ProcessarArquivoResult)
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar()
    expect(screen.queryByTestId('documento-pedir-senha')).toBeNull()
  })
})
