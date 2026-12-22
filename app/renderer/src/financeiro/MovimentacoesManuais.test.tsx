// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AdicionarManualNaDivergencia, MovimentacoesManuais } from './MovimentacoesManuais'
import type { MovimentacaoManualIpc, ResultadoMovimentacaoManualIpc } from '../../../application/ipc-contract'

/** Movimentação manual (UI): só apresenta o DTO e envia ações; sentido escolhido pela pessoa; coincidência explícita com "são diferentes"; sem ids internos. */
const PERIODO = { ano: 2026, mes: 3 }
const mov = (p: Partial<MovimentacaoManualIpc> = {}): MovimentacaoManualIpc => ({
  chave: 'chave-mov-0001',
  data: '2026-03-10',
  descricao: 'Mercado do bairro',
  valor: '50.00',
  sentido: 'saida',
  instituicao: 'C6',
  estado: 'ativa',
  possivelmenteJaVeioNoExtrato: false,
  versao: 1,
  ...p
})
function api(listas: MovimentacaoManualIpc[][], extra: Partial<Record<'cadastrar' | 'editar' | 'cancelar' | 'saoDiferentes', ReturnType<typeof vi.fn>>> = {}) {
  const ok = (m: MovimentacaoManualIpc): ResultadoMovimentacaoManualIpc => ({ ok: true, movimentacao: m })
  let i = 0
  const mocks = {
    listar: vi.fn().mockImplementation(async () => listas[Math.min(i++, listas.length - 1)]),
    cadastrar: extra.cadastrar ?? vi.fn().mockResolvedValue(ok(mov())),
    editar: extra.editar ?? vi.fn().mockResolvedValue(ok(mov())),
    cancelar: extra.cancelar ?? vi.fn().mockResolvedValue(ok(mov())),
    saoDiferentes: extra.saoDiferentes ?? vi.fn().mockResolvedValue(ok(mov()))
  }
  ;(window as unknown as { aureon: unknown }).aureon = { movimentacoesManuais: mocks }
  return mocks
}
const naoMascara = (t: string) => t

describe('MovimentacoesManuais', () => {
  it('lista vazia: declara "nenhuma movimentação" e a nota de que nada é adicionado sozinho', async () => {
    api([[]])
    render(<MovimentacoesManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-manuais-vazio')).toBeInTheDocument())
    expect(screen.getByTestId('movimentacoes-manuais-nota')).toHaveTextContent('nunca adiciona nada sozinho')
  })

  it('falha de leitura nunca vira "nenhuma movimentação"', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { movimentacoesManuais: { listar: vi.fn().mockRejectedValue(new Error('x')) } }
    render(<MovimentacoesManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-manuais-erro')).toBeInTheDocument())
    expect(screen.queryByTestId('movimentacoes-manuais-vazio')).toBeNull()
  })

  it('adicionar: envia valor em texto + sentido escolhido, e relê a lista', async () => {
    const m = api([[], [mov()]])
    const onAlterado = vi.fn()
    render(<MovimentacoesManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={onAlterado} />)
    await waitFor(() => expect(screen.getByTestId('movimentacoes-manuais-vazio')).toBeInTheDocument())
    await userEvent.click(screen.getByTestId('movimentacoes-manuais-nova'))
    await userEvent.type(screen.getByTestId('movimentacao-manual-campo-descricao'), 'Mercado do bairro')
    await userEvent.type(screen.getByTestId('movimentacao-manual-campo-valor'), '50,00')
    await userEvent.click(screen.getByTestId('movimentacao-manual-salvar'))
    await waitFor(() => expect(m.cadastrar).toHaveBeenCalledTimes(1))
    expect(m.cadastrar).toHaveBeenCalledWith(expect.objectContaining({ descricao: 'Mercado do bairro', valor: '50,00', sentido: 'saida', data: '2026-03-01' }))
    await waitFor(() => expect(screen.getByTestId('movimentacao-manual-chave-mov-0001')).toBeInTheDocument())
    expect(onAlterado).toHaveBeenCalled()
  })

  it('"possivelmente já veio no extrato": explica que não soma e oferece "são diferentes"', async () => {
    const m = api([[mov({ possivelmenteJaVeioNoExtrato: true })], [mov()]])
    render(<MovimentacoesManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('movimentacao-manual-chave-mov-0001-coincidencia')).toHaveTextContent('Possivelmente já veio no extrato'))
    expect(screen.getByTestId('movimentacao-manual-chave-mov-0001')).toHaveAttribute('data-fora-dos-totais', 'sim')
    await userEvent.click(screen.getByTestId('movimentacao-manual-chave-mov-0001-sao-diferentes'))
    await waitFor(() => expect(m.saoDiferentes).toHaveBeenCalledWith({ chave: 'chave-mov-0001', versaoEsperada: 1 }))
    await waitFor(() => expect(screen.queryByTestId('movimentacao-manual-chave-mov-0001-coincidencia')).toBeNull())
  })

  it('cancelar exige o motivo antes de confirmar', async () => {
    const m = api([[mov()], []])
    render(<MovimentacoesManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('movimentacao-manual-chave-mov-0001-cancelar')).toBeInTheDocument())
    await userEvent.click(screen.getByTestId('movimentacao-manual-chave-mov-0001-cancelar'))
    expect(screen.getByTestId('movimentacao-manual-chave-mov-0001-confirmar-cancelamento')).toBeDisabled()
    await userEvent.type(screen.getByTestId('movimentacao-manual-chave-mov-0001-motivo'), 'lancei errado')
    await userEvent.click(screen.getByTestId('movimentacao-manual-chave-mov-0001-confirmar-cancelamento'))
    await waitFor(() => expect(m.cancelar).toHaveBeenCalledWith({ chave: 'chave-mov-0001', versaoEsperada: 1, motivo: 'lancei errado' }))
  })

  it('máscara de privacidade nos valores', async () => {
    api([[mov()]])
    render(<MovimentacoesManuais periodo={PERIODO} mascarar={() => '••••••'} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('movimentacao-manual-chave-mov-0001-valor')).toHaveTextContent('••••••'))
  })
})

describe('AdicionarManualNaDivergencia', () => {
  it('abre o formulário ligado ao documento e confirma sem adicionar nada sozinho', async () => {
    const m = api([[]])
    render(<AdicionarManualNaDivergencia documentoOrigemId={'a'.repeat(64)} instituicaoPadrao="Santander" />)
    expect(m.cadastrar).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('divergencia-adicionar-manual-botao'))
    expect(screen.getByTestId('movimentacao-manual-campo-instituicao')).toHaveValue('Santander')
    await userEvent.type(screen.getByTestId('movimentacao-manual-campo-descricao'), 'Aluguel')
    await userEvent.type(screen.getByTestId('movimentacao-manual-campo-valor'), '1000,00')
    await userEvent.type(screen.getByTestId('movimentacao-manual-campo-data'), '2026-03-05')
    await userEvent.click(screen.getByTestId('movimentacao-manual-salvar'))
    await waitFor(() => expect(m.cadastrar).toHaveBeenCalledWith(expect.objectContaining({ documentoOrigemId: 'a'.repeat(64), instituicao: 'Santander', data: '2026-03-05' })))
    await waitFor(() => expect(screen.getByTestId('divergencia-manual-salva')).toHaveTextContent('1 movimentação adicionada por você'))
  })
})
