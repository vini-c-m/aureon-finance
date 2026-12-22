// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { instalarRepouso, reiniciarRepousoParaTeste } from '../desempenho/repouso'
import { enfileirarArquivos, reiniciarImportacaoParaTeste } from '../adicionar-documentos/importacao-store'
import { APOS_DISPENSA_MS, FOLGA_AO_VOLTAR_MS, INTERVALO_MS, LembretePendencias, NOVA_CHECAGEM_MS, PRIMEIRA_VEZ_MS, VISIVEL_MS, reiniciarLembreteParaTeste } from './LembretePendencias'

/** Frequência, dispensa, momento apropriado e limpeza de temporizadores. */
const aoAbrir = vi.fn()
type Props = Partial<{ total: number | null; permitido: boolean; emPendencias: boolean }>
const el = ({ total = 5, permitido = true, emPendencias = false }: Props = {}) => (
  <>
    <div className="app-nav"><button data-testid="nav-pendencias">Pendências</button></div>
    <LembretePendencias total={total} permitido={permitido} emPendencias={emPendencias} aoAbrir={aoAbrir} />
  </>
)
const balao = () => screen.queryByTestId('lembrete-pendencias')
const passar = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
/** A pessoa continua usando a janela (o repouso entra em 60 s sem uso). */
const usar = (ms: number) => {
  for (let passado = 0; passado < ms; passado += 20_000) {
    act(() => { window.dispatchEvent(new Event('pointermove')) })
    passar(Math.min(20_000, ms - passado))
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  aoAbrir.mockReset()
  reiniciarLembreteParaTeste()
  reiniciarImportacaoParaTeste()
  instalarRepouso()
  reiniciarRepousoParaTeste()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('frequência', () => {
  it('primeira vez aos 60 s, fica 15 s e só volta depois de 10 min', () => {
    render(el())
    usar(PRIMEIRA_VEZ_MS - 1_000)
    expect(balao()).toBeNull()
    usar(1_000)
    expect(balao()).toHaveTextContent('Você tem 5 pendências para revisar.')
    expect(balao()).toHaveTextContent('Organize tudo no seu tempo.')
    usar(VISIVEL_MS)
    passar(300)
    expect(balao()).toBeNull()
    usar(INTERVALO_MS - VISIVEL_MS - 5_000)
    expect(balao()).toBeNull()
    usar(6_000)
    expect(balao()).not.toBeNull()
  })

  it('singular', () => {
    render(el({ total: 1 }))
    usar(PRIMEIRA_VEZ_MS)
    expect(balao()).toHaveTextContent('Você tem 1 pendência para revisar.')
  })

  it('dispensa manual: não volta em 10 min, só depois de 30', () => {
    render(el())
    usar(PRIMEIRA_VEZ_MS)
    fireEvent.click(screen.getByTestId('lembrete-pendencias-fechar'))
    passar(300)
    expect(balao()).toBeNull()
    usar(INTERVALO_MS + 60_000)
    expect(balao()).toBeNull()
    usar(APOS_DISPENSA_MS - INTERVALO_MS - 60_000 + 1_000)
    expect(balao()).not.toBeNull()
  })

  it('remontar (navegar) não reinicia a contagem nem repete o lembrete', () => {
    const { unmount } = render(el())
    usar(PRIMEIRA_VEZ_MS)
    unmount()
    render(el())
    usar(INTERVALO_MS - 30_000)
    expect(balao()).toBeNull()
  })

  it('estar em Pendências conta como visto', () => {
    const { rerender } = render(el({ emPendencias: true }))
    usar(5 * 60_000)
    expect(balao()).toBeNull()
    rerender(el())
    usar(4 * 60_000)
    expect(balao()).toBeNull()
  })

  it('com o ponteiro sobre o balão a contagem dos 15 s espera', () => {
    render(el())
    usar(PRIMEIRA_VEZ_MS)
    fireEvent.pointerEnter(balao()!)
    usar(VISIVEL_MS * 2)
    expect(balao()).not.toBeNull()
    fireEvent.pointerLeave(balao()!)
    usar(VISIVEL_MS)
    passar(300)
    expect(balao()).toBeNull()
  })
})

describe('quando não aparece', () => {
  it('sem pendências, contagem não lida ou tela não permitida; e some na hora se isso mudar', () => {
    const { rerender } = render(el({ total: 0 }))
    usar(PRIMEIRA_VEZ_MS * 2)
    expect(balao()).toBeNull()
    rerender(el({ total: null }))
    usar(PRIMEIRA_VEZ_MS * 2)
    expect(balao()).toBeNull()
    rerender(el({ permitido: false }))
    usar(PRIMEIRA_VEZ_MS * 2)
    expect(balao()).toBeNull()
    rerender(el({ total: 2 }))
    usar(PRIMEIRA_VEZ_MS)
    expect(balao()).not.toBeNull()
    rerender(el({ total: 0 }))
    expect(balao()).toBeNull()
  })

  it('com diálogo aberto ou digitando, espera e tenta de novo', () => {
    render(<>{el()}<div role="dialog" data-testid="d">x</div><input data-testid="campo" /></>)
    usar(PRIMEIRA_VEZ_MS)
    expect(balao()).toBeNull()
    screen.getByTestId('d').hidden = true
    screen.getByTestId('campo').focus()
    usar(NOVA_CHECAGEM_MS)
    expect(balao()).toBeNull()
    screen.getByTestId('campo').blur()
    usar(NOVA_CHECAGEM_MS)
    expect(balao()).not.toBeNull()
  })

  it('durante importação não aparece, e some se uma começar', () => {
    ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo: () => new Promise(() => {}) } }
    render(el())
    usar(PRIMEIRA_VEZ_MS)
    expect(balao()).not.toBeNull()
    act(() => enfileirarArquivos([new File(['x'], 'x.pdf')]))
    expect(balao()).toBeNull()
    usar(INTERVALO_MS * 2)
    expect(balao()).toBeNull()
  })
})

describe('recursos', () => {
  it('em repouso não há temporizador do lembrete; a volta ao uso rearma, sem mostrar no mesmo instante', () => {
    render(el())
    passar(30_000)
    act(() => { window.dispatchEvent(new Event('blur')) })
    passar(INTERVALO_MS)
    expect(balao()).toBeNull()
    const emRepouso = vi.getTimerCount()
    passar(INTERVALO_MS)
    expect(vi.getTimerCount()).toBeLessThanOrEqual(emRepouso)
    act(() => { window.dispatchEvent(new Event('focus')) })
    passar(FOLGA_AO_VOLTAR_MS - 1_000)
    expect(balao()).toBeNull()
    passar(1_500)
    expect(balao()).not.toBeNull()
  })

  it('desmontar não deixa temporizador nem ouvinte', () => {
    const base = vi.getTimerCount()
    const remover = vi.spyOn(window, 'removeEventListener')
    const { unmount } = render(el())
    expect(vi.getTimerCount()).toBe(base + 1)
    unmount()
    expect(vi.getTimerCount()).toBe(base)
    render(el())
    usar(PRIMEIRA_VEZ_MS)
    expect(balao()).not.toBeNull()
    cleanup()
    expect(vi.getTimerCount()).toBe(base)
    expect(remover.mock.calls.some(([t]) => t === 'resize')).toBe(true)
  })

  it('clicar abre Pendências; o balão não muda o layout', () => {
    render(el())
    usar(PRIMEIRA_VEZ_MS)
    fireEvent.click(screen.getByTestId('lembrete-pendencias-abrir'))
    expect(aoAbrir).toHaveBeenCalledTimes(1)
  })
})
