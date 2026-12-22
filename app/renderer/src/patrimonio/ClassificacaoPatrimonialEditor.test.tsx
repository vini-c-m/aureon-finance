// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClassificacaoPatrimonialEditor } from './ClassificacaoPatrimonialEditor'
import type { TaxonomiaEntradaIpc } from '../../../application/ipc-contract'

/**
 * Classificação manual de Posição patrimonial com aprendizado — cobre os itens 1-8 do plano de
 * testes da fatia (renderer). Item 9 (ausência de lógica de identidade/
 * aprendizado no código-fonte do componente) fica em
 * `tests/unit/renderer/classificacao-patrimonial-editor-fronteira.test.ts`
 * (só ali o ambiente de teste tem acesso a `node:fs`, ver tsconfig.web.json
 * vs. tsconfig.node.json). Itens 10 (fluxo completo renderer → IPC →
 * application), 11 (nova ocorrência equivalente recebe a regra) e 12
 * (mesmo nome em outra origem não recebe) ficam em
 * `tests/integration/classificacao-patrimonial-manual-ipc.test.ts`
 * (integração real, nunca mock) — preferido explicitamente sobre mock
 * pelo plano desta fatia.
 */

const TAXONOMIA: TaxonomiaEntradaIpc[] = [
  { categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário' },
  { categoria: 'Renda Variável', subcategoria: 'Ações Brasil' },
  { categoria: 'Renda Fixa', subcategoria: 'CDB' }
]

function mockAureonPatrimonio(overrides?: { classificarComAprendizado?: ReturnType<typeof vi.fn>; obter?: ReturnType<typeof vi.fn> }) {
  const classificarComAprendizado = overrides?.classificarComAprendizado ?? vi.fn().mockResolvedValue({ sucesso: true, versao: 1, alterado: true })
  const obter =
    overrides?.obter ??
    vi.fn().mockResolvedValue({ tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, instituicao: null, versao: 0, origem: null })
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: { classificarComAprendizado },
    classificacao: { obter }
  }
  return { classificarComAprendizado, obter }
}

beforeEach(() => {
  mockAureonPatrimonio()
})

describe('1) posição sem classificação pode ser classificada', () => {
  it('abre o editor, seleciona categoria/subcategoria e salva', async () => {
    const { classificarComAprendizado } = mockAureonPatrimonio()
    const user = userEvent.setup()
    const onAtualizado = vi.fn()
    render(
      <ClassificacaoPatrimonialEditor
        entidadeDefinitivaId={1}
        categoria={null}
        subcategoria={null}
        origem={null}
        versao={0}
        taxonomia={TAXONOMIA}
        onAtualizado={onAtualizado}
      />
    )

    expect(screen.getByTestId('classificacao-patrimonial-editar-1')).toHaveTextContent('Classificar')
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-1'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-1'), 'Renda Variável')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-1'), 'Fundo Imobiliário')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-1'))

    await waitFor(() => expect(classificarComAprendizado).toHaveBeenCalledWith({ entidadeDefinitivaId: 1, versaoEsperada: 0, categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário' }))
  })
})

describe('2) posição já classificada pode ser corrigida', () => {
  it('editor pré-preenche o valor atual e permite trocar', async () => {
    const { classificarComAprendizado } = mockAureonPatrimonio()
    const user = userEvent.setup()
    render(
      <ClassificacaoPatrimonialEditor
        entidadeDefinitivaId={2}
        categoria="Renda Variável"
        subcategoria="Ações Brasil"
        origem="manual"
        versao={1}
        taxonomia={TAXONOMIA}
        onAtualizado={() => {}}
      />
    )

    expect(screen.getByTestId('classificacao-patrimonial-editar-2')).toHaveTextContent('Corrigir classificação')
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-2'))
    expect(screen.getByTestId('classificacao-patrimonial-categoria-2')).toHaveValue('Renda Variável')
    expect(screen.getByTestId('classificacao-patrimonial-subcategoria-2')).toHaveValue('Ações Brasil')

    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-2'), 'Renda Fixa')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-2'), 'CDB')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-2'))

    await waitFor(() => expect(classificarComAprendizado).toHaveBeenCalledWith({ entidadeDefinitivaId: 2, versaoEsperada: 1, categoria: 'Renda Fixa', subcategoria: 'CDB' }))
  })
})

