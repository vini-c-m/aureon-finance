// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import type { FaixaCena3D } from './Barras3D'

// Com WebGL "disponível" e a cena 3D substituída por um espião: prova o que o gráfico ENTREGA à cena (alturas, estados) sem depender de GPU.
vi.mock('./webgl3d', () => ({ webglDisponivel: () => true }))
const capturado: { props?: { largura: number; altura: number; base: number; alturaMax: number; faixas: FaixaCena3D[]; ativa?: { faixa: number; indice: number } | null; destaqueMes?: number | null; elevacao?: number; aoElevar?: (px: number[][]) => void } } = {}
vi.mock('./Barras3D', () => ({
  default: (p: NonNullable<typeof capturado.props>) => {
    capturado.props = p
    return <div data-testid="barras-3d-espiao" />
  }
}))

const { GraficoFluxoMensal } = await import('./GraficoFluxoMensal')
type Leitura = Parameters<typeof GraficoFluxoMensal>[0]['leituras'][string]

const base = {
  periodo: { ano: 2026, mes: 1 }, temCobertura: true, movimentacoesNosTotais: 4,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: { estado: 'sem-extrato-santander', totaisSantanderIndeterminados: false, totaisIncluemDocumentosNaoVigentes: false },
  competenciaC6Indeterminada: false, competenciaItauIndeterminada: false,
  fluxo: { entradasValor: '8000.00', saidasValor: '2000.00', resultadoValor: '6000.00', ambiguosQuantidade: 0 }
} as FinanceiroMensalIpc
const mes = (m: number): PeriodoIpc => ({ ano: 2026, mes: m })
const chave = (m: number) => `2026-${String(m).padStart(2, '0')}`
const periodos = [1, 2, 3, 4].map(mes)
const leituras: Record<string, Leitura> = {
  [chave(1)]: { ...base, periodo: mes(1) },
  [chave(2)]: { ...base, periodo: mes(2), fluxo: { ...base.fluxo, entradasValor: '4000.00', saidasValor: '1000.00' }, vigenciaSantander: { ...base.vigenciaSantander, estado: 'em-conflito' } as FinanceiroMensalIpc['vigenciaSantander'] }, // Parcial
  [chave(3)]: { ...base, periodo: mes(3), integridadePromocao: { estado: 'indeterminada' } }, // Indeterminado
  [chave(4)]: { ...base, periodo: mes(4), fluxo: { ...base.fluxo, entradasValor: '10000.00', saidasValor: '9000.00' } }
}
const montar = (aoSelecionar = vi.fn()) => render(<GraficoFluxoMensal periodos={periodos} leituras={leituras} ativo={chave(1)} aoSelecionar={aoSelecionar} mascarar={(t) => t} idMes={(c) => `g-${c}`} />)

