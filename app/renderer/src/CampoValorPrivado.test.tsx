// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BensManuais } from './patrimonio/BensManuais'
import { ReceitasManuais } from './financeiro/ReceitasManuais'
import { BotaoPrivacidade } from './privacidade'
import type { BemManualIpc, ReceitaManualIpc } from '../../application/ipc-contract'

/**
 * Privacidade na EDIÇÃO MANUAL: com "Ocultar valores" o valor real não existe em nenhuma superfície visível/acessível do formulário
 * (texto, value, placeholder, title, aria-*, atributos); editar/salvar exige "Mostrar valores"; ocultar ↔ mostrar não altera nem salva
 * nada. Mesmo componente (`CampoValorPrivado`) nos dois editores.
 */
const bem: BemManualIpc = {
  chave: 'bem-1',
  descricao: 'Apartamento',
  tipo: 'Imóvel',
  valor: '100000.00',
  data: '2026-09-01',
  estado: 'ativo',
  versao: 1,
  criadoEm: '2026-09-01T10:00:00.000Z',
  atualizadoEm: '2026-09-01T10:00:00.000Z',
  motivoRemocao: null,
  participacaoPercentual: 100,
  historico: [{ rotulo: 'registro', anterior: null, novo: 'criado', dinheiro: false, quando: '2026-09-01T10:00:00.000Z' }]
}
const receita: ReceitaManualIpc = {
  chave: 'receita-1',
  descricao: 'Aluguel',
  valor: '250.00',
  data: '2026-05-05',
  categoria: 'Receitas',
  subcategoria: null,
  estado: 'ativa',
  versao: 1,
  criadoEm: '2026-06-01T12:00:00.000Z',
  atualizadoEm: '2026-06-01T12:00:00.000Z',
  coincidencia: { estado: 'sem-candidato', candidatos: [], fontes: { transacoes: 'consultada', btg: 'sem-cobertura' } },
  entraNaSoma: true,
  historico: [{ rotulo: 'registro', anterior: null, novo: 'criada', dinheiro: false, motivo: null, quando: '2026-06-01T12:00:00.000Z' }]
}

const editarBem = vi.fn()
const editarReceita = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  editarBem.mockResolvedValue({ ok: true, bem, subtotalDeclarado: '100000.00' })
  editarReceita.mockResolvedValue({ ok: true, receita })
  ;(window as unknown as { aureon: unknown }).aureon = {
    bensManuais: { listar: vi.fn().mockResolvedValue({ bens: [bem], subtotalDeclarado: '100000.00' }), cadastrar: vi.fn(), editar: editarBem, remover: vi.fn() },
    receitasManuais: { listar: vi.fn().mockResolvedValue([receita]), cadastrar: vi.fn(), editar: editarReceita, cancelar: vi.fn(), decidir: vi.fn(), desfazer: vi.fn() }
  }
})
afterEach(() => localStorage.clear())

/** O valor em QUALQUER formatação, em todo o DOM (texto + atributos) e nos `value` dos campos. */
function vazamentos(container: HTMLElement, formas: string[]) {
  const html = container.innerHTML
  const props = [...container.querySelectorAll('input, textarea, select')].map((e) => (e as HTMLInputElement).value).join('|')
  return formas.filter((f) => html.includes(f) || props.includes(f))
}
const FORMAS_BEM = ['100000,00', '100000.00', '100.000,00', '100.000.00']
const FORMAS_RECEITA = ['250,00', '250.00']

