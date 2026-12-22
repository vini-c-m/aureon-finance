// @vitest-environment jsdom
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClassificacaoEditor } from './ClassificacaoEditor'
import type { ClassificacaoIpc, CorrigirClassificacaoResult } from '../../../application/ipc-contract'

const BASE: ClassificacaoIpc = { tipoEconomico: 'Despesa', categoria: 'Lazer', subcategoria: 'Assinaturas', carteira: null, instituicao: null, versao: 3, origem: 'manual' }
const CAMPOS = ['tipoEconomico', 'categoria', 'subcategoria'] as const
const id = (campo: string, acao = 'valor') => `classificacao-campo-1-${campo}-${acao}`

function preparar(valor = BASE, lote = false) {
  const corrigir = vi.fn().mockResolvedValue({ sucesso: true, versao: 4, alterado: true, aprendizado: 'nenhum' })
  const obter = vi.fn().mockResolvedValue({ ...valor, categoria: 'Atualizada', versao: 8 })
  const buscarEquivalentes = vi.fn().mockResolvedValue({ ids: [2], quantidade: 1 })
  const aplicarEmLote = vi.fn().mockResolvedValue({ aplicados: 1, ignorados: 0, idsAplicados: [2] })
  const atualizar = vi.fn()
  ;(window as unknown as { aureon: unknown }).aureon = {
    classificacao: { corrigir, obter, buscarEquivalentes, aplicarEmLote },
    taxonomia: { listar: vi.fn().mockResolvedValue([{ categoria: 'Lazer', subcategoria: 'Assinaturas' }]) }
  }
  function Tela() {
    const [atual, setAtual] = useState(valor)
    return <ClassificacaoEditor entidadeDefinitivaId={1} valor={atual} campos={CAMPOS} aprendizado simplificado
      onAtualizado={(novo) => { atualizar(novo); setAtual(novo) }} onLoteAplicado={lote ? vi.fn() : undefined} />
  }
  render(<Tela />)
  const user = userEvent.setup()
  const abrir = () => user.click(screen.getByTestId('classificacao-editar-1'))
  const salvar = () => user.click(screen.getByTestId('classificacao-salvar-1'))
  const preencher = async (campo: string, texto: string) => { await user.clear(screen.getByTestId(id(campo))); if (texto) await user.type(screen.getByTestId(id(campo)), texto) }
  return { user, abrir, salvar, preencher, corrigir, obter, atualizar, buscarEquivalentes, aplicarEmLote }
}

