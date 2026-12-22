// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClassificacaoEditor } from './ClassificacaoEditor'
import type { ClassificacaoIpc, CorrigirClassificacaoResult } from '../../../application/ipc-contract'

/**
 * S3 — UI do aprendizado conservador de Despesas: "Só desta vez", aviso do que foi aprendido (por enum, nunca por texto), selo
 * "Aprendido da sua decisão anterior" (distinto de "digitada" e de "regra de referência") e "Esquecer regra".
 */
const BASE: ClassificacaoIpc = { tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, instituicao: null, versao: 0, origem: null }

function mockAureon(corrigirResultado: CorrigirClassificacaoResult = { sucesso: true, versao: 1, alterado: true, aprendizado: 'criada' }) {
  const corrigir = vi.fn().mockResolvedValue(corrigirResultado)
  const esquecerRegra = vi.fn().mockResolvedValue({ sucesso: true, desativada: true })
  const listar = vi.fn().mockResolvedValue([{ categoria: 'Lazer', subcategoria: 'Assinaturas' }])
  const aplicarSugestao = vi.fn().mockResolvedValue({ sucesso: true, versao: 1, alterado: true, aprendizado: 'ativada' })
  const recusarSugestao = vi.fn().mockResolvedValue({ sucesso: true, desativada: false })
  ;(window as unknown as { aureon: unknown }).aureon = {
    classificacao: { obter: vi.fn().mockResolvedValue(BASE), corrigir, esquecerRegra, aplicarSugestao, recusarSugestao, historico: vi.fn().mockResolvedValue([]), buscarEquivalentes: vi.fn().mockResolvedValue({ ids: [], quantidade: 0 }), aplicarEmLote: vi.fn() },
    taxonomia: { listar }
  }
  return { corrigir, esquecerRegra, listar, aplicarSugestao, recusarSugestao }
}

async function preencher(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('classificacao-editar-1'))
  await user.selectOptions(screen.getByTestId('classificacao-campo-1-categoria-acao'), 'definir')
  await user.type(screen.getByTestId('classificacao-campo-1-categoria-valor'), 'Lazer')
}

const SUGESTAO = { categoria: 'Alimentação', subcategoria: 'Mercado', tipoEconomico: null, nivel: 'N2' as const }

describe('ClassificacaoEditor — sugestão de regra candidata (S5)', () => {
  it('mostra "Parece com algo que você classificou antes como X / Y" com as 3 ações, sem bloquear "Editar"', () => {
    mockAureon()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, sugestaoAprendida: SUGESTAO }} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    expect(screen.getByTestId('classificacao-sugestao-1')).toHaveTextContent('Parece com algo que você classificou antes como Alimentação / Mercado.')
    expect(screen.getByTestId('classificacao-sugestao-aplicar-1')).toHaveTextContent('Aplicar e lembrar')
    expect(screen.getByTestId('classificacao-sugestao-so-desta-vez-1')).toHaveTextContent('Só desta vez')
    expect(screen.getByTestId('classificacao-sugestao-recusar-1')).toHaveTextContent('Não aplicar')
    expect(screen.getByTestId('classificacao-editar-1')).toBeEnabled() // o uso normal segue livre
  })

  it('sem sugestão (ou sem a prop aprendizado) nada aparece', () => {
    mockAureon()
    const { rerender } = render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    expect(screen.queryByTestId('classificacao-sugestao-1')).not.toBeInTheDocument()
    rerender(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, sugestaoAprendida: SUGESTAO }} campos={['categoria']} onAtualizado={() => {}} />)
    expect(screen.queryByTestId('classificacao-sugestao-1')).not.toBeInTheDocument()
  })

  it('"Aplicar e lembrar" envia só id/versão (o alvo vem do backend), atualiza a linha e avisa a ativação', async () => {
    const { aplicarSugestao } = mockAureon()
    const atualizar = vi.fn()
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, sugestaoAprendida: SUGESTAO }} campos={['categoria']} onAtualizado={atualizar} aprendizado />)
    await user.click(screen.getByTestId('classificacao-sugestao-aplicar-1'))
    expect(aplicarSugestao).toHaveBeenCalledWith({ entidadeDefinitivaId: 1, versaoEsperada: 0, soDestaVez: false })
    expect(atualizar).toHaveBeenCalledWith(expect.objectContaining({ categoria: 'Alimentação', subcategoria: 'Mercado', versao: 1, origem: 'manual', sugestaoAprendida: null }))
    // Texto novo para 'ativada' (antes: 'Regra ativada')
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('lembrará desta escolha'))
  })

  it('"Só desta vez" na sugestão envia soDestaVez e avisa que nada foi aprendido', async () => {
    const { aplicarSugestao } = mockAureon()
    aplicarSugestao.mockResolvedValue({ sucesso: true, versao: 1, alterado: true, aprendizado: 'so-desta-vez' })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, sugestaoAprendida: SUGESTAO }} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await user.click(screen.getByTestId('classificacao-sugestao-so-desta-vez-1'))
    expect(aplicarSugestao).toHaveBeenCalledWith({ entidadeDefinitivaId: 1, versaoEsperada: 0, soDestaVez: true })
    // Antes 'Corrigido só desta vez…'
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('somente para esta movimentação'))
  })

  it('"Não aplicar" chama recusar, não classifica e remove a sugestão da linha', async () => {
    const { recusarSugestao, aplicarSugestao } = mockAureon()
    const atualizar = vi.fn()
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, sugestaoAprendida: SUGESTAO }} campos={['categoria']} onAtualizado={atualizar} aprendizado />)
    await user.click(screen.getByTestId('classificacao-sugestao-recusar-1'))
    expect(recusarSugestao).toHaveBeenCalledWith(1)
    expect(aplicarSugestao).not.toHaveBeenCalled()
    expect(atualizar).toHaveBeenCalledWith(expect.objectContaining({ categoria: null, sugestaoAprendida: null }))
  })

  it('sugestão indisponível (falha do backend) mostra a mensagem e não altera a linha', async () => {
    const { aplicarSugestao } = mockAureon()
    aplicarSugestao.mockResolvedValue({ sucesso: false, motivo: 'invalido', mensagem: 'Esta sugestão não está mais disponível.' })
    const atualizar = vi.fn()
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, sugestaoAprendida: SUGESTAO }} campos={['categoria']} onAtualizado={atualizar} aprendizado />)
    await user.click(screen.getByTestId('classificacao-sugestao-aplicar-1'))
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('não está mais disponível'))
    expect(atualizar).not.toHaveBeenCalled()
  })
})

