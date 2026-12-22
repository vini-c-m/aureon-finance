// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { FluxoDoDinheiroIpc } from '../../../application/ipc-contract'
import { montarSankey, nosDoFluxo } from './sankey-puro'
import { FluxoDoDinheiro } from './FluxoDoDinheiro'

/**
 * Fluxo do dinheiro: origens × destinos fecham, a diferença do mês nunca é uma origem, nenhuma faixa liga entrada a despesa, Ocultar valores, teclado e tabela alternativa.
 */
const periodo = { ano: 2020, mes: 3 }
const fontes = { noMes: ['Banco do Brasil (conta)'], naBase: ['Banco do Brasil (conta)'], ausentesNoMes: [] as string[] }

function positivo(extra: Partial<FluxoDoDinheiroIpc> = {}): FluxoDoDinheiroIpc {
  return {
    periodo,
    temCobertura: true,
    entradasCentavos: 2000000,
    saidasCentavos: 1500000,
    resultadoCentavos: 500000,
    origens: [
      { id: 'salario', quantidade: 1, centavos: 1700000 },
      { id: 'demais-entradas', quantidade: 1, centavos: 250000 },
      { id: 'entradas-sem-finalidade', quantidade: 1, centavos: 50000 }
    ],
    destinos: [
      { id: 'categoria', categoria: 'Moradia', quantidade: 3, centavos: 900000 },
      { id: 'categoria', categoria: 'Alimentação', quantidade: 9, centavos: 400000 },
      { id: 'saidas-sem-finalidade', categoria: null, quantidade: 2, centavos: 120000 },
      { id: 'saidas-sem-categoria', categoria: null, quantidade: 1, centavos: 80000 }
    ],
    fechaEmCentavos: true,
    foraDoFluxo: [{ motivo: 'PagamentoFatura', quantidade: 1, centavos: 700000 }, { motivo: 'TransferenciaInterna', quantidade: 1, centavos: 100000 }],
    ambiguos: { quantidade: 0, centavos: 0 },
    fontes,
    ...extra
  }
}
const negativo = (): FluxoDoDinheiroIpc => positivo({ entradasCentavos: 1000000, saidasCentavos: 1500000, resultadoCentavos: -500000, origens: [{ id: 'salario', quantidade: 1, centavos: 1000000 }] })

function instalarApi(r: FluxoDoDinheiroIpc | (() => Promise<FluxoDoDinheiroIpc>)) {
  Object.defineProperty(window, 'aureon', { configurable: true, value: { financeiro: { fluxoDoDinheiro: vi.fn(typeof r === 'function' ? r : async () => r) } } })
}
beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'aureon')
})

describe('sankey-puro', () => {
  it('resultado positivo: "Resultado do mês" é destino; Σ esquerda = Σ direita = fluxo; sem "Diferença"', () => {
    const { origens, destinos } = nosDoFluxo(positivo())
    expect(origens.map((n) => n.tipo)).not.toContain('diferenca')
    expect(destinos.at(-1)!.tipo).toBe('resultado')
    expect(origens.reduce((s, n) => s + n.centavos, 0)).toBe(destinos.reduce((s, n) => s + n.centavos, 0))
  })

  it('resultado negativo: "Diferença do mês" entra do lado das origens, tracejada, e nunca há "Resultado"', () => {
    const s = montarSankey(negativo())!
    const dif = s.nos.find((n) => n.id === 'diferenca')!
    expect(dif.tipo).toBe('diferenca')
    expect(dif.centavos).toBe(500000)
    expect(s.nos.some((n) => n.tipo === 'resultado')).toBe(false)
    expect(s.faixas.find((f) => f.noId === 'diferenca')!.tracejada).toBe(true)
  })

  it('toda faixa tem uma ponta no nó central: nunca uma entrada ligada diretamente a uma despesa', () => {
    const s = montarSankey(positivo())!
    const { xc, largNo } = s.geometria
    for (const f of s.faixas) {
      const nums = [...f.d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]))
      const toca = Math.abs(nums[0]! - (xc + largNo)) < 0.01 || Math.abs(nums[0]! - xc) < 0.01 || Math.abs(nums.at(-1)! - xc) < 0.01 || Math.abs(nums.at(-1)! - (xc + largNo)) < 0.01
      expect(toca).toBe(true)
    }
  })

  it('a soma da espessura das faixas da esquerda é igual à da direita (proporcional aos centavos)', () => {
    for (const f of [positivo(), negativo()]) {
      const s = montarSankey(f)!
      const esq = new Set(s.nos.filter((n) => n.tipo === 'origem' || n.tipo === 'diferenca').map((n) => n.id))
      const somaE = s.faixas.filter((x) => esq.has(x.noId)).reduce((a, x) => a + x.largura, 0)
      const somaD = s.faixas.filter((x) => !esq.has(x.noId)).reduce((a, x) => a + x.largura, 0)
      expect(Math.abs(somaE - somaD)).toBeLessThan(0.5)
    }
  })

  it('não desenha quando não há cobertura ou quando os valores não fecham em centavos', () => {
    expect(montarSankey(positivo({ temCobertura: false }))).toBeNull()
    expect(montarSankey(positivo({ fechaEmCentavos: false }))).toBeNull()
  })
})

