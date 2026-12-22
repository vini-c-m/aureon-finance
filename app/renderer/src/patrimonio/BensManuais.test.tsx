// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BensManuais } from './BensManuais'
import type { BemManualIpc, ListagemBensManuaisIpc, ResultadoBemManualIpc } from '../../../application/ipc-contract'

const bem = (p: Partial<BemManualIpc> = {}): BemManualIpc => ({
  chave: 'bem-apartamento-1',
  descricao: 'Apartamento centro',
  tipo: 'Imóvel',
  valor: '450000.00',
  data: '2026-09-01',
  estado: 'ativo',
  versao: 1,
  criadoEm: '2026-09-01T10:00:00.000Z',
  atualizadoEm: '2026-09-01T10:00:00.000Z',
  motivoRemocao: null,
  participacaoPercentual: 100,
  historico: [{ rotulo: 'registro', anterior: null, novo: 'criado', dinheiro: false, quando: '2026-09-01T10:00:00.000Z' }],
  ...p
})
const lista = (bens: BemManualIpc[], subtotalDeclarado: string | null): ListagemBensManuaisIpc => ({ bens, subtotalDeclarado })

function mockar(inicial: ListagemBensManuaisIpc, extra: Partial<Record<'cadastrar' | 'editar' | 'remover', ReturnType<typeof vi.fn>>> = {}) {
  let atual = inicial
  const api = {
    listar: vi.fn(async () => atual),
    cadastrar: extra.cadastrar ?? vi.fn(async (): Promise<ResultadoBemManualIpc> => ({ ok: true, bem: bem(), subtotalDeclarado: '450000.00' })),
    editar: extra.editar ?? vi.fn(async (): Promise<ResultadoBemManualIpc> => ({ ok: true, bem: bem(), subtotalDeclarado: '450000.00' })),
    remover: extra.remover ?? vi.fn(async (): Promise<ResultadoBemManualIpc> => ({ ok: true, bem: bem(), subtotalDeclarado: null }))
  }
  ;(window as unknown as { aureon: unknown }).aureon = { bensManuais: api }
  return { api, definir: (l: ListagemBensManuaisIpc) => (atual = l) }
}

beforeEach(() => localStorage.clear())
afterEach(() => localStorage.clear())

