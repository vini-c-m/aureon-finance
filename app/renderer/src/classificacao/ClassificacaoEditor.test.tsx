// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClassificacaoEditor } from './ClassificacaoEditor'
import type { ClassificacaoIpc } from '../../../application/ipc-contract'

/**
 * Classificação em lote (correção pós-demo, item 10) — a sugestão de lote
 * SÓ aparece depois de uma correção manual bem-sucedida (`alterado: true`)
 * E quando o pai habilita `onLoteAplicado`. Nunca aplica sozinho: exige
 * clique explícito em "Aplicar".
 */

const VALOR_BASE: ClassificacaoIpc = {
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  instituicao: null,
  versao: 0,
  origem: null
}

function mockAureonClassificacao(overrides?: { quantidadeEquivalentes?: number }) {
  const corrigir = vi.fn().mockResolvedValue({ sucesso: true, versao: 1, alterado: true })
  const buscarEquivalentes = vi.fn().mockResolvedValue({
    ids: overrides?.quantidadeEquivalentes ? Array.from({ length: overrides.quantidadeEquivalentes }, (_, i) => i + 100) : [],
    quantidade: overrides?.quantidadeEquivalentes ?? 0
  })
  const aplicarEmLote = vi.fn().mockResolvedValue({ aplicados: overrides?.quantidadeEquivalentes ?? 0, ignorados: 0, idsAplicados: [] })
  ;(window as unknown as { aureon: unknown }).aureon = {
    classificacao: {
      obter: vi.fn().mockResolvedValue(VALOR_BASE),
      corrigir,
      historico: vi.fn().mockResolvedValue([]),
      buscarEquivalentes,
      aplicarEmLote
    }
  }
  return { corrigir, buscarEquivalentes, aplicarEmLote }
}

beforeEach(() => {
  mockAureonClassificacao()
})

async function salvarCategoria(user: ReturnType<typeof userEvent.setup>, entidadeDefinitivaId: number) {
  await user.click(screen.getByTestId(`classificacao-editar-${entidadeDefinitivaId}`))
  await user.selectOptions(screen.getByTestId(`classificacao-campo-${entidadeDefinitivaId}-categoria-acao`), 'definir')
  await user.type(screen.getByTestId(`classificacao-campo-${entidadeDefinitivaId}-categoria-valor`), 'Transporte')
  await user.click(screen.getByTestId(`classificacao-salvar-${entidadeDefinitivaId}`))
}

describe('ClassificacaoEditor — sugestão de classificação em lote (correção pós-demo)', () => {
  it('depois de salvar, com onLoteAplicado habilitado e equivalentes encontradas, mostra a sugestão de lote com a contagem real', async () => {
    const { buscarEquivalentes } = mockAureonClassificacao({ quantidadeEquivalentes: 3 })
    const user = userEvent.setup()
    render(
      <ClassificacaoEditor entidadeDefinitivaId={1} valor={VALOR_BASE} campos={['categoria']} onAtualizado={() => {}} onLoteAplicado={() => {}} />
    )

    await salvarCategoria(user, 1)

    await waitFor(() => expect(screen.getByTestId('classificacao-lote-1')).toBeInTheDocument())
    expect(screen.getByTestId('classificacao-lote-1')).toHaveTextContent('3 outras movimentações correspondentes')
    expect(buscarEquivalentes).toHaveBeenCalledWith(1)
  })

  it('sem onLoteAplicado (ex.: Patrimônio), nunca busca equivalentes nem mostra sugestão', async () => {
    const { buscarEquivalentes } = mockAureonClassificacao({ quantidadeEquivalentes: 3 })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={VALOR_BASE} campos={['categoria']} onAtualizado={() => {}} />)

    await salvarCategoria(user, 1)

    expect(buscarEquivalentes).not.toHaveBeenCalled()
    expect(screen.queryByTestId('classificacao-lote-1')).not.toBeInTheDocument()
  })

  it('sem nenhuma equivalente (quantidade 0), busca mas não mostra sugestão', async () => {
    mockAureonClassificacao({ quantidadeEquivalentes: 0 })
    const user = userEvent.setup()
    render(
      <ClassificacaoEditor entidadeDefinitivaId={1} valor={VALOR_BASE} campos={['categoria']} onAtualizado={() => {}} onLoteAplicado={() => {}} />
    )

    await salvarCategoria(user, 1)

    await waitFor(() => expect(screen.getByTestId(`classificacao-editar-1`)).toBeInTheDocument())
    expect(screen.queryByTestId('classificacao-lote-1')).not.toBeInTheDocument()
  })

  it('clicar "Aplicar" chama aplicarEmLote com os ids e a MESMA ação salva, e avisa o pai (onLoteAplicado)', async () => {
    const { aplicarEmLote } = mockAureonClassificacao({ quantidadeEquivalentes: 2 })
    const onLoteAplicado = vi.fn()
    const user = userEvent.setup()
    render(
      <ClassificacaoEditor entidadeDefinitivaId={1} valor={VALOR_BASE} campos={['categoria']} onAtualizado={() => {}} onLoteAplicado={onLoteAplicado} />
    )

    await salvarCategoria(user, 1)
    await waitFor(() => expect(screen.getByTestId('classificacao-lote-1')).toBeInTheDocument())
    await user.click(screen.getByTestId('classificacao-lote-aplicar-1'))

    await waitFor(() => expect(onLoteAplicado).toHaveBeenCalled())
    expect(aplicarEmLote).toHaveBeenCalledWith({
      entidadeDefinitivaIds: [100, 101],
      categoria: { acao: 'definir', valor: 'Transporte' }
    })
    expect(screen.queryByTestId('classificacao-lote-1')).not.toBeInTheDocument()
  })

  it('clicar "Não, obrigado" descarta a sugestão sem chamar o backend', async () => {
    const { aplicarEmLote } = mockAureonClassificacao({ quantidadeEquivalentes: 2 })
    const user = userEvent.setup()
    render(
      <ClassificacaoEditor entidadeDefinitivaId={1} valor={VALOR_BASE} campos={['categoria']} onAtualizado={() => {}} onLoteAplicado={() => {}} />
    )

    await salvarCategoria(user, 1)
    await waitFor(() => expect(screen.getByTestId('classificacao-lote-1')).toBeInTheDocument())
    await user.click(screen.getByTestId('classificacao-lote-recusar-1'))

    expect(screen.queryByTestId('classificacao-lote-1')).not.toBeInTheDocument()
    expect(aplicarEmLote).not.toHaveBeenCalled()
  })
})