describe('Edição direta de Despesas', () => {
  it.each([BASE, { ...BASE, categoria: null, subcategoria: null, tipoEconomico: null }])('preserva campos existentes ou vazios sem escrita, aprendizado ou operação técnica', async (valor) => {
    const t = preparar(valor)
    await t.abrir()
    expect(screen.queryByTestId('classificacao-campo-1-categoria-acao')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Categoria')).toHaveValue(valor.categoria ?? '')
    await t.user.click(screen.getByTestId('classificacao-so-desta-vez-1'))
    await t.salvar()
    expect(t.corrigir).not.toHaveBeenCalled()
    expect(t.atualizar).not.toHaveBeenCalled()
  })

  it.each([BASE, { ...BASE, categoria: null, subcategoria: null }])('aceita categoria/subcategoria livres; omite tipo inalterado e mantém aprendizado padrão', async (valor) => {
    const t = preparar(valor)
    await t.abrir()
    await t.preencher('categoria', 'Categoria livre inédita')
    await t.preencher('subcategoria', 'Subcategoria livre inédita')
    await t.salvar()
    expect(t.corrigir).toHaveBeenCalledExactlyOnceWith({ entidadeDefinitivaId: 1, versaoEsperada: 3,
      categoria: { acao: 'definir', valor: 'Categoria livre inédita' }, subcategoria: { acao: 'definir', valor: 'Subcategoria livre inédita' } })
    await t.abrir()
    expect(screen.getByLabelText('Categoria')).toHaveValue('Categoria livre inédita')
  })

  it.each(['tipoEconomico', 'subcategoria'] as const)('remove somente %s por intenção explícita e envia Só desta vez', async (campo) => {
    const t = preparar()
    await t.abrir()
    await t.user.click(screen.getByTestId(id(campo, 'remover')))
    expect(screen.getByRole('status')).toHaveTextContent('será removida ao salvar')
    expect(screen.getByTestId(id(campo))).toBeDisabled()
    await t.user.click(screen.getByTestId('classificacao-so-desta-vez-1'))
    await t.salvar()
    expect(t.corrigir).toHaveBeenCalledExactlyOnceWith({ entidadeDefinitivaId: 1, versaoEsperada: 3, soDestaVez: true, [campo]: { acao: 'limpar' } })
    expect(t.atualizar).toHaveBeenCalledWith({ ...BASE, [campo]: null, versao: 4, origem: 'manual', aprendidaDeDecisaoAnterior: false, regraAprendidaAtiva: false })
  })

  it('orienta rejeição de categoria com subcategoria e só limpa ambas após intenção explícita', async () => {
    const t = preparar()
    t.corrigir.mockResolvedValueOnce({ sucesso: false, motivo: 'invalido', mensagem: 'Não foi possível salvar esta correção.' })
    await t.abrir()
    await t.user.click(screen.getByTestId(id('categoria', 'remover')))
    expect(screen.getByRole('note')).toHaveTextContent('remova também a classificação da subcategoria')
    await t.salvar()
    expect(t.corrigir).toHaveBeenCalledExactlyOnceWith({ entidadeDefinitivaId: 1, versaoEsperada: 3, categoria: { acao: 'limpar' } })
    expect(t.atualizar).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('remova também a classificação da subcategoria')
    expect(screen.getByLabelText('Subcategoria')).toHaveValue('Assinaturas')
    await t.user.click(screen.getByTestId(id('subcategoria', 'remover')))
    await t.salvar()
    expect(t.corrigir.mock.calls[1]![0]).toEqual({ entidadeDefinitivaId: 1, versaoEsperada: 3, categoria: { acao: 'limpar' }, subcategoria: { acao: 'limpar' } })
    expect(t.atualizar).toHaveBeenCalledWith(expect.objectContaining({ categoria: null, subcategoria: null }))
  })

  it('remove apenas a categoria quando não há subcategoria', async () => {
    const t = preparar({ ...BASE, subcategoria: null })
    await t.abrir()
    await t.user.click(screen.getByTestId(id('categoria', 'remover')))
    await t.salvar()
    expect(t.corrigir).toHaveBeenCalledExactlyOnceWith({ entidadeDefinitivaId: 1, versaoEsperada: 3, categoria: { acao: 'limpar' } })
  })

  it('desfazer remoção e retornar ao texto original preservam; limpar texto não remove implicitamente', async () => {
    const t = preparar()
    await t.abrir()
    await t.user.click(screen.getByTestId(id('categoria', 'remover')))
    await t.user.click(screen.getByRole('button', { name: 'Desfazer remoção: Categoria' }))
    await t.preencher('categoria', 'Outra')
    await t.preencher('categoria', 'Lazer')
    await t.salvar()
    expect(t.corrigir).not.toHaveBeenCalled()
    await t.abrir()
    await t.preencher('categoria', '')
    await t.salvar()
    expect(t.corrigir).not.toHaveBeenCalled()
    expect(screen.getByTestId('classificacao-erro-1')).toHaveTextContent('Remover classificação')
    expect(screen.getByLabelText('Categoria')).toHaveAttribute('aria-invalid', 'true')
    await t.user.selectOptions(screen.getByLabelText('Tipo de movimentação'), '')
    await t.salvar()
    expect(t.corrigir).not.toHaveBeenCalled()
  })

  it('define tipo explicitamente e preserva categorias; cancelamento/reabertura descartam intenções sem IPC', async () => {
    const t = preparar()
    await t.abrir()
    await t.user.click(screen.getByTestId(id('categoria', 'remover')))
    await t.user.click(screen.getByTestId('classificacao-so-desta-vez-1'))
    await t.user.click(screen.getByTestId('classificacao-cancelar-1'))
    expect(t.corrigir).not.toHaveBeenCalled()
    await t.abrir()
    expect(screen.getByLabelText('Categoria')).toHaveValue('Lazer')
    expect(screen.getByTestId('classificacao-so-desta-vez-1')).not.toBeChecked()
    await t.user.selectOptions(screen.getByLabelText('Tipo de movimentação'), 'Receita')
    await t.salvar()
    expect(t.corrigir).toHaveBeenCalledExactlyOnceWith({ entidadeDefinitivaId: 1, versaoEsperada: 3, tipoEconomico: { acao: 'definir', valor: 'Receita' } })
  })

  it('desfazer remoção restaura também um texto editado ainda não salvo', async () => {
    const t = preparar()
    await t.abrir()
    await t.preencher('categoria', 'Rascunho livre')
    await t.user.click(screen.getByTestId(id('categoria', 'remover')))
    await t.user.click(screen.getByRole('button', { name: 'Desfazer remoção: Categoria' }))
    expect(screen.getByLabelText('Categoria')).toHaveValue('Rascunho livre')
    await t.salvar()
    expect(t.corrigir).toHaveBeenCalledExactlyOnceWith({ entidadeDefinitivaId: 1, versaoEsperada: 3, categoria: { acao: 'definir', valor: 'Rascunho livre' } })
  })

  it.each(['conflito', 'falha'])('%s mantém texto, remoção e aprendizado no retry sem atualizar dados', async (modo) => {
    const t = preparar()
    if (modo === 'falha') t.corrigir.mockRejectedValueOnce(new Error('Falha sintética'))
    else t.corrigir.mockResolvedValueOnce({ sucesso: false, motivo: 'conflito_versao', mensagem: 'Recarregue e tente novamente.' })
    await t.abrir()
    await t.preencher('categoria', 'Livre')
    await t.user.click(screen.getByTestId(id('subcategoria', 'remover')))
    await t.user.click(screen.getByTestId('classificacao-so-desta-vez-1'))
    await t.salvar()
    expect(await screen.findByTestId('classificacao-erro-1')).toBeVisible()
    expect(t.atualizar).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Categoria')).toHaveValue('Livre')
    expect(screen.getByLabelText('Subcategoria')).toBeDisabled()
    expect(screen.getByTestId('classificacao-so-desta-vez-1')).toBeChecked()
    await t.salvar()
    expect(t.corrigir.mock.calls[1]).toEqual(t.corrigir.mock.calls[0])
  })

  it('falha de recarga mantém rascunho; recarga explícita bem-sucedida reseta intenção e versão', async () => {
    const t = preparar()
    t.corrigir.mockResolvedValueOnce({ sucesso: false, motivo: 'conflito_versao', mensagem: 'Conflito' })
    t.obter.mockRejectedValueOnce(new Error('Falha de leitura'))
    await t.abrir()
    await t.preencher('categoria', 'Rascunho')
    await t.user.click(screen.getByTestId('classificacao-so-desta-vez-1'))
    await t.salvar()
    await t.user.click(screen.getByRole('button', { name: 'Recarregar e descartar edição' }))
    expect(screen.getByLabelText('Categoria')).toHaveValue('Rascunho')
    expect(screen.getByTestId('classificacao-so-desta-vez-1')).toBeChecked()
    await t.user.click(screen.getByRole('button', { name: 'Recarregar e descartar edição' }))
    await waitFor(() => expect(screen.getByLabelText('Categoria')).toHaveValue('Atualizada'))
    expect(screen.getByTestId('classificacao-so-desta-vez-1')).not.toBeChecked()
    await t.preencher('subcategoria', 'Livre')
    await t.salvar()
    expect(t.corrigir.mock.calls[1]![0]).toEqual({ entidadeDefinitivaId: 1, versaoEsperada: 8, subcategoria: { acao: 'definir', valor: 'Livre' } })
  })

  it('bloqueia edições e cancelamento durante escrita; mantém as mesmas ações no lote explícito (com "Só desta vez" não há oferta)', async () => {
    const t = preparar(BASE, true)
    let resolver!: (resultado: CorrigirClassificacaoResult) => void
    t.corrigir.mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve }))
    await t.abrir()
    await t.preencher('categoria', 'Livre')
    await t.salvar()
    expect(screen.getByLabelText('Categoria')).toBeDisabled()
    expect(screen.getByTestId('classificacao-cancelar-1')).toBeDisabled()
    resolver({ sucesso: true, versao: 4, alterado: true })
    await t.user.click(await screen.findByTestId('classificacao-lote-aplicar-1'))
    expect(t.aplicarEmLote).toHaveBeenCalledExactlyOnceWith({ entidadeDefinitivaIds: [2], categoria: { acao: 'definir', valor: 'Livre' } })
  })

  it('uma atualização das props não rebaseia silenciosamente a versão do rascunho aberto', async () => {
    const corrigir = vi.fn().mockResolvedValue({ sucesso: false, motivo: 'conflito_versao', mensagem: 'Conflito' })
    ;(window as unknown as { aureon: unknown }).aureon = { classificacao: { corrigir } }
    const { rerender } = render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={BASE} campos={CAMPOS} simplificado onAtualizado={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('classificacao-editar-1'))
    await user.type(screen.getByLabelText('Categoria'), ' editada')
    rerender(<ClassificacaoEditor entidadeDefinitivaId={1} valor={{ ...BASE, versao: 9, categoria: 'Concorrente' }} campos={CAMPOS} simplificado onAtualizado={vi.fn()} />)
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    expect(corrigir).toHaveBeenCalledWith({ entidadeDefinitivaId: 1, versaoEsperada: 3, categoria: { acao: 'definir', valor: 'Lazer editada' } })
  })
})

