// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FinanceiroMensalIpc } from '../../../application/ipc-contract'
import { SerieMensal } from './SerieMensal'
import { criarLeitorMensal } from './leituras-mensais'

const periodo = { ano: 2026, mes: 3 }
const base = {
  periodo, temCobertura: true, movimentacoesNosTotais: 2,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: { estado: 'sem-extrato-santander', totaisSantanderIndeterminados: false, totaisIncluemDocumentosNaoVigentes: false },
  competenciaC6Indeterminada: false, competenciaItauIndeterminada: false,
  fluxo: { entradasValor: '10.00', saidasValor: '5.00', resultadoValor: '5.00', ambiguosQuantidade: 0 }
} as FinanceiroMensalIpc

describe('Série financeira: apresentação fiel ao contrato mensal', () => {
  it('barras pequenas mantêm proporção e oferecem valores explícitos e acessíveis', async () => {
    const meses = [3,4,5].map((mes) => ({ ano: 2026, mes }))
    render(<SerieMensal meses={meses} selecionado={periodo} selecionar={vi.fn()} ler={async (p) => ({ ...base, periodo: p, fluxo: { ...base.fluxo, entradasValor: '0.00', saidasValor: p.mes === 3 ? '1200.00' : p.mes === 4 ? '80.00' : '30.00' } })} mascarar={(s) => s} />)
    await screen.findByRole('button', { name: /Maio de 2026 · Entradas R\$ 0,00 · Saídas R\$ 30,00/ })
    // Barras SVG (gráfico compartilhado com a Home): [entradas, saídas] por mês. Saídas de maio (30) vs março (1200) = 2,5%.
    const barras = [...document.querySelectorAll('.gf__barra')] as SVGRectElement[]
    expect(barras).toHaveLength(6)
    const alturaSaidasMarco = Number(barras[1]!.getAttribute('height'))
    const alturaSaidasMaio = Number(barras[5]!.getAttribute('height'))
    expect(alturaSaidasMaio).toBeGreaterThan(0)
    expect(alturaSaidasMaio / alturaSaidasMarco).toBeCloseTo(30 / 1200, 2)
    // "Disponível" é o padrão: o gráfico não escreve esse estado; o valor está no nome acessível de cada mês.
    expect(document.querySelector('.gf__ch')).not.toHaveTextContent('Disponível')
  })
  it('a coluna Estado só aparece quando algum mês tem estado a comunicar ("Disponível" é o padrão, não ruído)', async () => {
    const { unmount } = render(<SerieMensal meses={[periodo]} selecionado={periodo} selecionar={vi.fn()} ler={async () => base} mascarar={(s) => s} />)
    await screen.findByText('R$ 10,00', { selector: 'td' })
    expect(within(screen.getByRole('table')).queryByText('Estado')).not.toBeInTheDocument()
    unmount()
    render(<SerieMensal meses={[periodo]} selecionado={periodo} selecionar={vi.fn()} ler={async () => ({ ...base, competenciaItauIndeterminada: true })} mascarar={(s) => s} />)
    expect(await within(screen.getByRole('table')).findByText('Estado')).toBeInTheDocument()
    expect(screen.getByRole('table')).toHaveTextContent('Parcial')
  })
  it('indeterminado não é renderizado como zero, nem como barra mensurada', async () => {
    render(<SerieMensal meses={[periodo]} selecionado={periodo} selecionar={vi.fn()} ler={async () => ({ ...base, integridadePromocao: { estado: 'indeterminada' } })} mascarar={(s) => s} />)
    expect(await screen.findByText('Indeterminado — não é zero')).toBeInTheDocument()
    expect(screen.getByRole('table')).not.toHaveTextContent('R$')
    expect(document.querySelector('.gf__barra')).toBeNull() // nenhuma barra: traço tracejado, não zero
  })
  it('parcial permanece explícito e valores recebidos são mascaráveis', async () => {
    render(<SerieMensal meses={[periodo]} selecionado={periodo} selecionar={vi.fn()} ler={async () => ({ ...base, competenciaItauIndeterminada: true })} mascarar={() => '••••••'} />)
    expect(await within(screen.getByRole('table')).findByText('Parcial')).toBeInTheDocument()
    expect(screen.getByRole('table')).toHaveTextContent('••••••')
    expect(screen.getByRole('table')).not.toHaveTextContent('R$')
  })
  it('sem cobertura e erro de leitura não recebem valores inventados', async () => {
    const abril = { ano: 2026, mes: 4 }
    render(<SerieMensal meses={[periodo, abril]} selecionado={periodo} selecionar={vi.fn()} ler={async (p) => {
      if (p.mes === 4) throw new Error('leitura indisponível')
      return { ...base, temCobertura: false }
    }} mascarar={(s) => s} />)
    await within(screen.getByRole('table')).findByText('Leitura indisponível', { selector: 'td[data-estado]' })
    expect(screen.getByRole('table')).toHaveTextContent('Sem cobertura')
    expect(screen.getByRole('table')).not.toHaveTextContent('R$')
  })
  it('seleção por teclado usa o mesmo período recebido', async () => {
    const selecionar = vi.fn(), user = userEvent.setup()
    render(<SerieMensal meses={[periodo]} selecionado={periodo} selecionar={selecionar} ler={async () => base} mascarar={(s) => s} />)
    const botao = within(screen.getByRole('table')).getByRole('button', { name: 'Março de 2026' })
    botao.focus()
    await user.keyboard('{Enter}')
    expect(selecionar).toHaveBeenCalledWith(periodo)
  })
  it('consulta inicialmente só os últimos 12 meses e expande apenas sob ação explícita', async () => {
    const meses = Array.from({ length: 13 }, (_, i) => ({ ano: i < 12 ? 2025 : 2026, mes: i % 12 + 1 }))
    const consultar = vi.fn(async () => base), user = userEvent.setup()
    const ler = criarLeitorMensal(consultar)
    render(<SerieMensal meses={meses} selecionado={meses[12]!} selecionar={vi.fn()} ler={ler} mascarar={(s) => s} />)
    await screen.findByRole('button', { name: 'Ver todos os 13 meses disponíveis' })
    expect(within(screen.getByRole('table')).queryByRole('button', { name: 'Janeiro de 2025' })).not.toBeInTheDocument()
    await waitFor(() => expect(consultar).toHaveBeenCalledTimes(12))
    expect(consultar).not.toHaveBeenCalledWith(meses[0])
    await user.click(screen.getByRole('button', { name: 'Ver todos os 13 meses disponíveis' }))
    expect(within(screen.getByRole('table')).getByRole('button', { name: 'Janeiro de 2025' })).toBeInTheDocument()
    await waitFor(() => expect(consultar).toHaveBeenCalledTimes(13))
  })
  it('desmontar interrompe a fila de leituras futuras, sem tentar cancelar IPC já emitido', async () => {
    let resolver!: (r: FinanceiroMensalIpc) => void
    const ler = vi.fn(() => new Promise<FinanceiroMensalIpc>((r) => { resolver = r }))
    const tela = render(<SerieMensal meses={[periodo, { ano: 2026, mes: 4 }]} selecionado={periodo} selecionar={vi.fn()} ler={ler} mascarar={(s) => s} />)
    expect(ler).toHaveBeenCalledTimes(1)
    tela.unmount()
    resolver(base)
    await Promise.resolve()
    expect(ler).toHaveBeenCalledTimes(1)
  })
})
