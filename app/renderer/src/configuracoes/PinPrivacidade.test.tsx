// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PinPrivacidade } from './PinPrivacidade'

/** Configurações — PIN: criar, alterar e desativar (alterar/desativar exigem o PIN atual); campos write-only; nenhum PIN aparece na tela. */
type Estado = { pinAtivo: boolean; bloqueado: boolean; esperaMs: number; indisponivel: boolean }
const estadoSem: Estado = { pinAtivo: false, bloqueado: false, esperaMs: 0, indisponivel: false }
const estadoCom: Estado = { pinAtivo: true, bloqueado: false, esperaMs: 0, indisponivel: false }
const CODIGO = 'ABCDE-FGHJK-LMNPQ-RSTUV'
const CODIGO2 = 'XYZ23-45678-ABCDE-FGHJK'

function mockar(estados: Estado[], extra: Record<string, unknown> = {}) {
  const fila = [...estados]
  const priv = {
    estado: vi.fn(async () => (fila.length > 1 ? fila.shift()! : fila[0]!)),
    criarPin: vi.fn(async () => ({ ok: true, codigoRecuperacao: CODIGO })),
    alterarPin: vi.fn(async () => ({ ok: true })),
    desativarPin: vi.fn(async () => ({ ok: true })),
    novoCodigoRecuperacao: vi.fn(async () => ({ ok: true, codigoRecuperacao: CODIGO2 })),
    desbloquear: vi.fn(),
    ...extra
  }
  ;(window as unknown as { aureon: unknown }).aureon = { privacidade: priv }
  return priv
}
const digitar = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } })
const enviar = () => act(async () => { fireEvent.submit(screen.getByTestId('pin-form')) })

beforeEach(() => { vi.restoreAllMocks() })

describe('PinPrivacidade — sem PIN', () => {
  it('mostra "PIN desativado" e a opção "Ativar PIN de acesso"; não exige configuração', async () => {
    mockar([estadoSem])
    render(<PinPrivacidade />)
    expect(await screen.findByTestId('pin-estado')).toHaveTextContent('PIN desativado')
    expect(screen.getByTestId('pin-ativar')).toHaveTextContent('Ativar PIN de acesso')
    expect(screen.queryByTestId('pin-alterar')).toBeNull()
  })

  it('ativar: valida 6–8 dígitos e a confirmação ANTES de chamar o processo principal; campos só aceitam números e mascaram', async () => {
    const priv = mockar([estadoSem, estadoCom])
    render(<PinPrivacidade />)
    fireEvent.click(await screen.findByTestId('pin-ativar'))
    expect(screen.getByTestId('pin-novo')).toHaveAttribute('type', 'password')
    expect(screen.getByTestId('pin-novo')).toHaveAttribute('inputmode', 'numeric')
    expect(screen.getByTestId('pin-novo')).toHaveFocus()
    digitar('pin-novo', '12a34')
    expect((screen.getByTestId('pin-novo') as HTMLInputElement).value).toBe('1234')
    await enviar()
    expect(screen.getByTestId('pin-erro')).toHaveTextContent('6 a 8 dígitos')
    digitar('pin-novo', '482915'); digitar('pin-confirmar', '482916')
    await enviar()
    expect(screen.getByTestId('pin-erro')).toHaveTextContent('confirmação não confere')
    expect(priv.criarPin).not.toHaveBeenCalled()
    digitar('pin-confirmar', '482915')
    await enviar()
    expect(priv.criarPin).toHaveBeenCalledWith('482915')
    expect(document.body.textContent).not.toContain('482915') // nenhum PIN aparece depois
    // o código de recuperação aparece UMA vez e só sai depois da confirmação de que foi guardado
    expect(await screen.findByTestId('pin-codigo')).toHaveTextContent(CODIGO)
    expect(screen.getByTestId('pin-codigo-painel')).toHaveTextContent('só esta vez')
    expect(screen.queryByTestId('pin-form')).toBeNull()
    expect(screen.getByTestId('pin-codigo-concluir')).toBeDisabled()
    fireEvent.click(screen.getByTestId('pin-codigo-concluir'))
    expect(screen.getByTestId('pin-codigo')).toBeInTheDocument() // sem confirmar, não sai
    fireEvent.click(screen.getByTestId('pin-codigo-guardei'))
    expect(screen.getByTestId('pin-codigo-concluir')).toBeEnabled()
    fireEvent.click(screen.getByTestId('pin-codigo-concluir'))
    expect(screen.queryByTestId('pin-codigo')).toBeNull()
    expect(document.body.textContent).not.toContain(CODIGO) // some da tela: não existe mais em claro
    expect(screen.getByTestId('pin-sucesso')).toHaveTextContent('PIN ativado')
    expect(await screen.findByTestId('pin-estado')).toHaveTextContent('PIN ativo')
  })
})

