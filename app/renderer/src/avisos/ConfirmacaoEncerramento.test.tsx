// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { OperacaoEmAndamentoIpc, RespostaEncerramentoIpc } from '../../../application/ipc-contract'
import { enfileirarArquivos, reiniciarImportacaoParaTeste } from '../adicionar-documentos/importacao-store'
import { ConfirmacaoEncerramento, CONSULTA_MS } from './ConfirmacaoEncerramento'

let pedir: (op: OperacaoEmAndamentoIpc | null) => void
let operacao: OperacaoEmAndamentoIpc | null
const recebido = vi.fn()
const soltar = vi.fn()
const responder = vi.fn(async (acao: string): Promise<RespostaEncerramentoIpc> => (acao === 'encerrar' && operacao === null ? { encerrando: true } : { encerrando: false, operacao }))
const dialogo = () => screen.queryByTestId('confirmacao-encerramento')
const passar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const acoes = () => responder.mock.calls.map(([a]) => a)
const tecla = (key: string, extra: Partial<KeyboardEventInit> = {}) => act(() => { (document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  operacao = null
  reiniciarImportacaoParaTeste()
  ;(window as unknown as { aureon: unknown }).aureon = {
    app: { encerramento: { aoPedir: (cb: typeof pedir) => { pedir = cb; return soltar }, recebido, responder } },
    documentos: { processarArquivo: () => new Promise(() => {}) }
  }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('pergunta', () => {
  it('aparece no pedido, avisa que recebeu e põe o foco em "Continuar usando"', () => {
    render(<><input data-testid="campo" /><ConfirmacaoEncerramento /></>)
    screen.getByTestId('campo').focus()
    act(() => pedir(null))
    expect(recebido).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alertdialog')).toHaveAccessibleName('Encerrar o Aureon?')
    expect(dialogo()).toHaveTextContent('Deseja realmente fechar o aplicativo?')
    expect(dialogo()).not.toHaveTextContent(/salv/i)
    expect(screen.getByTestId('encerrar-continuar')).toHaveFocus()
  })
  it('Continuar usando cancela, fecha o diálogo e devolve o foco', async () => {
    render(<><input data-testid="campo" /><ConfirmacaoEncerramento /></>)
    screen.getByTestId('campo').focus()
    act(() => pedir(null))
    fireEvent.click(screen.getByTestId('encerrar-continuar'))
    await passar(300)
    expect(dialogo()).toBeNull()
    expect(acoes()).toEqual(['cancelar'])
    expect(screen.getByTestId('campo')).toHaveFocus()
  })
  it('Esc cancela; Esc não chega ao que está por baixo', async () => {
    const porBaixo = vi.fn()
    render(<ConfirmacaoEncerramento />)
    window.addEventListener('keydown', porBaixo, true)
    act(() => pedir(null))
    tecla('Escape')
    await passar(300)
    expect(dialogo()).toBeNull()
    expect(acoes()).toEqual(['cancelar'])
    expect(porBaixo).not.toHaveBeenCalled()
    window.removeEventListener('keydown', porBaixo, true)
  })
  it('Encerrar confirma uma vez só, mesmo com cliques repetidos', async () => {
    render(<ConfirmacaoEncerramento />)
    act(() => pedir(null))
    const b = screen.getByTestId('encerrar-confirmar')
    await act(async () => { fireEvent.click(b); await Promise.resolve() })
    fireEvent.click(b)
    await passar(50)
    expect(acoes().filter((a) => a === 'encerrar')).toHaveLength(1)
    expect(dialogo()).toHaveAttribute('data-fase', 'encerrando')
  })
  it('pedidos repetidos: um diálogo só, foco volta ao botão seguro', () => {
    render(<ConfirmacaoEncerramento />)
    act(() => pedir(null))
    screen.getByTestId('encerrar-confirmar').focus()
    act(() => { pedir(null); pedir(null) })
    expect(screen.getAllByTestId('confirmacao-encerramento')).toHaveLength(1)
    expect(screen.getByTestId('encerrar-continuar')).toHaveFocus()
    expect(recebido).toHaveBeenCalledTimes(3)
  })
  it('foco preso; Enter segurado (repetição) e tecla fora do diálogo não acionam nada', () => {
    render(<><button data-testid="fora">x</button><ConfirmacaoEncerramento /></>)
    act(() => pedir(null))
    tecla('Tab')
    expect(screen.getByTestId('encerrar-confirmar')).toHaveFocus()
    tecla('Tab')
    expect(screen.getByTestId('encerrar-continuar')).toHaveFocus()
    tecla('Tab', { shiftKey: true })
    const repetido = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat: true })
    act(() => { document.activeElement!.dispatchEvent(repetido) })
    expect(repetido.defaultPrevented).toBe(true)
    screen.getByTestId('fora').focus()
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => { document.activeElement!.dispatchEvent(enter) })
    expect(enter.defaultPrevented).toBe(true)
    expect(screen.getByTestId('encerrar-continuar')).toHaveFocus()
    expect(responder).not.toHaveBeenCalled()
  })
})