describe('ClassificacaoEditor — aprendizado (S3)', () => {
  it('sem a prop `aprendizado` (ex.: Patrimônio) não mostra "Só desta vez" nem envia a flag', async () => {
    const { corrigir, listar } = mockAureon()
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} />)
    await preencher(user)
    expect(screen.queryByTestId('classificacao-so-desta-vez-1')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    expect(corrigir.mock.calls[0]![0]).not.toHaveProperty('soDestaVez')
    expect(listar).not.toHaveBeenCalled()
  })

  it('com `aprendizado`, "Só desta vez" é opt-in e vai no payload só quando marcado', async () => {
    const { corrigir } = mockAureon({ sucesso: true, versao: 1, alterado: true, aprendizado: 'so-desta-vez' })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    expect(screen.getByTestId('classificacao-so-desta-vez-1')).not.toBeChecked()
    await user.click(screen.getByTestId('classificacao-so-desta-vez-1'))
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    expect(corrigir).toHaveBeenCalledWith(expect.objectContaining({ soDestaVez: true }))
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('somente para esta movimentação'))
  })

  it('sem marcar, não envia a flag e avisa o que o Aureon aprendeu', async () => {
    const { corrigir } = mockAureon()
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    expect(corrigir.mock.calls[0]![0]).not.toHaveProperty('soDestaVez')
    // Antes 'O Aureon aprendeu com esta correção…'
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('lembrará desta escolha'))
  })

  it('contradição de regra aplicada avisa que a regra deixou de ser aplicada', async () => {
    mockAureon({ sucesso: true, versao: 1, alterado: true, aprendizado: 'suspensa-contradicao' })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('contradiz a regra aprendida'))
  })

  it.each([
    ['candidata', 'precisa de mais uma decisão compatível'],
    ['ativada', 'lembrará desta escolha']
  ] as const)('N2 de Receitas: resultado "%s" mostra o aviso correspondente (nunca "lembrará" para candidata)', async (resultado, texto) => {
    mockAureon({ sucesso: true, versao: 1, alterado: true, aprendizado: resultado })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent(texto))
    if (resultado === 'candidata') expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).not.toHaveTextContent('lembrará')
  })

  it('candidata suspensa por decisões divergentes não fala em "regra aprendida contradita"', async () => {
    mockAureon({ sucesso: true, versao: 1, alterado: true, aprendizado: 'candidata-suspensa' })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    const aviso = await screen.findByTestId('classificacao-aprendizado-aviso-1')
    expect(aviso).toHaveTextContent('Classificação salva, mas não memorizada: as decisões para este padrão foram diferentes.')
    expect(aviso).not.toHaveTextContent('contradiz')
  })

  // Antes, 'nenhum' era silencioso mesmo com a classificação alterada; agora diz que valeu só para esta movimentação. Sem alteração, segue sem aviso.
  it('"nenhum" com alteração diz que vale só para esta movimentação; sem alteração não mostra aviso', async () => {
    mockAureon({ sucesso: true, versao: 1, alterado: true, aprendizado: 'nenhum' })
    const user = userEvent.setup()
    const { unmount } = render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('somente para esta movimentação'))
    expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).not.toHaveTextContent('lembrará')
    unmount()
    mockAureon({ sucesso: true, versao: 1, alterado: false, aprendizado: 'nenhum' })
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    await waitFor(() => expect(screen.getByTestId('classificacao-editar-1')).toBeInTheDocument())
    expect(screen.queryByTestId('classificacao-aprendizado-aviso-1')).not.toBeInTheDocument()
  })

  it.each([
    ['nao-memorizada-conflito', 'há decisões suas diferentes'],
    ['nao-memorizada-esquecida', 'você pediu para o Aureon esquecer']
  ] as const)('"%s" não fala em lembrar e oferece "Voltar a lembrar esta escolha", que envia só o pedido explícito', async (resultado, texto) => {
    const { corrigir } = mockAureon({ sucesso: true, versao: 4, alterado: true, aprendizado: resultado })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    const aviso = await screen.findByTestId('classificacao-aprendizado-aviso-1')
    expect(aviso).toHaveTextContent(`Classificação salva, mas não memorizada`)
    expect(aviso).toHaveTextContent(texto)
    expect(aviso).not.toHaveTextContent('lembrará')
    corrigir.mockResolvedValueOnce({ sucesso: true, versao: 4, alterado: false, aprendizado: 'reaprendida' })
    await user.click(screen.getByTestId('classificacao-voltar-a-lembrar-1'))
    expect(corrigir).toHaveBeenLastCalledWith({ entidadeDefinitivaId: 1, versaoEsperada: 4, confirmarReaprendizado: true })
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('voltou a lembrar, agora com esta escolha'))
    expect(screen.queryByTestId('classificacao-voltar-a-lembrar-1')).not.toBeInTheDocument()
  })

  it('"Voltar a lembrar" recusado mostra a recusa e não anuncia aprendizado', async () => {
    const { corrigir } = mockAureon({ sucesso: true, versao: 2, alterado: true, aprendizado: 'nao-memorizada-esquecida' })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    corrigir.mockResolvedValueOnce({ sucesso: false, motivo: 'conflito_versao', mensagem: 'Esta movimentação mudou desde que você a abriu.' })
    await user.click(await screen.findByTestId('classificacao-voltar-a-lembrar-1'))
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('mudou desde que você a abriu'))
    expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).not.toHaveTextContent('lembrar')
  })

  it.each([
    ['registrada-protegida', 'regra financeira protegida'],
    ['nao-memorizada-restricao', 'não pôde ser memorizada'],
    ['reaprendida', 'voltou a lembrar']
  ] as const)('"%s" mostra o texto do estado real, sem botão de reaprender', async (resultado, texto) => {
    mockAureon({ sucesso: true, versao: 1, alterado: true, aprendizado: resultado })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={['categoria']} onAtualizado={() => {}} aprendizado />)
    await preencher(user)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent(texto))
    expect(screen.queryByTestId('classificacao-voltar-a-lembrar-1')).not.toBeInTheDocument()
  })

  it('selo "Aprendido da sua decisão anterior" + "Esquecer regra" só com regra ativa; digitada/referência não ganham o selo', async () => {
    const { esquecerRegra } = mockAureon()
    const atualizar = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, origem: 'manual', aprendidaDeDecisaoAnterior: true, regraAprendidaAtiva: true }} campos={['categoria']} onAtualizado={atualizar} aprendizado />)
    expect(screen.getByTestId('classificacao-origem-aprendida-1')).toHaveTextContent('Aprendido da sua decisão anterior')
    expect(screen.queryByTestId('classificacao-origem-regra-1')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('classificacao-esquecer-regra-1'))
    expect(esquecerRegra).toHaveBeenCalledWith(1)
    expect(atualizar).toHaveBeenCalledWith(expect.objectContaining({ regraAprendidaAtiva: false }))
    await waitFor(() => expect(screen.getByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('Regra esquecida'))

    // Regra já desativada: o selo permanece (a origem é verdadeira), mas não há mais o que esquecer.
    rerender(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, origem: 'manual', aprendidaDeDecisaoAnterior: true, regraAprendidaAtiva: false }} campos={['categoria']} onAtualizado={atualizar} aprendizado />)
    expect(screen.getByTestId('classificacao-origem-aprendida-1')).toBeInTheDocument()
    expect(screen.queryByTestId('classificacao-esquecer-regra-1')).not.toBeInTheDocument()

    // Regra de referência (origem 'regra') mantém o selo antigo; digitada não ganha selo algum.
    rerender(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, origem: 'regra' }} campos={['categoria']} onAtualizado={atualizar} aprendizado />)
    expect(screen.getByTestId('classificacao-origem-regra-1')).toBeInTheDocument()
    expect(screen.queryByTestId('classificacao-origem-aprendida-1')).not.toBeInTheDocument()
    rerender(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, origem: 'manual' }} campos={['categoria']} onAtualizado={atualizar} aprendizado />)
    expect(screen.queryByTestId('classificacao-origem-regra-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('classificacao-origem-aprendida-1')).not.toBeInTheDocument()
  })
})