describe('Edição manual respeita "Ocultar valores"', () => {
  describe('Bem manual', () => {
    it('visível: Editar abre o formulário com o valor editável (comportamento normal)', async () => {
      const { container } = render(<BensManuais />)
      fireEvent.click(await screen.findByTestId('bem-manual-bem-1-editar'))
      expect(screen.getByTestId('bem-manual-campo-valor')).toHaveValue('100000,00')
      expect(vazamentos(container, FORMAS_BEM).length).toBeGreaterThan(0) // sanidade do detector
    })

    it('oculto: Editar NÃO expõe o valor em nenhuma superfície; sem input de valor; Salvar bloqueado até "Mostrar valores"', async () => {
      localStorage.setItem('aureon:ocultarValores', 'true')
      const { container } = render(<BensManuais />)
      fireEvent.click(await screen.findByTestId('bem-manual-bem-1-editar'))
      expect(await screen.findByTestId('bem-manual-form')).toBeInTheDocument()
      expect(vazamentos(container, FORMAS_BEM)).toEqual([])
      expect(screen.queryByTestId('bem-manual-campo-valor')).toBeNull()
      expect(screen.getByTestId('bem-manual-campo-valor-oculto')).toHaveTextContent('Oculto')
      expect(screen.getByTestId('bem-manual-salvar')).toBeDisabled()
      expect(screen.getByTestId('bem-manual-campo-descricao')).toHaveValue('Apartamento') // campos não monetários seguem editáveis
    })

    it('oculto → "Mostrar valores" → edita; ocultar de novo não altera, não salva nem descarta o que foi digitado', async () => {
      localStorage.setItem('aureon:ocultarValores', 'true')
      const { container } = render(
        <>
          <BotaoPrivacidade />
          <BensManuais />
        </>
      )
      fireEvent.click(await screen.findByTestId('bem-manual-bem-1-editar'))
      fireEvent.click(await screen.findByTestId('bem-manual-campo-valor-mostrar'))
      const campo = await screen.findByTestId('bem-manual-campo-valor')
      expect(campo).toHaveValue('100000,00')
      fireEvent.change(campo, { target: { value: '120000,50' } })
      fireEvent.click(screen.getByTestId('botao-ocultar-valores'))
      await waitFor(() => expect(screen.queryByTestId('bem-manual-campo-valor')).toBeNull())
      expect(vazamentos(container, [...FORMAS_BEM, '120000,50', '120000.50'])).toEqual([])
      expect(editarBem).not.toHaveBeenCalled() // alternar privacidade nunca salva
      fireEvent.click(screen.getByTestId('botao-ocultar-valores'))
      expect(await screen.findByTestId('bem-manual-campo-valor')).toHaveValue('120000,50')
      expect(screen.getByTestId('bem-manual-form')).toBeInTheDocument() // nem descarta
      fireEvent.click(screen.getByTestId('bem-manual-salvar'))
      await waitFor(() => expect(editarBem).toHaveBeenCalledTimes(1))
      expect(editarBem.mock.calls[0]![0]).toMatchObject({ chave: 'bem-1', valor: '120000,50', descricao: 'Apartamento' })
    })

    it('oculto: Enter no formulário não grava às cegas', async () => {
      localStorage.setItem('aureon:ocultarValores', 'true')
      render(<BensManuais />)
      fireEvent.click(await screen.findByTestId('bem-manual-bem-1-editar'))
      fireEvent.submit(await screen.findByTestId('bem-manual-form'))
      expect(editarBem).not.toHaveBeenCalled()
    })
  })

  describe('Receita manual', () => {
    const montar = () => render(<ReceitasManuais periodo={{ ano: 2026, mes: 5 }} mascarar={(t) => t} onAlterado={vi.fn()} />)

    it('visível: Editar abre o formulário com o valor editável', async () => {
      montar()
      fireEvent.click(await screen.findByTestId('receita-manual-receita-1-editar'))
      expect(screen.getByTestId('receita-manual-campo-valor')).toHaveValue('250,00')
    })

    it('oculto: Editar NÃO expõe o valor; sem input de valor; Salvar bloqueado até "Mostrar valores"', async () => {
      localStorage.setItem('aureon:ocultarValores', 'true')
      const { container } = render(<ReceitasManuais periodo={{ ano: 2026, mes: 5 }} mascarar={() => '••••••'} onAlterado={vi.fn()} />)
      fireEvent.click(await screen.findByTestId('receita-manual-receita-1-editar'))
      expect(await screen.findByTestId('receita-manual-form')).toBeInTheDocument()
      expect(vazamentos(container, FORMAS_RECEITA)).toEqual([])
      expect(screen.queryByTestId('receita-manual-campo-valor')).toBeNull()
      expect(screen.getByTestId('receita-manual-campo-valor-oculto')).toHaveTextContent('Oculto')
      expect(screen.getByTestId('receita-manual-salvar')).toBeDisabled()
    })

    it('oculto → "Mostrar valores" → edita; ocultar de novo não altera nem salva', async () => {
      localStorage.setItem('aureon:ocultarValores', 'true')
      const { container } = render(
        <>
          <BotaoPrivacidade />
          <ReceitasManuais periodo={{ ano: 2026, mes: 5 }} mascarar={() => '••••••'} onAlterado={vi.fn()} />
        </>
      )
      fireEvent.click(await screen.findByTestId('receita-manual-receita-1-editar'))
      fireEvent.click(await screen.findByTestId('receita-manual-campo-valor-mostrar'))
      const campo = await screen.findByTestId('receita-manual-campo-valor')
      expect(campo).toHaveValue('250,00')
      fireEvent.change(campo, { target: { value: '260,00' } })
      fireEvent.click(screen.getByTestId('botao-ocultar-valores'))
      await waitFor(() => expect(screen.queryByTestId('receita-manual-campo-valor')).toBeNull())
      expect(vazamentos(container, [...FORMAS_RECEITA, '260,00', '260.00'])).toEqual([])
      expect(editarReceita).not.toHaveBeenCalled()
      fireEvent.click(screen.getByTestId('botao-ocultar-valores'))
      expect(await screen.findByTestId('receita-manual-campo-valor')).toHaveValue('260,00')
      fireEvent.click(screen.getByTestId('receita-manual-salvar'))
      await waitFor(() => expect(editarReceita).toHaveBeenCalledTimes(1))
      expect(editarReceita.mock.calls[0]![0]).toMatchObject({ chave: 'receita-1', valor: '260,00' })
    })
  })
})
