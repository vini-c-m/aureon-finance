// @vitest-environment jsdom
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClassificacaoEditor } from './ClassificacaoEditor'
import type { ClassificacaoIpc } from '../../../application/ipc-contract'

/** O tratamento "Compra para terceiros" no editor de Despesas: nome obrigatório, escolha entre "só esta compra" e "lembrar", e nunca lote por semelhança. */
const BASE: ClassificacaoIpc = { tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, instituicao: 'Santander', versao: 2, origem: null }
const CAMPOS = ['tipoEconomico', 'categoria', 'subcategoria'] as const

function preparar(resposta: Record<string, unknown> = {}, valor: ClassificacaoIpc = BASE) {
  const corrigir = vi.fn().mockResolvedValue({ sucesso: true, versao: 3, alterado: true, aprendizado: 'nenhum', ...resposta })
  const buscarEquivalentes = vi.fn().mockResolvedValue({ ids: [9], quantidade: 1 })
  const nomes = vi.fn().mockResolvedValue(['João', 'Maria'])
  const atualizar = vi.fn()
  ;(window as unknown as { aureon: unknown }).aureon = {
    classificacao: { corrigir, obter: vi.fn(), buscarEquivalentes, aplicarEmLote: vi.fn() },
    taxonomia: { listar: vi.fn().mockResolvedValue([]) },
    terceiros: { nomes }
  }
  function Tela() {
    const [atual, setAtual] = useState(valor)
    return <ClassificacaoEditor entidadeDefinitivaId={1} valor={atual} campos={CAMPOS} aprendizado simplificado onLoteAplicado={vi.fn()} onAtualizado={(n) => { atualizar(n); setAtual(n) }} />
  }
  render(<Tela />)
  const user = userEvent.setup()
  return { user, corrigir, buscarEquivalentes, atualizar, nomes }
}

describe('Compra para terceiros no editor de Despesas', () => {
  it('escolher o tipo mostra o nome (com sugestões) e o alcance; sem nome não salva', async () => {
    const t = preparar()
    await t.user.click(screen.getByTestId('classificacao-editar-1'))
    expect(screen.queryByTestId('classificacao-terceiros-1')).not.toBeInTheDocument()
    await t.user.selectOptions(screen.getByTestId('classificacao-campo-1-tipoEconomico-valor'), 'CompraTerceiros')
    expect(screen.getByTestId('classificacao-terceiros-1')).toBeInTheDocument()
    expect(screen.getByTestId('classificacao-terceiro-so-esta-1')).toBeChecked()
    expect(t.nomes).toHaveBeenCalled()
    await t.user.click(screen.getByTestId('classificacao-salvar-1'))
    expect(t.corrigir).not.toHaveBeenCalled()
    expect(screen.getByTestId('classificacao-erro-1')).toHaveTextContent('nome da pessoa')
  })

  it('"só esta compra": envia o tratamento e o nome, sem ensinar, sem oferecer lote por semelhança', async () => {
    const t = preparar()
    await t.user.click(screen.getByTestId('classificacao-editar-1'))
    await t.user.selectOptions(screen.getByTestId('classificacao-campo-1-tipoEconomico-valor'), 'CompraTerceiros')
    await t.user.type(screen.getByTestId('classificacao-terceiro-nome-1'), '  João ')
    await t.user.click(screen.getByTestId('classificacao-salvar-1'))
    expect(t.corrigir).toHaveBeenCalledExactlyOnceWith({ entidadeDefinitivaId: 1, versaoEsperada: 2, tipoEconomico: { acao: 'definir', valor: 'CompraTerceiros' }, terceiro: { acao: 'definir', valor: 'João' } })
    expect(t.buscarEquivalentes).not.toHaveBeenCalled()
    expect(t.atualizar).toHaveBeenCalledWith(expect.objectContaining({ tipoEconomico: 'CompraTerceiros', terceiro: 'João' }))
  })

  it('"lembrar": envia ensinarTerceiros e mostra o aviso do que o Aureon aprendeu', async () => {
    const t = preparar({ terceiros: 'ensinou' })
    await t.user.click(screen.getByTestId('classificacao-editar-1'))
    await t.user.selectOptions(screen.getByTestId('classificacao-campo-1-tipoEconomico-valor'), 'CompraTerceiros')
    await t.user.type(screen.getByTestId('classificacao-terceiro-nome-1'), 'Maria')
    await t.user.click(screen.getByTestId('classificacao-terceiro-ensinar-1'))
    await t.user.click(screen.getByTestId('classificacao-salvar-1'))
    expect(t.corrigir).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ terceiro: { acao: 'definir', valor: 'Maria' }, ensinarTerceiros: true }))
    expect(await screen.findByTestId('classificacao-aprendizado-aviso-1')).toHaveTextContent('aprendeu')
  })

  it('compra já marcada mostra o selo com o nome', () => {
    preparar({}, { ...BASE, tipoEconomico: 'CompraTerceiros', terceiro: 'João', origem: 'manual' })
    expect(screen.getByTestId('classificacao-terceiro-1')).toHaveTextContent('Compra para terceiros: João')
  })
})
