// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FilaAtivosSemClassificacao } from './FilaAtivosSemClassificacao'
import type { AtivosSemClassificacaoIpc } from '../../../application/ipc-contract'

/** Fila de ativos sem classificação: só apresenta o que o backend entregou e devolve a decisão da pessoa. Fixtures 100% sintéticas. */
const ativo = (n: number, extra: Partial<AtivosSemClassificacaoIpc['ativos'][number]> = {}): AtivosSemClassificacaoIpc['ativos'][number] => ({
  ref: `g${n}`,
  rotulo: `FUND${n}11`,
  descricao: null,
  fontes: ['Ativos'],
  ocorrencias: 3,
  valorReferencia: '1000.00',
  entidadeReferenciaId: 100 + n,
  versao: 0,
  ...extra
})
const TAXONOMIA = [
  { categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário' },
  { categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }
]

const listar = vi.fn<() => Promise<AtivosSemClassificacaoIpc>>()
const classificar = vi.fn()
const taxonomiaListar = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  taxonomiaListar.mockResolvedValue(TAXONOMIA)
  classificar.mockResolvedValue({ sucesso: true, versao: 1 })
  ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { listarAtivosSemClassificacao: listar, classificarComAprendizado: classificar, taxonomiaListar } }
})

describe('FilaAtivosSemClassificacao', () => {
  it('lista os ativos (não as posições) com fontes e quantidade de registros; sem ativos, a seção não aparece', async () => {
    listar.mockResolvedValue({ estado: 'ok', ativos: [ativo(1, { fontes: ['Ativos', 'BTG'], ocorrencias: 5, descricao: 'Fundo Exemplo' })], propostas: [] })
    const { unmount } = render(<FilaAtivosSemClassificacao />)
    const item = await screen.findByTestId('fila-ativo-g1')
    expect(item.textContent).toContain('FUND111')
    expect(item.textContent).toContain('Ativos + BTG')
    expect(item.textContent).toContain('5 registros')
    unmount()
    listar.mockResolvedValue({ estado: 'ok', ativos: [], propostas: [] })
    const { container } = render(<FilaAtivosSemClassificacao />)
    await waitFor(() => expect(listar).toHaveBeenCalledTimes(2))
    expect(container.querySelector('[data-testid="fila-sem-classificacao"]')).toBeNull()
  })

  it('a proposta mostra a evidência e NUNCA é aplicada sozinha; confirmar classifica cada ativo pelo caminho com aprendizado, com a versão lida', async () => {
    const depois: AtivosSemClassificacaoIpc = { estado: 'ok', ativos: [], propostas: [] }
    listar
      .mockResolvedValueOnce({
        estado: 'ok',
        ativos: [ativo(1, { versao: 0 }), ativo(2, { versao: 3 })],
        propostas: [{ categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário', evidencia: 'Outros fundos já classificados com o mesmo tipo informado pelo documento (“Papeis”) estão em Renda Variável / Fundo Imobiliário.', ativos: ['g1', 'g2'] }]
      })
      .mockResolvedValue(depois)
    render(<FilaAtivosSemClassificacao />)
    const proposta = await screen.findByTestId('fila-proposta-0')
    expect(proposta.textContent).toContain('Classificar 2 fundos como Renda Variável / Fundo Imobiliário?')
    expect(proposta.textContent).toContain('Papeis')
    expect(classificar).not.toHaveBeenCalled() // nada aplicado sem a confirmação

    fireEvent.click(screen.getByTestId('fila-proposta-0-confirmar'))
    await waitFor(() => expect(classificar).toHaveBeenCalledTimes(2))
    expect(classificar).toHaveBeenNthCalledWith(1, { entidadeDefinitivaId: 101, versaoEsperada: 0, categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário' })
    expect(classificar).toHaveBeenNthCalledWith(2, { entidadeDefinitivaId: 102, versaoEsperada: 3, categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário' })
  })

  it('falha em um dos ativos é dita, sem fingir sucesso', async () => {
    listar.mockResolvedValue({
      estado: 'ok',
      ativos: [ativo(1), ativo(2)],
      propostas: [{ categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário', evidencia: 'evidência', ativos: ['g1', 'g2'] }]
    })
    classificar.mockResolvedValueOnce({ sucesso: true, versao: 1 }).mockResolvedValueOnce({ sucesso: false, motivo: 'conflito_versao', mensagem: 'x' })
    render(<FilaAtivosSemClassificacao />)
    fireEvent.click(await screen.findByTestId('fila-proposta-0-confirmar'))
    const msg = await screen.findByTestId('fila-proposta-0-resultado')
    expect(msg.textContent).toContain('1 classificados')
    expect(msg.textContent).toContain('1 não puderam ser salvos')
  })

  it('falha de leitura é estado próprio com "tentar de novo", nunca "nenhum ativo sem classificação"', async () => {
    listar.mockResolvedValue({ estado: 'erro', ativos: [], propostas: [] })
    render(<FilaAtivosSemClassificacao />)
    expect((await screen.findByTestId('fila-sem-classificacao-erro')).textContent).toContain('Isso não significa que não haja nenhum')
  })
})