describe('BensManuais — cadastro manual de patrimônio (fonte separada e declarada)', () => {
  it('sem bens: estado vazio informativo, sem subtotal (ausência ≠ zero)', async () => {
    mockar(lista([], null))
    render(<BensManuais />)
    await waitFor(() => expect(screen.getByTestId('bens-manuais-vazio')).toBeInTheDocument())
    expect(screen.queryByTestId('bens-manuais-subtotal')).toBeNull()
    expect(screen.getByTestId('bens-manuais-nota')).toHaveTextContent('não entra no patrimônio informado nem se soma a ele')
  })

  it('falha de leitura nunca vira "nenhum bem"', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { bensManuais: { listar: vi.fn().mockRejectedValue(new Error('x')) } }
    render(<BensManuais />)
    await waitFor(() => expect(screen.getByTestId('bens-manuais-erro')).toHaveTextContent('Isso não significa que não existam'))
    expect(screen.queryByTestId('bens-manuais-vazio')).toBeNull()
  })

  it('lista o bem como "Declarado por você", com subtotal rotulado como não-patrimônio e a participação vinda do backend', async () => {
    mockar(lista([bem()], '450000.00'))
    render(<BensManuais />)
    const item = await screen.findByTestId('bem-manual-bem-apartamento-1')
    expect(item).toHaveTextContent('Declarado por você')
    expect(item).toHaveTextContent('valor em 01/09/2026')
    expect(screen.getByTestId('bem-manual-bem-apartamento-1-participacao')).toHaveTextContent('100,00% do subtotal declarado')
    expect(screen.getByTestId('bens-manuais-subtotal')).toHaveTextContent('não é patrimônio total')
  })

  it('cadastrar envia os campos como digitados (o renderer não converte nem calcula) e relê a lista', async () => {
    const user = userEvent.setup()
    const { api } = mockar(lista([], null))
    render(<BensManuais />)
    await user.click(await screen.findByTestId('bens-manuais-novo'))
    await user.type(screen.getByTestId('bem-manual-campo-descricao'), 'Terreno')
    await user.type(screen.getByTestId('bem-manual-campo-tipo'), 'Terreno')
    await user.type(screen.getByTestId('bem-manual-campo-valor'), '120.000,00')
    await user.click(screen.getByTestId('bem-manual-salvar'))
    await waitFor(() => expect(api.cadastrar).toHaveBeenCalledTimes(1))
    const entrada = (api.cadastrar.mock.calls[0] as unknown as [Record<string, string>])[0]
    expect(entrada).toMatchObject({ descricao: 'Terreno', tipo: 'Terreno', valor: '120.000,00' })
    expect(entrada.chave).toMatch(/.{8,}/)
    await waitFor(() => expect(api.listar.mock.calls.length).toBeGreaterThanOrEqual(2))
  })

  it('falha do backend mostra o motivo e mantém o formulário (nada presumido)', async () => {
    const user = userEvent.setup()
    mockar(lista([], null), { cadastrar: vi.fn(async () => ({ ok: false, motivo: 'campo-invalido', campo: 'valor' }) as ResultadoBemManualIpc) })
    render(<BensManuais />)
    await user.click(await screen.findByTestId('bens-manuais-novo'))
    await user.click(screen.getByTestId('bem-manual-salvar'))
    await waitFor(() => expect(screen.getByTestId('bens-manuais-aviso')).toHaveTextContent('Confira os campos'))
    expect(screen.getByTestId('bem-manual-form')).toBeInTheDocument()
  })

  it('editar pré-preenche e envia a versão esperada; remover exige confirmação', async () => {
    const user = userEvent.setup()
    const { api } = mockar(lista([bem({ versao: 3 })], '450000.00'))
    render(<BensManuais />)
    await user.click(await screen.findByTestId('bem-manual-bem-apartamento-1-editar'))
    expect(screen.getByTestId('bem-manual-campo-valor')).toHaveValue('450000,00')
    await user.clear(screen.getByTestId('bem-manual-campo-valor'))
    await user.type(screen.getByTestId('bem-manual-campo-valor'), '460000,00')
    await user.click(screen.getByTestId('bem-manual-salvar'))
    await waitFor(() => expect(api.editar).toHaveBeenCalledTimes(1))
    expect((api.editar.mock.calls[0] as unknown as [Record<string, unknown>])[0]).toMatchObject({ chave: 'bem-apartamento-1', versaoEsperada: 3, valor: '460000,00' })

    await user.click(await screen.findByTestId('bem-manual-bem-apartamento-1-remover'))
    expect(api.remover).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('bem-manual-bem-apartamento-1-confirmar-remocao'))
    await waitFor(() => expect(api.remover).toHaveBeenCalledWith({ chave: 'bem-apartamento-1', versaoEsperada: 3 }))
  })

  it('removidos ficam num disclosure e declaram que não entram em nenhum subtotal', async () => {
    mockar(lista([bem({ estado: 'removido', motivoRemocao: 'vendido', participacaoPercentual: null, chave: 'bem-removido-1' })], null))
    render(<BensManuais />)
    const bloco = await screen.findByTestId('bens-manuais-removidos')
    expect(bloco).toHaveTextContent('não entram em nenhum subtotal')
    expect(within(bloco).getByText(/REMOVIDO \(vendido\)/)).toBeInTheDocument()
    expect(screen.getByTestId('bens-manuais-vazio')).toBeInTheDocument()
  })

  it('privacidade: com valores ocultos, nenhum valor monetário aparece (valor, subtotal e histórico)', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    const user = userEvent.setup()
    mockar(
      lista([bem({ historico: [{ rotulo: 'valor', anterior: '400000.00', novo: '450000.00', dinheiro: true, quando: '2026-09-02T10:00:00.000Z' }] })], '450000.00')
    )
    render(<BensManuais />)
    await screen.findByTestId('bem-manual-bem-apartamento-1')
    await user.click(screen.getByTestId('bem-manual-bem-apartamento-1-historico-toggle'))
    const texto = screen.getByTestId('bens-manuais').textContent ?? ''
    expect(texto).not.toMatch(/R\$\s?\d/)
    expect(texto).not.toMatch(/450\.000|400\.000/)
    expect(screen.getByTestId('bem-manual-bem-apartamento-1-valor')).toHaveTextContent('••••••')
    expect(screen.getByTestId('bens-manuais').innerHTML).not.toMatch(/(aria-label|title)="[^"]*R\$/)
  })
})
