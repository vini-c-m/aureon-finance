// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ClassificacaoEditor } from './ClassificacaoEditor'
import type { ClassificacaoIpc, CorrigirClassificacaoResult } from '../../../application/ipc-contract'

const BASE: ClassificacaoIpc = { tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, instituicao: null, origem: null, versao: 0 }

describe('F2.2 — respostas antigas com os dois editores ainda montados', () => {
  it.each(['normal', 'sucesso-antigo', 'falha-antiga', 'conflito-antigo'] as const)('%s: sincroniza sucessos confirmados e publica somente feedback atual', async (ordem) => {
    let resolver!: (resultado: CorrigirClassificacaoResult) => void
    let rejeitar!: (erro: Error) => void
    const pendente = new Promise<CorrigirClassificacaoResult>((resolve, reject) => { resolver = resolve; rejeitar = reject })
    const corrigir = vi.fn().mockReturnValueOnce(pendente).mockResolvedValue({ sucesso: true, versao: 2, alterado: true, aprendizado: 'so-desta-vez' })
    const atualizacoes = vi.fn()
    ;(window as unknown as { aureon: unknown }).aureon = { classificacao: { corrigir }, taxonomia: { listar: vi.fn().mockResolvedValue([]) } }
    function Tela() {
      const geracao = useRef(0)
      const [aviso, setAviso] = useState<string | null>(null)
      const iniciar = () => { const numero = ++geracao.current; return () => numero === geracao.current }
      return <><p data-testid="aviso-atual">{aviso}</p>{[1, 2].map((id) =>
        <div key={id} data-testid={`editor-${id}`}><ClassificacaoEditor entidadeDefinitivaId={id}
          valor={id === 1 ? BASE : { ...BASE, versao: 1, categoria: 'Lazer', subcategoria: 'Assinaturas' }}
          campos={['categoria', 'subcategoria']} aprendizado simplificado iniciarOperacao={iniciar}
          onAvisoAprendizado={setAviso} onAtualizado={(novo) => atualizacoes(id, novo)} /></div>)}</>
    }
    render(<Tela />)
    const user = userEvent.setup()
    const preencher = async (id: number, categoria: string, subcategoria: string) => {
      const editor = within(screen.getByTestId(`editor-${id}`))
      await user.click(editor.getByTestId(`classificacao-editar-${id}`))
      await user.clear(editor.getByLabelText('Categoria'))
      await user.type(editor.getByLabelText('Categoria'), categoria)
      await user.clear(editor.getByLabelText('Subcategoria'))
      await user.type(editor.getByLabelText('Subcategoria'), subcategoria)
    }
    const antigaSucesso: CorrigirClassificacaoResult = { sucesso: true, versao: 1, alterado: true, aprendizado: 'criada' }
    await preencher(1, 'Lazer', 'Assinaturas')
    await user.click(screen.getByTestId('classificacao-salvar-1'))
    if (ordem === 'normal') {
      await act(async () => { resolver(antigaSucesso); await pendente })
      expect(screen.getByTestId('aviso-atual')).toHaveTextContent('lembrará desta escolha')
    }
    await preencher(2, 'Moradia', 'Aluguel')
    await user.click(screen.getByTestId('classificacao-so-desta-vez-2'))
    await user.click(screen.getByTestId('classificacao-salvar-2'))
    await waitFor(() => expect(screen.getByTestId('aviso-atual')).toHaveTextContent('somente para esta movimentação'))
    if (ordem !== 'normal') {
      // Nenhuma remontagem: a geração da tela deve invalidar a operação antiga.
      expect(screen.getByTestId('classificacao-form-1')).toBeInTheDocument()
      await act(async () => {
        if (ordem === 'falha-antiga') rejeitar(new Error('Falha antiga'))
        else resolver(ordem === 'conflito-antigo' ? { sucesso: false, motivo: 'conflito_versao', mensagem: 'Conflito antigo' } : antigaSucesso)
        await pendente.catch(() => undefined)
      })
      expect(screen.queryByTestId('classificacao-erro-1')).not.toBeInTheDocument()
      expect(screen.getByTestId('classificacao-salvar-1')).toBeEnabled()
      expect(atualizacoes).toHaveBeenCalledWith(2, expect.objectContaining({ versao: 2, categoria: 'Moradia', subcategoria: 'Aluguel' }))
      if (ordem === 'sucesso-antigo') {
        expect(atualizacoes).toHaveBeenCalledTimes(2)
        expect(atualizacoes).toHaveBeenLastCalledWith(1, expect.objectContaining({ versao: 1, categoria: 'Lazer', subcategoria: 'Assinaturas' }))
      } else expect(atualizacoes).toHaveBeenCalledTimes(1)
    } else expect(atualizacoes).toHaveBeenCalledTimes(2)
    // Textos novos (antes 'só desta vez' / 'O Aureon aprendeu com esta correção')
    expect(screen.getByTestId('aviso-atual')).toHaveTextContent('somente para esta movimentação')
    expect(screen.getByTestId('aviso-atual')).not.toHaveTextContent('lembrará desta escolha')
    expect(corrigir).toHaveBeenCalledTimes(2)
    expect(corrigir.mock.calls[1]![0]).toEqual({ entidadeDefinitivaId: 2, versaoEsperada: 1, soDestaVez: true, categoria: { acao: 'definir', valor: 'Moradia' }, subcategoria: { acao: 'definir', valor: 'Aluguel' } })
  })
})