describe('PinPrivacidade — com PIN', () => {
  it('mostra "PIN ativo" com Alterar, Gerar novo código e Desativar (sem "Ativar")', async () => {
    mockar([estadoCom])
    render(<PinPrivacidade />)
    expect(await screen.findByTestId('pin-estado')).toHaveTextContent('PIN ativo')
    expect(screen.getByTestId('pin-alterar')).toBeInTheDocument()
    expect(screen.getByTestId('pin-desativar')).toBeInTheDocument()
    expect(screen.getByTestId('pin-novo-codigo')).toHaveTextContent('Gerar novo código de recuperação')
    expect(screen.queryByTestId('pin-ativar')).toBeNull()
  })

  it('gerar novo código exige o PIN atual: sem PIN nem chega ao processo principal; PIN errado mostra o erro e NÃO mostra código', async () => {
    const priv = mockar([estadoCom], { novoCodigoRecuperacao: vi.fn(async () => ({ ok: false, motivo: 'incorreto', esperaMs: 5000 })) })
    render(<PinPrivacidade />)
    fireEvent.click(await screen.findByTestId('pin-novo-codigo'))
    expect(screen.getByTestId('pin-atual')).toHaveFocus()
    expect(screen.getByTestId('pin-atual')).toHaveAttribute('type', 'password')
    await enviar()
    expect(screen.getByTestId('pin-erro')).toHaveTextContent('PIN atual')
    expect(priv.novoCodigoRecuperacao).not.toHaveBeenCalled()
    digitar('pin-atual', '111111')
    await enviar()
    await waitFor(() => expect(screen.getByTestId('pin-erro')).toHaveTextContent('incorreto. Aguarde 5 s'))
    expect(priv.novoCodigoRecuperacao).toHaveBeenCalledWith('111111')
    expect(screen.queryByTestId('pin-codigo')).toBeNull()
    expect((screen.getByTestId('pin-atual') as HTMLInputElement).value).toBe('')
    expect(document.body.textContent).not.toContain('111111')
  })

  it('gerar novo código com o PIN certo: mostra o código UMA vez, só sai depois de "Guardei", e some da tela', async () => {
    const priv = mockar([estadoCom])
    render(<PinPrivacidade />)
    fireEvent.click(await screen.findByTestId('pin-novo-codigo'))
    digitar('pin-atual', '482915')
    await enviar()
    expect(priv.novoCodigoRecuperacao).toHaveBeenCalledWith('482915')
    expect(await screen.findByTestId('pin-codigo')).toHaveTextContent(CODIGO2)
    expect(screen.getByTestId('pin-codigo-painel')).toHaveTextContent('só esta vez')
    expect(screen.getByTestId('pin-codigo-painel')).toHaveTextContent('anterior já não vale')
    expect(document.body.textContent).not.toContain('482915')
    expect(screen.getByTestId('pin-codigo-concluir')).toBeDisabled()
    fireEvent.click(screen.getByTestId('pin-codigo-guardei'))
    fireEvent.click(screen.getByTestId('pin-codigo-concluir'))
    expect(screen.queryByTestId('pin-codigo')).toBeNull()
    expect(document.body.textContent).not.toContain(CODIGO2)
    expect(screen.getByTestId('pin-sucesso')).toHaveTextContent('Novo código de recuperação gerado')
    expect(screen.getByTestId('pin-estado')).toHaveTextContent('PIN ativo')
  })

  it('alterar exige o PIN atual; PIN atual errado mostra o erro (com espera) e NÃO troca; os campos são limpos', async () => {
    const priv = mockar([estadoCom], { alterarPin: vi.fn(async () => ({ ok: false, motivo: 'incorreto', esperaMs: 5000 })) })
    render(<PinPrivacidade />)
    fireEvent.click(await screen.findByTestId('pin-alterar'))
    expect(screen.getByTestId('pin-atual')).toHaveFocus()
    digitar('pin-novo', '73019284'); digitar('pin-confirmar', '73019284')
    await enviar()
    expect(screen.getByTestId('pin-erro')).toHaveTextContent('PIN atual')
    expect(priv.alterarPin).not.toHaveBeenCalled() // sem PIN atual nem chega ao processo principal
    digitar('pin-atual', '111111'); digitar('pin-novo', '73019284'); digitar('pin-confirmar', '73019284')
    await enviar()
    await waitFor(() => expect(screen.getByTestId('pin-erro')).toHaveTextContent('incorreto. Aguarde 5 s'))
    expect(priv.alterarPin).toHaveBeenCalledWith('111111', '73019284')
    expect((screen.getByTestId('pin-atual') as HTMLInputElement).value).toBe('')
    expect((screen.getByTestId('pin-novo') as HTMLInputElement).value).toBe('')
    expect(document.body.textContent).not.toMatch(/111111|73019284/)
  })

  it('alterar com o PIN atual certo conclui e informa', async () => {
    const priv = mockar([estadoCom])
    render(<PinPrivacidade />)
    fireEvent.click(await screen.findByTestId('pin-alterar'))
    digitar('pin-atual', '482915'); digitar('pin-novo', '73019284'); digitar('pin-confirmar', '73019284')
    await enviar()
    await waitFor(() => expect(screen.getByTestId('pin-sucesso')).toHaveTextContent('PIN alterado'))
    expect(screen.queryByTestId('pin-codigo')).toBeNull() // alterar não gera código novo
    expect(priv.alterarPin).toHaveBeenCalledWith('482915', '73019284')
  })

  it('desativar exige o PIN atual e, ao concluir, volta a "PIN desativado"', async () => {
    const priv = mockar([estadoCom, estadoSem])
    render(<PinPrivacidade />)
    fireEvent.click(await screen.findByTestId('pin-desativar'))
    await enviar()
    expect(screen.getByTestId('pin-erro')).toHaveTextContent('PIN atual')
    expect(priv.desativarPin).not.toHaveBeenCalled()
    digitar('pin-atual', '482915')
    await enviar()
    await waitFor(() => expect(screen.getByTestId('pin-sucesso')).toHaveTextContent('PIN desativado'))
    expect(priv.desativarPin).toHaveBeenCalledWith('482915')
    expect(await screen.findByTestId('pin-estado')).toHaveTextContent('PIN desativado')
  })

  it('cancelar descarta o que foi digitado', async () => {
    mockar([estadoCom])
    render(<PinPrivacidade />)
    fireEvent.click(await screen.findByTestId('pin-alterar'))
    digitar('pin-atual', '482915')
    fireEvent.click(screen.getByTestId('pin-cancelar'))
    expect(screen.queryByTestId('pin-form')).toBeNull()
    fireEvent.click(screen.getByTestId('pin-alterar'))
    expect((screen.getByTestId('pin-atual') as HTMLInputElement).value).toBe('')
  })

  it('falha ao ler o estado: avisa, não oferece ação', async () => {
    mockar([estadoCom], { estado: vi.fn(async () => { throw new Error('x') }) })
    render(<PinPrivacidade />)
    expect(await screen.findByTestId('pin-indeterminado')).toBeInTheDocument()
    expect(screen.queryByTestId('pin-ativar')).toBeNull()
  })
})