describe('GraficoFluxoMensal em 3D — equivalência com o 2D', () => {
  it('entrega à cena 3D as MESMAS alturas do eixo Y (valor/escala × altura útil): equivalência numérica com as barras 2D', async () => {
    const { container } = montar()
    await screen.findByTestId('barras-3d-espiao')
    expect(container.querySelector('.gf__ch')).toHaveAttribute('data-modo', '3d')
    const p = capturado.props!
    const [ent, sai] = p.faixas
    const escala = 10000 // maior valor = 10.000 → eixo "bonito" 10.000
    const px = (v: number) => (v / escala) * p.alturaMax
    expect(ent!.barras.map((b) => Math.round(b.altura * 1000) / 1000)).toEqual([px(8000), px(4000), 0, px(10000)].map((v) => Math.round(v * 1000) / 1000))
    expect(sai!.barras.map((b) => Math.round(b.altura * 1000) / 1000)).toEqual([px(2000), px(1000), 0, px(9000)].map((v) => Math.round(v * 1000) / 1000))
    // as duas barras do mês ficam lado a lado, centradas no mesmo grupo, com o mesmo passo
    expect(ent!.passo).toBe(sai!.passo)
    expect(sai!.cx0 - ent!.cx0).toBeGreaterThan(ent!.largura)
  })

  it('estados honestos: Disponível sólida, Parcial translúcida com contorno tracejado, Indeterminado AUSENTE (opacidade 0, nunca barra zero)', async () => {
    const { container } = montar()
    await screen.findByTestId('barras-3d-espiao')
    const [ent] = capturado.props!.faixas
    expect(ent!.barras.map((b) => b.opacidade)).toEqual([1, 0.45, 0, 1])
    // SVG: só o contorno tracejado do parcial (2 barras) + a linha tracejada do mês indeterminado; nenhuma barra cheia duplicada
    const contornos = [...container.querySelectorAll('.gf__barra')]
    expect(contornos).toHaveLength(2)
    expect(contornos.every((c) => c.getAttribute('fill') === 'none' && c.getAttribute('stroke-dasharray') === '3 2')).toBe(true)
    expect(container.querySelectorAll('.gf__vazio-linha')).toHaveLength(1)
  })

  it('faixas clicáveis, tooltip e teclado continuam sendo os do SVG (mesmo estado do 2D)', async () => {
    // jsdom não implementa a heurística de :focus-visible; em navegação por teclado ela é verdadeira
    const casa = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, q: string) { return q === ':focus-visible' ? true : casa.call(this, q) })
    const aoSelecionar = vi.fn()
    montar(aoSelecionar)
    await screen.findByTestId('barras-3d-espiao')
    const faixa = screen.getByTestId(`g-${chave(4)}`)
    await userEvent.click(faixa)
    expect(aoSelecionar).toHaveBeenCalledWith(mes(4))
    faixa.blur(); faixa.focus()
    expect(await screen.findByText('R$ 10.000,00')).toBeInTheDocument() // tooltip com o valor monetário exato
    expect(screen.getByText('R$ 9.000,00')).toBeInTheDocument()
    await waitFor(() => expect(capturado.props!.destaqueMes).toBe(3)) // foco de teclado destaca (só brilho) as barras do mês
    expect(faixa).toHaveAccessibleName(/Entradas R\$ 10\.000,00 · Saídas R\$ 9\.000,00/)
  })

  it('"Ocultar valores": nenhum número no DOM (nem no tooltip nem no nome acessível), mas as barras 3D seguem a escala', async () => {
    const { container } = render(<GraficoFluxoMensal periodos={periodos} leituras={leituras} ativo={null} aoSelecionar={vi.fn()} mascarar={() => '••••'} idMes={(c) => `g-${c}`} />)
    await screen.findByTestId('barras-3d-espiao')
    screen.getByTestId(`g-${chave(4)}`).focus()
    expect(container.textContent).not.toMatch(/\d{1,3}\.\d{3},\d{2}/)
    expect(screen.getByTestId(`g-${chave(4)}`).getAttribute('aria-label')).not.toMatch(/R\$/)
  })

  it('elevação INDIVIDUAL: só a barra sob o cursor é ativa (Entradas ≠ Saídas, vão e fora = nenhuma); altura/escala/base não mudam', async () => {
    montar()
    await screen.findByTestId('barras-3d-espiao')
    expect(capturado.props!.elevacao).toBe(6)
    const antes = JSON.stringify(capturado.props!.faixas.map((f) => f.barras.map((b) => b.altura)))
    const { alturaMax, base: baseY, faixas } = capturado.props!
    const faixa = screen.getByTestId(`g-${chave(4)}`)
    const alvo = (k: number, i: number, f = 0.5) => ({ clientX: faixas[k]!.cx0 + i * faixas[k]!.passo, clientY: baseY - faixas[k]!.barras[i]!.altura * f })
    fireEvent.mouseEnter(faixa); fireEvent.mouseMove(faixa, alvo(0, 3))
    await waitFor(() => expect(capturado.props!.ativa).toEqual({ faixa: 0, indice: 3 }))
    fireEvent.mouseMove(faixa, alvo(1, 3))
    await waitFor(() => expect(capturado.props!.ativa).toEqual({ faixa: 1, indice: 3 }))
    fireEvent.mouseMove(faixa, { clientX: (faixas[0]!.cx0 + faixas[1]!.cx0) / 2 + 3 * faixas[0]!.passo, clientY: baseY - 10 }) // vão entre as duas barras do mês
    await waitFor(() => expect(capturado.props!.ativa).toBeNull())
    fireEvent.mouseMove(faixa, alvo(0, 3)); await waitFor(() => expect(capturado.props!.ativa).not.toBeNull())
    fireEvent.mouseLeave(faixa)
    await waitFor(() => expect(capturado.props!.ativa).toBeNull())
    expect(JSON.stringify(capturado.props!.faixas.map((f) => f.barras.map((b) => b.altura)))).toBe(antes)
    expect(capturado.props!.alturaMax).toBe(alturaMax)
    expect(capturado.props!.base).toBe(baseY)
  })

  it('mês Indeterminado (barra ausente) não é alvo; o contorno do mês parcial acompanha a barra elevada; nada de barra 2D duplicada', async () => {
    const { container } = montar()
    await screen.findByTestId('barras-3d-espiao')
    const { base: baseY, faixas } = capturado.props!
    fireEvent.mouseMove(screen.getByTestId(`g-${chave(3)}`), { clientX: faixas[0]!.cx0 + 2 * faixas[0]!.passo, clientY: baseY - 5 })
    expect(capturado.props!.ativa ?? null).toBeNull()
    const contorno = container.querySelector<SVGElement>('[data-contorno="1-1"]')!
    expect(contorno).not.toBeNull()
    capturado.props!.aoElevar!([[0, 0, 0, 0], [0, 6, 0, 0]])
    expect(contorno.style.transform).toBe('translateY(-6px)')
    expect((container.querySelector<SVGElement>('[data-contorno="0-1"]')!).style.transform).toBe('')
    capturado.props!.aoElevar!([[0, 0, 0, 0], [0, 0, 0, 0]])
    expect(contorno.style.transform).toBe('')
    expect(container.querySelectorAll('.gf__barra')).toHaveLength(2)
  })

  it('modo3d={false} mantém as barras 2D originais (fallback com os mesmos dados)', () => {
    const { container } = render(<GraficoFluxoMensal periodos={periodos} leituras={leituras} ativo={null} aoSelecionar={vi.fn()} mascarar={(t) => t} idMes={(c) => `g-${c}`} modo3d={false} />)
    expect(container.querySelector('.gf__ch')).toHaveAttribute('data-modo', '2d')
    expect(container.querySelectorAll('.gf__barra')).toHaveLength(6) // 3 meses com valor (2 cheios + 1 parcial hachurado) × 2 barras
    expect(screen.queryByTestId('barras-3d-espiao')).toBeNull()
  })
})