describe('FluxoDoDinheiro', () => {
  it('modo completo: nós de origem e destino, exclusões só listadas e rótulo de agregado', async () => {
    instalarApi(positivo())
    render(<FluxoDoDinheiro periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('fluxo-svg'))
    expect(screen.getByTestId('fluxo-no-o:salario')).toBeTruthy()
    expect(screen.getByTestId('fluxo-no-d:cat:Moradia')).toBeTruthy()
    expect(screen.getByTestId('fluxo-no-resultado')).toBeTruthy()
    expect(screen.getByTestId('fluxo-fora').textContent).toMatch(/Pagamento de fatura: R\$ 7\.000,00/)
    expect(screen.queryByTestId('fluxo-no-d:cat:Pagamento de fatura')).toBeNull()
    expect(screen.getByTestId('fluxo-nota').textContent).toMatch(/Não liga uma entrada a uma despesa específica/)
  })

  it('diferença do mês: o painel diz que não é uma origem comprovada', async () => {
    instalarApi(negativo())
    render(<FluxoDoDinheiro periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('fluxo-svg'))
    fireEvent.click(screen.getByTestId('fluxo-no-diferenca'))
    expect(screen.getByTestId('fluxo-detalhe').textContent).toMatch(/não uma origem comprovada/)
  })

  it('Ocultar valores: nenhum "R$ número" no texto, aria-label ou tabela; a forma é mantida', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    instalarApi(positivo())
    render(<FluxoDoDinheiro periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('fluxo-svg'))
    fireEvent.click(screen.getByTestId('fluxo-no-d:cat:Moradia'))
    const raiz = screen.getByTestId('fluxo-corpo')
    const attrs = [...raiz.querySelectorAll('[aria-label],[title]')].map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''}`).join(' ')
    expect(`${raiz.textContent} ${attrs}`).not.toMatch(/R\$\s*\d/)
    expect(Number(screen.getByTestId('fluxo-faixa-d:cat:Moradia').getAttribute('data-largura'))).toBeGreaterThan(10)
  })

  it('teclado: Enter/Espaço alternam o nó; a tabela alternativa traz os mesmos números', async () => {
    instalarApi(positivo())
    render(<FluxoDoDinheiro periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('fluxo-svg'))
    const no = screen.getByTestId('fluxo-no-o:salario')
    expect(no.getAttribute('tabindex')).toBe('0')
    fireEvent.keyDown(no, { key: 'Enter' })
    expect(no.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('fluxo-detalhe').textContent).toMatch(/Salário identificado/)
    fireEvent.keyDown(no, { key: ' ' })
    expect(no.getAttribute('aria-pressed')).toBe('false')
    const tabela = document.querySelector('.fx__tabela table')!.textContent!
    expect(tabela).toMatch(/Salário identificado/)
    expect(tabela).toMatch(/R\$ 17\.000,00/)
    expect(tabela).toMatch(/Resultado do mês/)
  })

  it('sem cobertura, sem movimento, não fecha e falha de leitura: cada um declarado, nenhum vira zero', async () => {
    instalarApi(positivo({ temCobertura: false }))
    const { unmount } = render(<FluxoDoDinheiro periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('fluxo-sem-dados'))
    expect(screen.getByTestId('fluxo-sem-dados').textContent).toMatch(/não significa R\$ 0,00/)
    unmount()
    instalarApi(positivo({ fechaEmCentavos: false }))
    const b = render(<FluxoDoDinheiro periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('fluxo-nao-fecha'))
    b.unmount()
    instalarApi(async () => { throw new Error('x') })
    render(<FluxoDoDinheiro periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('fluxo-indisponivel'))
  })

  it('fonte ausente: aviso de fluxo parcial; compacto não tem painel nem tabela', async () => {
    instalarApi(positivo({ fontes: { ...fontes, naBase: [...fontes.naBase, 'Itaú (cartão)'], ausentesNoMes: ['Itaú (cartão)'] } }))
    render(<FluxoDoDinheiro periodo={periodo} modo="compacto" aoAbrirMes={() => undefined} />)
    await waitFor(() => screen.getByTestId('fluxo-svg'))
    expect(screen.getByTestId('fluxo-aviso-parcial').textContent).toMatch(/Fluxo parcial.*Itaú \(cartão\)/)
    expect(screen.queryByTestId('fluxo-detalhe')).toBeNull()
    expect(document.querySelector('.fx__tabela')).toBeNull()
  })
})

/**  (concisão, fase 3): a nota repetia o subtítulo; a frase que muda a leitura fica visível e o resto vai para o "i". */
describe('FluxoDoDinheiro · nota curta', () => {
  it('"Não liga uma entrada a uma despesa específica" segue visível; o agregado e a leitura das cores ficam no "i"', async () => {
    instalarApi(positivo())
    render(<FluxoDoDinheiro periodo={periodo} modo="completo" />)
    await waitFor(() => screen.getByTestId('fluxo-svg'))
    expect(screen.getByTestId('fluxo-nota')).toHaveTextContent('Não liga uma entrada a uma despesa específica')
    expect(screen.queryByTestId('fluxo-explicacao')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('fluxo-explicacao-botao'))
    expect(screen.getByTestId('fluxo-explicacao')).toHaveTextContent('Agregado do mês')
    expect(screen.getByTestId('fluxo-explicacao')).toHaveTextContent('origens das entradas')
  })
})