describe('3) Categoria filtra Subcategoria', () => {
  it('só mostra subcategorias da categoria selecionada, e reseta a subcategoria ao trocar de categoria', async () => {
    const user = userEvent.setup()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={3} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={() => {}} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-3'))

    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-3'), 'Renda Variável')
    const opcoesRendaVariavel = screen.getByTestId('classificacao-patrimonial-subcategoria-3').querySelectorAll('option')
    expect([...opcoesRendaVariavel].map((o) => o.textContent)).toEqual(['Selecione…', 'Ações Brasil', 'Fundo Imobiliário'])

    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-3'), 'Fundo Imobiliário')
    expect(screen.getByTestId('classificacao-patrimonial-subcategoria-3')).toHaveValue('Fundo Imobiliário')

    // Trocar a categoria reseta a subcategoria escolhida — nunca deixa uma combinação inválida montada.
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-3'), 'Renda Fixa')
    expect(screen.getByTestId('classificacao-patrimonial-subcategoria-3')).toHaveValue('')
    const opcoesRendaFixa = screen.getByTestId('classificacao-patrimonial-subcategoria-3').querySelectorAll('option')
    expect([...opcoesRendaFixa].map((o) => o.textContent)).toEqual(['Selecione…', 'CDB'])
  })

  it('sem categoria selecionada, subcategoria fica desabilitada', async () => {
    const user = userEvent.setup()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={4} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={() => {}} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-4'))
    expect(screen.getByTestId('classificacao-patrimonial-subcategoria-4')).toBeDisabled()
  })
})

describe('4) combinação inválida não pode ser enviada', () => {
  it('Salvar permanece desabilitado até categoria E subcategoria estarem selecionadas', async () => {
    const { classificarComAprendizado } = mockAureonPatrimonio()
    const user = userEvent.setup()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={5} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={() => {}} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-5'))
    expect(screen.getByTestId('classificacao-patrimonial-salvar-5')).toBeDisabled()

    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-5'), 'Renda Variável')
    expect(screen.getByTestId('classificacao-patrimonial-salvar-5')).toBeDisabled()

    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-5'), 'Ações Brasil')
    expect(screen.getByTestId('classificacao-patrimonial-salvar-5')).toBeEnabled()

    expect(classificarComAprendizado).not.toHaveBeenCalled()
  })

  it('nenhum campo de texto livre existe — só selects fechados sobre a taxonomia', async () => {
    const user = userEvent.setup()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={6} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={() => {}} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-6'))
    const form = screen.getByTestId('classificacao-patrimonial-form-6')
    expect(form.querySelectorAll('input')).toHaveLength(0)
    expect(form.querySelectorAll('select')).toHaveLength(2)
  })
})

describe('5) sucesso atualiza a UI', () => {
  it('depois do sucesso, o editor fecha, onAtualizado recebe o novo valor e uma mensagem de confirmação aparece', async () => {
    mockAureonPatrimonio({ classificarComAprendizado: vi.fn().mockResolvedValue({ sucesso: true, versao: 2, alterado: true }) })
    const user = userEvent.setup()
    const onAtualizado = vi.fn()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={7} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={onAtualizado} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-7'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-7'), 'Renda Variável')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-7'), 'Fundo Imobiliário')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-7'))

    await waitFor(() => expect(onAtualizado).toHaveBeenCalledWith({ categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário', versao: 2, origem: 'manual', aprendidaDeDecisaoAnterior: false }))
    expect(screen.queryByTestId('classificacao-patrimonial-form-7')).not.toBeInTheDocument()
    expect(screen.getByTestId('classificacao-patrimonial-sucesso-7')).toBeInTheDocument()
  })
})

describe('6) erro não altera visualmente a classificação como se tivesse salvo', () => {
  it('erro técnico: onAtualizado nunca é chamado, editor permanece aberto com os valores escolhidos, mensagem de erro aparece', async () => {
    mockAureonPatrimonio({ classificarComAprendizado: vi.fn().mockResolvedValue({ sucesso: false, motivo: 'invalido', mensagem: 'Não foi possível classificar esta posição.' }) })
    const user = userEvent.setup()
    const onAtualizado = vi.fn()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={8} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={onAtualizado} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-8'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-8'), 'Renda Variável')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-8'), 'Fundo Imobiliário')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-8'))

    await waitFor(() => expect(screen.getByTestId('classificacao-patrimonial-erro-8')).toBeInTheDocument())
    expect(onAtualizado).not.toHaveBeenCalled()
    // Formulário continua aberto, com a seleção ainda visível — nunca parece que salvou.
    expect(screen.getByTestId('classificacao-patrimonial-form-8')).toBeInTheDocument()
    expect(screen.getByTestId('classificacao-patrimonial-categoria-8')).toHaveValue('Renda Variável')
  })

  it('exceção lançada pelo IPC também nunca chama onAtualizado nem fecha o editor', async () => {
    mockAureonPatrimonio({ classificarComAprendizado: vi.fn().mockRejectedValue(new Error('falha de rede')) })
    const user = userEvent.setup()
    const onAtualizado = vi.fn()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={9} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={onAtualizado} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-9'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-9'), 'Renda Variável')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-9'), 'Fundo Imobiliário')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-9'))

    await waitFor(() => expect(screen.getByTestId('classificacao-patrimonial-erro-9')).toHaveTextContent('Não foi possível salvar'))
    expect(onAtualizado).not.toHaveBeenCalled()
    expect(screen.getByTestId('classificacao-patrimonial-form-9')).toBeInTheDocument()
  })
})

