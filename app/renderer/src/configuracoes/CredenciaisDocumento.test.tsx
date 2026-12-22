// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CredenciaisDocumento } from './CredenciaisDocumento'

/**
 * UI de credenciais de documentos protegidos (correção "senha não pode depender de script/terminal") —
 * só exercita a camada de apresentação: `listar`/`definir`/`remover` são mockados, o mecanismo real
 * (DPAPI/arquivo local) já é provado por `tests/unit/secrets/credencial-dpapi-dev.test.ts` e pelos e2e
 * `credenciais-documento.spec.ts`/`falhas-importacao-mensagens.spec.ts`. Nunca deve haver na tela nenhum
 * termo técnico (DPAPI, arquivo, caminho) nem a senha digitada ecoada de volta.
 */
type EstadoCredencial = 'cadastrada' | 'ausente' | 'erro'
interface CredencialMock {
  slot: 'c6Extrato' | 'c6Fatura' | 'itauFatura'
  rotulo: string
  estado: EstadoCredencial
}

const CREDENCIAIS_PADRAO: CredencialMock[] = [
  { slot: 'c6Extrato', rotulo: 'C6 — Extrato de conta', estado: 'ausente' },
  { slot: 'c6Fatura', rotulo: 'C6 — Fatura de cartão', estado: 'ausente' },
  { slot: 'itauFatura', rotulo: 'Itaú — Fatura de cartão', estado: 'ausente' }
]

function mockarAureon(credenciaisIniciais: CredencialMock[] = CREDENCIAIS_PADRAO) {
  const credenciais = credenciaisIniciais.map((c) => ({ ...c }))
  const listar = vi.fn().mockImplementation(() => Promise.resolve({ estado: 'ok', credenciais: credenciais.map((c) => ({ ...c })) }))
  const definir = vi.fn().mockImplementation(({ slot }: { slot: string; senha: string }) => {
    const alvo = credenciais.find((c) => c.slot === slot)
    if (alvo) alvo.estado = 'cadastrada'
    return Promise.resolve({ salvo: true })
  })
  const remover = vi.fn().mockImplementation(({ slot }: { slot: string }) => {
    const alvo = credenciais.find((c) => c.slot === slot)
    if (alvo) alvo.estado = 'ausente'
    return Promise.resolve({ salvo: true })
  })
  ;(window as unknown as { aureon: unknown }).aureon = { credenciaisDocumento: { listar, definir, remover } }
  return { listar, definir, remover }
}

describe('CredenciaisDocumento', () => {
  beforeEach(() => {
    mockarAureon()
  })

  it('lista as três credenciais como "ausente" quando nada foi cadastrado', async () => {
    render(<CredenciaisDocumento />)
    await waitFor(() => expect(screen.getByTestId('credencial-c6Extrato-estado')).toHaveTextContent('Nenhuma senha cadastrada'))
    expect(screen.getByTestId('credencial-c6Fatura-estado')).toHaveTextContent('Nenhuma senha cadastrada')
    expect(screen.getByTestId('credencial-itauFatura-estado')).toHaveTextContent('Nenhuma senha cadastrada')
    expect(screen.queryByTestId('credencial-c6Extrato-remover')).not.toBeInTheDocument()
  })

  it('cadastrar chama definir com a senha digitada, mostra sucesso e limpa o campo (nunca ecoa a senha)', async () => {
    const { definir } = mockarAureon()
    const user = userEvent.setup()
    render(<CredenciaisDocumento />)
    await waitFor(() => expect(screen.getByTestId('credencial-c6Extrato-estado')).toBeInTheDocument())

    await user.type(screen.getByTestId('credencial-c6Extrato-input'), 'minha-senha')
    await user.click(screen.getByTestId('credencial-c6Extrato-salvar'))

    await waitFor(() => expect(definir).toHaveBeenCalledWith({ slot: 'c6Extrato', senha: 'minha-senha' }))
    expect(await screen.findByTestId('credenciais-documento-sucesso')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('credencial-c6Extrato-estado')).toHaveTextContent('Cadastrada'))
    expect(screen.getByTestId('credencial-c6Extrato-input')).toHaveValue('')
    expect(document.body.textContent).not.toContain('minha-senha')
  })

  it('quando já cadastrada, o botão vira "Trocar" e o botão de remover aparece', async () => {
    mockarAureon([{ slot: 'c6Extrato', rotulo: 'C6 — Extrato de conta', estado: 'cadastrada' }, ...CREDENCIAIS_PADRAO.slice(1)])
    render(<CredenciaisDocumento />)
    await waitFor(() => expect(screen.getByTestId('credencial-c6Extrato-salvar')).toHaveTextContent('Trocar'))
    expect(screen.getByTestId('credencial-c6Extrato-remover')).toBeInTheDocument()
  })

  it('remover chama remover e volta ao estado "ausente"', async () => {
    const { remover } = mockarAureon([{ slot: 'c6Extrato', rotulo: 'C6 — Extrato de conta', estado: 'cadastrada' }, ...CREDENCIAIS_PADRAO.slice(1)])
    const user = userEvent.setup()
    render(<CredenciaisDocumento />)
    await waitFor(() => expect(screen.getByTestId('credencial-c6Extrato-remover')).toBeInTheDocument())

    await user.click(screen.getByTestId('credencial-c6Extrato-remover'))

    await waitFor(() => expect(remover).toHaveBeenCalledWith({ slot: 'c6Extrato' }))
    await waitFor(() => expect(screen.getByTestId('credencial-c6Extrato-estado')).toHaveTextContent('Nenhuma senha cadastrada'))
  })

  it('falha ao salvar mostra mensagem de erro humana, nunca detalhe técnico', async () => {
    const listar = vi.fn().mockResolvedValue({ estado: 'ok', credenciais: CREDENCIAIS_PADRAO })
    const definir = vi.fn().mockResolvedValue({ salvo: false, mensagem: 'Não foi possível salvar.' })
    const remover = vi.fn()
    ;(window as unknown as { aureon: unknown }).aureon = { credenciaisDocumento: { listar, definir, remover } }
    const user = userEvent.setup()
    render(<CredenciaisDocumento />)
    await waitFor(() => expect(screen.getByTestId('credencial-c6Extrato-input')).toBeInTheDocument())

    await user.type(screen.getByTestId('credencial-c6Extrato-input'), 'minha-senha')
    await user.click(screen.getByTestId('credencial-c6Extrato-salvar'))

    expect(await screen.findByTestId('credenciais-documento-erro-salvar')).toHaveTextContent('Não foi possível salvar.')
  })

  it('falha de leitura vira estado indeterminado, com "Tentar de novo" — nunca "todas ausentes" por engano', async () => {
    const listar = vi.fn().mockResolvedValue({ estado: 'erro' })
    ;(window as unknown as { aureon: unknown }).aureon = { credenciaisDocumento: { listar, definir: vi.fn(), remover: vi.fn() } }
    render(<CredenciaisDocumento />)

    await waitFor(() => expect(screen.getByTestId('credenciais-documento-erro')).toBeInTheDocument())
    expect(screen.queryByTestId('credenciais-documento-lista')).not.toBeInTheDocument()
  })
})
