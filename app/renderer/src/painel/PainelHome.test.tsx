// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { PainelHome } from './PainelHome'
import { CARDS_PANORAMA } from './preferenciasPanorama'
import { resumoFinanceiro } from '../insights/insights-fixture'

const sinais = vi.hoisted(() => ({ montagens: vi.fn() }))
vi.mock('../calendario/CalendarioGastos', async () => { const { useEffect } = await import('react'); return { CalendarioGastos: () => { useEffect(() => { sinais.montagens('calendario') }, []); return <button data-testid="calendario-gastos">Calendário</button> } } })
vi.mock('../fluxo/FluxoDoDinheiro', async () => { const { useEffect } = await import('react'); return { FluxoDoDinheiro: () => { useEffect(() => { sinais.montagens('fluxo') }, []); return <button data-testid="fluxo-dinheiro">Fluxo</button> } } })
vi.mock('../retrospectiva/Retrospectiva', async () => { const { useEffect } = await import('react'); return { CartaoRetrospectiva: () => { useEffect(() => { sinais.montagens('retrospectiva') }, []); return <button data-testid="retrospectiva-mes">Retrospectiva</button> } } })
vi.mock('../home/useDecisoesPendentes', () => ({ EVENTO_PENDENCIAS_MUDARAM: 'teste-mudou', useDecisoesPendentes: () => ({ estado: 'carregando', cartoes: [], decisoes: [] }) }))
beforeEach(() => { sinais.montagens.mockClear(); window.aureon = { patrimonio: { evolucao: vi.fn().mockResolvedValue({ series: [] }) } } as never })
describe('grade da Home', () => {
  it('16 combinações conservam instâncias, cobertura e leitores compartilhados', async () => {
    const ler = vi.fn().mockResolvedValue(resumoFinanceiro()), periodo = { ano: 2026, mes: 10 }, meses = [periodo], navegar = vi.fn()
    const montar = (bits: number) => {
      const props = { periodo, meses, ler, onNavigate: navegar, aClassificar: null, cardsOcultos: CARDS_PANORAMA.filter((_, i) => bits & (1 << i)).map(c => c.id) }
      return <PainelHome {...props} decisoes={{ estado: 'pronto', total: 0, paraConferir: 0, incompleto: false, decisoes: [] }}
        cartoes={{ 'home-hero-patrimonio': <p>Essencial</p>, 'insights-home': <p data-testid="insights">Destaques</p> }} />
    }
    const r = render(montar(0))
    await waitFor(() => expect(ler).toHaveBeenCalledTimes(1))
    const nos = [...document.querySelectorAll('.panorama-card')]
    for (let bits = 0; bits < 16; bits++) {
      r.rerender(montar(bits))
      expect([...document.querySelectorAll('.panorama-card')]).toEqual(nos)
      CARDS_PANORAMA.forEach((c, i) => expect(document.querySelector(`[data-card-panorama="${c.id}"]`)?.hasAttribute('hidden')).toBe(!!(bits & (1 << i))))
      expect(screen.getByTestId('cobertura')).toBeVisible()
      expect(screen.getByTestId('radar')).not.toBeVisible()
      expect(screen.getAllByTestId('insights')).toHaveLength(1)
      expect(screen.getByText('Essencial')).toBeVisible()
    }
    expect(sinais.montagens).toHaveBeenCalledTimes(3)
    expect(ler).toHaveBeenCalledTimes(1)
    expect(window.aureon.patrimonio.evolucao).toHaveBeenCalledTimes(1)
  })
})