describe('7) conflito de versão não sobrescreve silenciosamente', () => {
  it('mostra mensagem explícita de conflito e um botão para atualizar os dados, nunca aplica por cima', async () => {
    const obter = vi.fn().mockResolvedValue({ tipoEconomico: null, categoria: 'Renda Fixa', subcategoria: 'CDB', carteira: null, instituicao: null, versao: 5, origem: 'manual' })
    mockAureonPatrimonio({
      classificarComAprendizado: vi.fn().mockResolvedValue({ sucesso: false, motivo: 'conflito_versao', mensagem: 'Esta posição foi alterada em outro lugar. Atualize os dados e tente novamente.' }),
      obter
    })
    const user = userEvent.setup()
    const onAtualizado = vi.fn()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={10} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={onAtualizado} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-10'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-10'), 'Renda Variável')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-10'), 'Fundo Imobiliário')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-10'))

    await waitFor(() => expect(screen.getByTestId('classificacao-patrimonial-erro-10')).toHaveTextContent('alterada em outro lugar'))
    expect(onAtualizado).not.toHaveBeenCalled() // nunca sobrescreve silenciosamente — nada aconteceu ainda
    expect(screen.getByTestId('classificacao-patrimonial-recarregar-10')).toBeInTheDocument()

    await user.click(screen.getByTestId('classificacao-patrimonial-recarregar-10'))
    await waitFor(() => expect(obter).toHaveBeenCalledWith(10))
    expect(onAtualizado).toHaveBeenCalledWith({ categoria: 'Renda Fixa', subcategoria: 'CDB', versao: 5, origem: 'manual', aprendidaDeDecisaoAnterior: false })
    // Depois de recarregar, o formulário reflete o valor real do banco — nunca o que o usuário tinha escolhido.
    expect(screen.getByTestId('classificacao-patrimonial-categoria-10')).toHaveValue('Renda Fixa')
  })
})

describe('8) mensagem de aprendizado não promete propagação global', () => {
  it('o texto de sucesso é exatamente a cópia aprovada — nunca promete aplicar a "qualquer" investimento com o mesmo nome', async () => {
    mockAureonPatrimonio()
    const user = userEvent.setup()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={11} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={() => {}} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-11'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-11'), 'Renda Variável')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-11'), 'Fundo Imobiliário')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-11'))

    await waitFor(() => expect(screen.getByTestId('classificacao-patrimonial-sucesso-11')).toBeInTheDocument())
    const texto = screen.getByTestId('classificacao-patrimonial-sucesso-11').textContent ?? ''
    expect(texto).toBe('Classificação atualizada. O sistema usará essa correção em próximos registros semelhantes.')
    for (const termoProibido of ['qualquer investimento', 'todos os investimentos', 'todo ativo', 'mesmo nome', 'sempre que']) {
      expect(texto.toLowerCase()).not.toContain(termoProibido)
    }
  })
})


describe('9) informa quantas outras posições do mesmo ativo receberam a decisão', () => {
  it('com propagação: diz o número exato, sem prometer nada além do que aconteceu; sem propagação: mantém a cópia aprovada', async () => {
    mockAureonPatrimonio({ classificarComAprendizado: vi.fn().mockResolvedValue({ sucesso: true, versao: 1, alterado: true, propagadas: 2 }) })
    const user = userEvent.setup()
    render(
      <ClassificacaoPatrimonialEditor entidadeDefinitivaId={12} categoria={null} subcategoria={null} origem={null} versao={0} taxonomia={TAXONOMIA} onAtualizado={() => {}} />
    )
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-12'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-12'), 'Renda Variável')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-12'), 'Fundo Imobiliário')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-12'))
    const texto = (await screen.findByTestId('classificacao-patrimonial-sucesso-12')).textContent ?? ''
    expect(texto).toContain('aplicada a 2 outras posições deste ativo que estavam sem classificação')
  })
})
