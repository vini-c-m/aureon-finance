// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PrimeiroUsoIpc } from '../../../application/ipc-contract'
import { AssistentePrimeiroUso, PreferenciasPrimeiroUso } from './AssistentePrimeiroUso'

/** Assistente de 4 passos com estado no marcador do perfil (via IPC, nunca localStorage) e preferências em Configurações. */
function instalar(inicial: Partial<PrimeiroUsoIpc['assistente']> = {}, situacaoBase: 'instalada' | 'sem-pacote' = 'instalada') {
  let estado: PrimeiroUsoIpc = { boasVindasExibidas: true, boasVindasSempre: false, assistente: { concluido: false, dispensado: false, passo: 0, ...inicial } }
  const atualizar = vi.fn(async (e: { boasVindasSempre?: boolean; assistente?: Partial<PrimeiroUsoIpc['assistente']> }) => {
    estado = { ...estado, ...(e.boasVindasSempre !== undefined ? { boasVindasSempre: e.boasVindasSempre } : {}), assistente: { ...estado.assistente, ...(e.assistente ?? {}) } }
    return estado
  })
  ;(window as unknown as { aureon: unknown }).aureon = {
    perfil: { primeiroUso: vi.fn(async () => estado), atualizarPrimeiroUso: atualizar, listarAnteriores: vi.fn(async () => [{ tipo: 'perfil-anterior', nome: 'anterior-2026-11-16' }, { tipo: 'perfil-reinstalacao', nome: 'aureon-finance-portfolio.anterior-20261125-015846' }]) },
    baseConhecimento: { estado: vi.fn(async () => ({ situacao: situacaoBase, versaoAtiva: situacaoBase === 'instalada' ? 9 : null, versaoDisponivel: null, instaladaEm: null, podeReverter: false, conflitosAbertos: 0 })) }
  }
  return atualizar
}
afterEach(() => { cleanup(); localStorage.clear() })

describe('Assistente de primeiro uso', () => {
  it('passo 1 mostra o status da base; avança, navega, conclui e grava no perfil (nada em localStorage)', async () => {
    const atualizar = instalar()
    const navegar = vi.fn()
    const user = userEvent.setup()
    render(<AssistentePrimeiroUso onNavigate={navegar} />)
    expect(await screen.findByTestId('assistente-base-ativa')).toHaveTextContent('Ativas ✓')
    // O convite para o PIN é um aviso próprio (avisos/AvisoPin.test.tsx); o assistente não fala mais dele
    expect(screen.queryByTestId('assistente-ir-pin')).toBeNull()
    expect(screen.getByTestId('assistente-passo-base')).not.toHaveTextContent(/PIN/)
    expect(document.body.textContent ?? '').not.toMatch(/c[óo]digo de ativa|senha de ativa/i)
    await user.click(screen.getByTestId('assistente-proximo'))
    await waitFor(() => expect(screen.getByTestId('assistente-passo-senhas')).toBeInTheDocument())
    expect(atualizar).toHaveBeenCalledWith({ assistente: { passo: 1 } })
    await user.click(screen.getByTestId('assistente-proximo'))
    await user.click(await screen.findByTestId('assistente-ir-importar'))
    expect(navegar).toHaveBeenCalledWith('adicionar-documentos')
    await user.click(screen.getByTestId('assistente-proximo'))
    await user.click(await screen.findByTestId('assistente-concluir'))
    await waitFor(() => expect(screen.queryByTestId('assistente-primeiro-uso')).toBeNull())
    expect(localStorage.length).toBe(0)
  })
  it('instalação sem base: diz que não estão disponíveis, sem pedir nada; concluído ou dispensado não aparece', async () => {
    instalar({}, 'sem-pacote')
    render(<AssistentePrimeiroUso onNavigate={() => undefined} />)
    expect(await screen.findByTestId('assistente-base-inativa')).toHaveTextContent('Não disponíveis')
    cleanup()
    instalar({ dispensado: true })
    const { container } = render(<AssistentePrimeiroUso onNavigate={() => undefined} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(container).toBeEmptyDOMElement()
  })
})

describe('Preferências em Configurações', () => {
  it('liga "boas-vindas sempre", reabre o assistente e lista perfis anteriores (só nomes)', async () => {
    const atualizar = instalar({ concluido: true })
    const user = userEvent.setup()
    render(<PreferenciasPrimeiroUso />)
    await user.click(await screen.findByTestId('preferencia-boas-vindas-sempre'))
    expect(atualizar).toHaveBeenCalledWith({ boasVindasSempre: true })
    await user.click(screen.getByTestId('reabrir-assistente'))
    expect(atualizar).toHaveBeenCalledWith({ assistente: { concluido: false, dispensado: false, passo: 0 } })
    const itens = screen.getAllByTestId('perfil-anterior-item').map((i) => i.textContent)
    expect(itens).toContain('Perfil guardado — anterior-2026-11-16')
    // Guarda feita pelo instalador ao reinstalar depois de desinstalar
    expect(itens).toContain('Perfil guardado ao reinstalar — aureon-finance-portfolio.anterior-20261125-015846')
  })
})
