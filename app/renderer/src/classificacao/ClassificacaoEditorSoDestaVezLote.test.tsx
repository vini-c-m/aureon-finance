// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClassificacaoEditor } from './ClassificacaoEditor'
import type { ClassificacaoIpc } from '../../../application/ipc-contract'

/**  (pós-homologação 2027): "Só desta vez" é a decisão de NÃO generalizar — nenhuma busca nem oferta de lote. Sem a marca, a oferta continua como antes. */
const BASE: ClassificacaoIpc = { tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, instituicao: null, versao: 0, origem: null }

function mockAureon() {
  const buscarEquivalentes = vi.fn().mockResolvedValue({ ids: [2, 3], quantidade: 2, bloqueio: null, santanderForaDoLote: 0, itauForaDoLote: 0 })
  ;(window as unknown as { aureon: unknown }).aureon = {
    classificacao: {
      obter: vi.fn().mockResolvedValue(BASE), corrigir: vi.fn().mockResolvedValue({ sucesso: true, versao: 1, alterado: true, aprendizado: 'criada' }), esquecerRegra: vi.fn(), aplicarSugestao: vi.fn(), recusarSugestao: vi.fn(),
      historico: vi.fn().mockResolvedValue([]), buscarEquivalentes, aplicarEmLote: vi.fn()
    },
    taxonomia: { listar: vi.fn().mockResolvedValue([{ categoria: 'Lazer', subcategoria: 'Assinaturas' }]) }
  }
  return { buscarEquivalentes }
}
async function salvar(user: ReturnType<typeof userEvent.setup>, soDestaVez: boolean) {
  await user.click(screen.getByTestId('classificacao-editar-1'))
  await user.selectOptions(screen.getByTestId('classificacao-campo-1-categoria-acao'), 'definir')
  await user.type(screen.getByTestId('classificacao-campo-1-categoria-valor'), 'Lazer')
  if (soDestaVez) await user.click(screen.getByTestId('classificacao-so-desta-vez-1'))
  await user.click(screen.getByTestId('classificacao-salvar-1'))
}

describe('ClassificacaoEditor — "Só desta vez" não oferece lote', () => {
  it('com "Só desta vez": nenhuma busca de equivalentes e nenhuma oferta', async () => {
    const { buscarEquivalentes } = mockAureon()
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado onLoteAplicado={() => {}} />)
    await salvar(user, true)
    await waitFor(() => expect((window as any).aureon.classificacao.corrigir).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 50))
    expect(buscarEquivalentes).not.toHaveBeenCalled()
    expect(screen.queryByTestId('classificacao-lote-1')).not.toBeInTheDocument()
  })

  it('sem a marca: a busca acontece como antes (a oferta é decidida pela chave do aprendizado no backend)', async () => {
    const { buscarEquivalentes } = mockAureon()
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado onLoteAplicado={() => {}} />)
    await salvar(user, false)
    await waitFor(() => expect(buscarEquivalentes).toHaveBeenCalledWith(1))
  })
})
