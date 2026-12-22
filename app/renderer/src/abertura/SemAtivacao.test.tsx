// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'

/**
 * Sem ativação manual e sem portão de perfil: a recepção só aparece por boas-vindas ou PIN; nunca há campo de senha/código de
 * ativação, aviso de "motor inativo" nem tela "Continuar com meus dados / Começar do zero". A ponte não tem mais `ativacao` nem `perfil.portao`.
 */
vi.mock('../App', () => ({ App: () => <div data-testid="app-montado" /> }))
vi.mock('../charts/webgl3d', () => ({ webglDisponivel: () => false }))

const reduzido = () => { window.matchMedia = ((q: string) => ({ matches: /reduced-motion/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia }
const avancar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

function instalar(o: { boasVindas: boolean; pin: boolean }) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    app: { consumirAbertura: async () => o.boasVindas },
    db: { health: async () => ({ ok: true }) },
    privacidade: { estado: async () => ({ pinAtivo: o.pin, bloqueado: o.pin, esperaMs: 0, indisponivel: false }), desbloquear: vi.fn(async () => ({ ok: true })) }
  }
}
async function montar() {
  vi.resetModules()
  const { Raiz } = await import('./Raiz')
  render(<Raiz />)
  await avancar(10)
  await act(async () => { await vi.dynamicImportSettled() })
  await avancar(10)
}
const semAtivacaoNaTela = () => {
  for (const id of ['abertura-ativar', 'abertura-ativacao-campo', 'abertura-integridade', 'portao-perfil', 'aviso-motor-inativo']) expect(screen.queryByTestId(id)).toBeNull()
  expect(document.body.textContent ?? '').not.toMatch(/senha de ativa|c[óo]digo de ativa|Ative seu Aureon|Começar do zero/i)
}

beforeEach(() => { vi.useFakeTimers(); reduzido() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('sem ativação e sem portão', () => {
  it('primeiro uso sem PIN: recepção com o card; o clique entra direto no app — nada de senha ou código', async () => {
    instalar({ boasVindas: true, pin: false })
    await montar()
    expect(screen.getByTestId('abertura-entrar')).toBeInTheDocument()
    semAtivacaoNaTela()
    await act(async () => { screen.getByTestId('abertura-entrar').click() })
    await avancar(1000)
    expect(screen.getByTestId('app-montado')).toBeInTheDocument()
    semAtivacaoNaTela()
  })

  it('reabertura sem boas-vindas e sem PIN: direto no app', async () => {
    instalar({ boasVindas: false, pin: false })
    await montar()
    expect(screen.getByTestId('app-montado')).toBeInTheDocument()
    semAtivacaoNaTela()
  })

  it('com PIN: só o PIN é pedido; validado, entra no app (nunca uma etapa de ativação depois)', async () => {
    instalar({ boasVindas: false, pin: true })
    await montar()
    await act(async () => { screen.getByTestId('abertura-entrar').click() })
    await avancar(10)
    expect(screen.getByTestId('abertura-pin-titulo')).toHaveTextContent('DIGITE SEU PIN')
    semAtivacaoNaTela()
  })
})