describe('F2.1 — feedback após remontagem do editor', () => {
  it.each(['criada', 'candidata', 'so-desta-vez', 'nenhum', 'conflito', 'falha'] as const)('%s: usa somente o resultado real de aprendizado', async (resultado) => {
    const corrigir = resultado === 'falha' ? vi.fn().mockRejectedValue(new Error('Falha'))
      : vi.fn().mockResolvedValue(resultado === 'conflito'
        ? { sucesso: false, motivo: 'conflito_versao', mensagem: 'Conflito de versão' }
        : { sucesso: true, versao: 4, alterado: true, aprendizado: resultado })
    ;(window as unknown as { aureon: unknown }).aureon = { classificacao: { corrigir }, taxonomia: { listar: vi.fn().mockResolvedValue([]) } }
    function Tela() {
      const [valor, setValor] = useState<ClassificacaoIpc>({ ...BASE, categoria: 'Categoria anterior' })
      const [aviso, setAviso] = useState<string | null>(null)
      return <><p data-testid="feedback-persistente">{aviso}</p>
        <ClassificacaoEditor key={valor.versao} entidadeDefinitivaId={1} valor={valor} campos={CAMPOS} aprendizado simplificado
          onAtualizado={setValor} onAvisoAprendizado={setAviso} /></>
    }
    render(<Tela />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('classificacao-editar-1'))
    await user.clear(screen.getByLabelText('Categoria'))
    await user.type(screen.getByLabelText('Categoria'), 'Lazer')
    if (resultado === 'so-desta-vez') await user.click(screen.getByTestId('classificacao-so-desta-vez-1'))
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    const texto = { criada: 'lembrará desta escolha', candidata: 'precisa de mais uma decisão compatível', 'so-desta-vez': 'somente para esta movimentação', nenhum: 'somente para esta movimentação' } // Antes 'aprendeu' / 'Anotado' / 'só desta vez'; 'nenhum' com alteração deixou de ser silencioso
    if (resultado === 'criada' || resultado === 'candidata' || resultado === 'so-desta-vez' || resultado === 'nenhum') {
      await waitFor(() => expect(screen.getByTestId('feedback-persistente')).toHaveTextContent(texto[resultado]))
      expect(screen.queryByTestId('classificacao-form-1')).not.toBeInTheDocument()
      await user.click(screen.getByTestId('classificacao-editar-1'))
      expect(screen.getByTestId('feedback-persistente')).toBeEmptyDOMElement()
      corrigir.mockResolvedValueOnce({ sucesso: false, motivo: 'conflito_versao', mensagem: 'Conflito posterior' })
      await user.type(screen.getByLabelText('Categoria'), ' outra')
      await user.click(screen.getByTestId('classificacao-salvar-1'))
      expect(screen.getByTestId('feedback-persistente')).toBeEmptyDOMElement()
      expect(screen.getByRole('alert')).toHaveTextContent('Conflito posterior')
    } else {
      expect(screen.getByTestId('feedback-persistente')).toBeEmptyDOMElement()
      if (resultado === 'falha' || resultado === 'conflito') expect(screen.getByRole('alert')).toBeVisible()
    }
  })
})
