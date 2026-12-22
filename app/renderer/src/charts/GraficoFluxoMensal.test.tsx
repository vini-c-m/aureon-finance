// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { GraficoFluxoMensal, type LeituraMensal } from './GraficoFluxoMensal'

const base = {
  periodo: { ano: 2026, mes: 3 }, temCobertura: true, movimentacoesNosTotais: 4,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: { estado: 'sem-extrato-santander', totaisSantanderIndeterminados: false, totaisIncluemDocumentosNaoVigentes: false },
  competenciaC6Indeterminada: false, competenciaItauIndeterminada: false,
  fluxo: { entradasValor: '8200.00', saidasValor: '5720.27', resultadoValor: '2479.10', ambiguosQuantidade: 0 }
} as FinanceiroMensalIpc
const mes = (m: number): PeriodoIpc => ({ ano: 2026, mes: m })
const chave = (m: number) => `2026-${String(m).padStart(2, '0')}`
const periodos = [1, 2, 3, 4, 5].map(mes)
const leituras: Record<string, LeituraMensal> = {
  [chave(1)]: { ...base, periodo: mes(1) },
  [chave(2)]: { ...base, periodo: mes(2), vigenciaSantander: { ...base.vigenciaSantander, estado: 'em-conflito' } as FinanceiroMensalIpc['vigenciaSantander'] },
  [chave(3)]: { ...base, periodo: mes(3), integridadePromocao: { estado: 'indeterminada' } },
  [chave(4)]: { ...base, periodo: mes(4), temCobertura: false },
  [chave(5)]: 'erro'
}
const idMes = (c: string) => `g-${c}`
const normal = (t: string) => t
const oculto = () => '••••••'

function montar(over: Partial<Parameters<typeof GraficoFluxoMensal>[0]> = {}) {
  return render(<GraficoFluxoMensal periodos={periodos} leituras={leituras} ativo={chave(1)} aoSelecionar={vi.fn()} mascarar={normal} idMes={idMes} {...over} />)
}

describe('GraficoFluxoMensal — Entradas × Saídas com estados honestos', () => {
  it('Disponível = barras cheias; Parcial = barras hachuradas; Indeterminado, Sem cobertura e erro = nenhuma barra (nunca zero)', () => {
    const { container } = montar()
    const grupos = periodos.map((p) => screen.getByTestId(idMes(chave(p.mes))))
    expect(grupos.map((g) => g.getAttribute('data-estado'))).toEqual(['Disponível', 'Parcial', 'Indeterminado', 'Sem cobertura', 'Leitura indisponível'])
    const barras = [...container.querySelectorAll('.gf__barra')]
    expect(barras).toHaveLength(4) // 2 meses × 2 barras; os outros três não desenham barra
    expect(barras.slice(0, 2).every((b) => !b.getAttribute('fill')!.startsWith('url('))).toBe(true)
    expect(barras.slice(2).every((b) => b.getAttribute('fill')!.startsWith('url('))).toBe(true)
    expect(container.querySelectorAll('.gf__vazio-linha')).toHaveLength(3)
    expect(container.textContent).toContain('parcial')
    expect(container.textContent).toContain('indeterminado')
    expect(container.textContent).toContain('sem leitura')
  })

  it('o nome acessível de cada mês traz valores e estado; sem valor para Indeterminado/Sem cobertura ("não é zero")', () => {
    montar()
    expect(screen.getByTestId(idMes(chave(1)))).toHaveAccessibleName('Janeiro de 2026 · Entradas R$ 8.200,00 · Saídas R$ 5.720,27 · Disponível')
    expect(screen.getByTestId(idMes(chave(2)))).toHaveAccessibleName(/Parcial — não é valor confirmado/)
    expect(screen.getByTestId(idMes(chave(3)))).toHaveAccessibleName('Março de 2026 · Indeterminado — não é zero')
    expect(screen.getByTestId(idMes(chave(4)))).toHaveAccessibleName('Abril de 2026 · Sem cobertura — não é zero')
    expect(screen.getByTestId(idMes(chave(5))).getAttribute('aria-label')).not.toMatch(/R\$/)
  })

  it('tooltip: mês, entradas, saídas, estado e o MOTIVO do parcial; indeterminado/sem cobertura sem valores', async () => {
    montar()
    await userEvent.hover(screen.getByTestId(idMes(chave(2))))
    let tip = document.querySelector('.gf-tip')!
    expect(tip).toHaveTextContent('Fevereiro de 2026')
    expect(tip).toHaveTextContent('R$ 8.200,00')
    expect(tip).toHaveTextContent('R$ 5.720,27')
    expect(tip).toHaveTextContent('Parcial — não é valor confirmado: extratos Santander em conflito')
    await userEvent.unhover(screen.getByTestId(idMes(chave(2))))
    await userEvent.hover(screen.getByTestId(idMes(chave(3))))
    tip = document.querySelector('.gf-tip')!
    expect(tip).toHaveTextContent('Indeterminado — não é zero.')
    expect(tip.textContent).not.toMatch(/R\$/)
  })

  it('seleção por clique e por teclado devolve o período; foco abre o tooltip', async () => {
    const aoSelecionar = vi.fn()
    montar({ aoSelecionar })
    await userEvent.click(screen.getByTestId(idMes(chave(3))))
    expect(aoSelecionar).toHaveBeenLastCalledWith(mes(3))
    act(() => screen.getByTestId(idMes(chave(1))).focus())
    expect(document.querySelector('.gf-tip')).not.toBeNull()
    await userEvent.keyboard('{Enter}')
    expect(aoSelecionar).toHaveBeenLastCalledWith(mes(1))
    await userEvent.keyboard(' ')
    expect(aoSelecionar).toHaveBeenCalledTimes(3)
  })

  it('com valores ocultos nenhum número entra no DOM (aria-label, tooltip, eixo)', async () => {
    const { container } = montar({ mascarar: oculto })
    await userEvent.hover(screen.getByTestId(idMes(chave(1))))
    const html = container.innerHTML
    for (const v of ['8.200,00', '5.720,27', '8200.00', '5720.27']) expect(html, `valor ${v} vazou`).not.toContain(v)
    expect(screen.getByTestId(idMes(chave(1)))).toHaveAccessibleName(/valores ocultos/)
    expect(container.querySelector('.gf__eixo[text-anchor="end"]')).toBeNull() // sem rótulos de escala quando oculto
  })

  it('aparece o ano no rótulo do mês quando os meses cruzam anos', () => {
    const ps = [{ ano: 2025, mes: 12 }, { ano: 2026, mes: 1 }]
    const ls: Record<string, LeituraMensal> = { '2025-12': { ...base, periodo: ps[0]! }, '2026-01': { ...base, periodo: ps[1]! } }
    const { container } = render(<GraficoFluxoMensal periodos={ps} leituras={ls} ativo="2026-01" aoSelecionar={vi.fn()} mascarar={normal} idMes={idMes} />)
    expect(container.textContent).toContain('dez/25')
    expect(container.textContent).toContain('jan/26')
  })
})
