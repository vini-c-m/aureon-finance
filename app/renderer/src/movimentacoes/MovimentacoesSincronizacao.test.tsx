// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Movimentacoes } from './Movimentacoes'
import type { CorrigirClassificacaoInput, MovimentacaoIpc, PeriodoIpc } from '../../../application/ipc-contract'

const item = (id: number): MovimentacaoIpc => ({ id, data: '2026-03-02', descricao: `Compra sintética ${id}`, valor: '-50.00', instituicao: null,
  tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, origem: null, versao: 0,
  direcaoObservada: 'saida', fluxoFinanceiro: { tipo: 'saida' }, apresentacaoAusente: { principal: 'Saída não classificada', secundario: null, meio: null }, competenciaEfetiva: { ano: 2026, mes: 3 } })

describe('F2.3 C — recargas da lista fora de ordem', () => {
  it('falha atual de sincronização é visível e retry recupera os dados sem perder o rascunho', async () => {
    let banco = [item(1), item(2)]
    let resolver!: (resultado: unknown) => void
    const corrigir = vi.fn(() => { banco = [{ ...item(1), versao: 1, categoria: 'Lazer', subcategoria: 'Assinaturas', apresentacaoAusente: null }, item(2)]; return new Promise((resolve) => { resolver = resolve }) })
    let leituras = 0
    const listar = vi.fn((periodo?: PeriodoIpc) => !periodo && ++leituras === 2 ? Promise.reject(new Error('Falha atual')) : Promise.resolve(banco.map((i) => ({ ...i }))))
    ;(window as unknown as { aureon: unknown }).aureon = { movimentacoes: { listar }, financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }) },
      classificacao: { corrigir, buscarEquivalentes: vi.fn().mockResolvedValue({ ids: [], quantidade: 0 }) }, taxonomia: { listar: vi.fn().mockResolvedValue([]) } }
    render(<Movimentacoes />)
    const user = userEvent.setup()
    await user.click(await screen.findByTestId('classificacao-editar-1'))
    await user.type(screen.getByTestId('classificacao-campo-1-categoria-valor'), 'Lazer')
    await user.type(screen.getByTestId('classificacao-campo-1-subcategoria-valor'), 'Assinaturas')
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    await user.click(screen.getByTestId('classificacao-editar-2'))
    await user.type(screen.getByTestId('classificacao-campo-2-categoria-valor'), 'Rascunho recente')
    await act(async () => { resolver({ sucesso: true, versao: 1, alterado: true, aprendizado: 'criada' }) })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível atualizar as classificações'))
    expect(screen.getByTestId('classificacao-campo-2-categoria-valor')).toHaveValue('Rascunho recente')
    expect(screen.getByTestId('despesas-kpi-saidas')).not.toBeVisible()
    await user.click(screen.getByRole('button', { name: /^Tentar novamente$/ }))
    await waitFor(() => expect(screen.getByTestId('movimentacao-1-categoria')).toHaveTextContent('Lazer / Assinaturas'))
    await waitFor(() => expect(screen.getByTestId('classificacao-campo-2-categoria-valor')).toBeVisible())
    expect(screen.getByTestId('classificacao-campo-2-categoria-valor')).toHaveValue('Rascunho recente')
    expect(corrigir).toHaveBeenCalledTimes(1)
  })

  it.each(['snapshot-antigo', 'falha-antiga'])('%s não substitui dados nem feedback da sincronização recente', async (modo) => {
    let banco = [item(1), item(2)]
    let liberar!: (snapshot: MovimentacaoIpc[]) => void
    let rejeitar!: (erro: Error) => void
    let snapshotAntigo: MovimentacaoIpc[] = []
    const leituraAntiga = new Promise<MovimentacaoIpc[]>((resolve, reject) => { liberar = resolve; rejeitar = reject })
    let leituras = 0
    const listar = vi.fn((periodo?: PeriodoIpc) => {
      const snapshot = banco.map((i) => ({ ...i }))
      if (!periodo && ++leituras === 2) { snapshotAntigo = snapshot; return leituraAntiga }
      return Promise.resolve(snapshot)
    })
    const corrigir = vi.fn(async (input: CorrigirClassificacaoInput) => {
      banco = banco.map((i) => i.id === input.entidadeDefinitivaId ? { ...i, versao: i.versao + 1, origem: 'manual', apresentacaoAusente: null,
        categoria: input.categoria?.acao === 'definir' ? input.categoria.valor : i.categoria,
        subcategoria: input.subcategoria?.acao === 'definir' ? input.subcategoria.valor : i.subcategoria } : i)
      return { sucesso: true, versao: 1, alterado: true, aprendizado: input.soDestaVez ? 'so-desta-vez' : 'criada' }
    })
    ;(window as unknown as { aureon: unknown }).aureon = {
      movimentacoes: { listar }, financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }) },
      classificacao: { corrigir, buscarEquivalentes: vi.fn().mockResolvedValue({ ids: [], quantidade: 0 }) }, taxonomia: { listar: vi.fn().mockResolvedValue([]) }
    }
    render(<Movimentacoes />)
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByTestId('movimentacoes-lista')).toBeVisible())
    const salvar = async (id: number, categoria: string, subcategoria: string) => {
      await user.click(screen.getByTestId(`classificacao-editar-${id}`))
      await user.type(screen.getByTestId(`classificacao-campo-${id}-categoria-valor`), categoria)
      await user.type(screen.getByTestId(`classificacao-campo-${id}-subcategoria-valor`), subcategoria)
      if (id === 2) await user.click(screen.getByTestId(`classificacao-so-desta-vez-${id}`))
      await user.click(screen.getByTestId(`classificacao-salvar-${id}`))
    }
    await salvar(1, 'Lazer', 'Assinaturas')
    await waitFor(() => expect(leituras).toBe(2))
    await salvar(2, 'Moradia', 'Aluguel')
    await waitFor(() => expect(screen.getByTestId('movimentacao-2-categoria')).toHaveTextContent('Moradia / Aluguel'))
    await act(async () => {
      if (modo === 'falha-antiga') rejeitar(new Error('Erro da leitura antiga'))
      else liberar(snapshotAntigo)
      await leituraAntiga.catch(() => undefined)
    })
    expect(screen.getByTestId('movimentacoes-lista')).toBeVisible()
    expect(screen.getByTestId('movimentacao-1-categoria')).toHaveTextContent('Lazer / Assinaturas')
    expect(screen.getByTestId('movimentacao-2-categoria')).toHaveTextContent('Moradia / Aluguel')
    expect(screen.getByTestId('classificacao-aprendizado-aviso-2')).toHaveTextContent('somente para esta movimentação') // Antes 'só desta vez'
    expect(corrigir).toHaveBeenCalledTimes(2)
    await user.click(screen.getByTestId('classificacao-editar-2'))
    expect(screen.getByTestId('classificacao-campo-2-categoria-valor')).toHaveValue('Moradia')
  })
})