describe('operação em andamento', () => {
  it('diz qual é, não encerra, e encerra quando terminar — só se pedido', async () => {
    operacao = 'backup'
    render(<ConfirmacaoEncerramento />)
    act(() => pedir('backup'))
    expect(dialogo()).toHaveTextContent('Há um backup ou uma restauração em andamento')
    await passar(CONSULTA_MS * 3)
    expect(acoes().every((a) => a === 'consultar')).toBe(true)
    fireEvent.click(screen.getByTestId('encerrar-confirmar'))
    await passar(CONSULTA_MS * 2)
    expect(dialogo()).toHaveAttribute('data-fase', 'esperando')
    operacao = null
    await passar(CONSULTA_MS * 2)
    expect(dialogo()).toHaveAttribute('data-fase', 'encerrando')
  })
  it('terminou sem a pessoa pedir: volta à pergunta normal, sem encerrar', async () => {
    operacao = 'gravacao'
    render(<ConfirmacaoEncerramento />)
    act(() => pedir('gravacao'))
    operacao = null
    await passar(CONSULTA_MS * 2)
    expect(dialogo()).toHaveTextContent('Deseja realmente fechar o aplicativo?')
    expect(acoes()).not.toContain('encerrar')
  })
  it('desistir da espera: nada encerra depois', async () => {
    operacao = 'importacao'
    render(<ConfirmacaoEncerramento />)
    act(() => pedir('importacao'))
    fireEvent.click(screen.getByTestId('encerrar-confirmar'))
    await passar(CONSULTA_MS)
    fireEvent.click(screen.getByTestId('encerrar-continuar'))
    responder.mockClear()
    operacao = null
    await passar(CONSULTA_MS * 5)
    expect(dialogo()).toBeNull()
    expect(acoes()).not.toContain('encerrar')
  })
  it('entre um arquivo e outro da fila o processo principal está livre, mas a importação ainda conta', async () => {
    render(<ConfirmacaoEncerramento />)
    const arquivo = new File(['x'], 'x.pdf')
    act(() => enfileirarArquivos([arquivo, arquivo]))
    act(() => pedir(null))
    expect(dialogo()).toHaveTextContent('Há uma importação em andamento')
    expect(dialogo()).toHaveTextContent('Faltam 2 documentos.')
    fireEvent.click(screen.getByTestId('encerrar-confirmar'))
    await passar(CONSULTA_MS * 4)
    expect(acoes()).not.toContain('encerrar')
  })
  it('uma operação que começou depois da pergunta impede e é mostrada', async () => {
    render(<ConfirmacaoEncerramento />)
    act(() => pedir(null))
    operacao = 'gravacao'
    await act(async () => { fireEvent.click(screen.getByTestId('encerrar-confirmar')); await Promise.resolve() })
    await passar(1)
    expect(dialogo()).toHaveAttribute('data-fase', 'pergunta')
    expect(dialogo()).toHaveTextContent('está gravando dados')
  })
})

it('sem diálogo não há temporizador; desmontar solta o ouvinte', async () => {
  const base = vi.getTimerCount()
  const { unmount } = render(<ConfirmacaoEncerramento />)
  expect(vi.getTimerCount()).toBe(base)
  act(() => pedir(null))
  fireEvent.click(screen.getByTestId('encerrar-continuar'))
  await passar(300)
  expect(vi.getTimerCount()).toBe(base)
  act(() => pedir('backup'))
  unmount()
  responder.mockClear()
  await passar(CONSULTA_MS * 4) // uma consulta esquecida apareceria aqui (o agendador do React pode deixar um tique de 0 ms)
  expect(responder).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(base)
  expect(soltar).toHaveBeenCalled()
})

it('sem a ponte (testes antigos) não quebra', () => {
  ;(window as unknown as { aureon: unknown }).aureon = {}
  render(<ConfirmacaoEncerramento />)
  expect(dialogo()).toBeNull()
})
