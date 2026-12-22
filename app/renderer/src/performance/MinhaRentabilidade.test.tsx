// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MinhaRentabilidade } from './MinhaRentabilidade'
import type { MesRentabilidadeIpc, MinhaRentabilidadeIpc } from '../../../application/ipc-contract'

const calculada = (competencia: string, percentual: number, extra: Partial<MesRentabilidadeIpc> = {}): MesRentabilidadeIpc => ({
  competencia,
  estado: 'calculada',
  percentual,
  saldoInicial: '1000.00',
  saldoFinal: '1010.00',
  ganho: '10.00',
  fundos: [{ nomeFundo: 'FUNDO ALFA', estado: 'calculada', percentual, publicado: percentual, motivo: null, mensagem: null }],
  motivos: [],
  acumuladoNoAno: { desde: competencia, ate: competencia, meses: 1, percentual, inicioEmJaneiro: false },
  ...extra
})
const indisponivel = (competencia: string): MesRentabilidadeIpc => ({
  competencia,
  estado: 'indisponivel',
  percentual: null,
  saldoInicial: null,
  saldoFinal: null,
  ganho: null,
  fundos: [{ nomeFundo: 'FUNDO ALFA', estado: 'indisponivel', percentual: null, publicado: 1.1, motivo: 'fluxo-no-mes', mensagem: 'Houve aplicação ou resgate no mês e o documento não traz as datas.' }],
  motivos: [{ motivo: 'fluxo-no-mes', quantidade: 1, mensagem: 'Houve aplicação ou resgate no mês e o documento não traz as datas.' }],
  acumuladoNoAno: null
})
const disponivel = (meses: MesRentabilidadeIpc[]): MinhaRentabilidadeIpc => ({
  estado: 'disponivel',
  escopo: 'fundos-btg',
  foraDoEscopo: ['Renda Fixa e Ações (BTG)', 'XP', 'Ativos'],
  contas: [{ origemId: 'origem-1', contaMascarada: '•••123', meses }]
})
const instalar = (r: () => Promise<MinhaRentabilidadeIpc>) => {
  ;(window as unknown as { aureon: unknown }).aureon = { performance: { minhaRentabilidade: r } }
}

describe('MinhaRentabilidade', () => {
  it('título com escopo explícito e declaração de que a carteira inteira é indisponível', async () => {
    instalar(async () => disponivel([calculada('2026-03', 1.1)]))
    render(<MinhaRentabilidade />)
    expect(await screen.findByRole('heading', { name: 'Minha Rentabilidade — Fundos do BTG' })).toBeInTheDocument()
    const escopo = screen.getByTestId('minha-rentabilidade-escopo')
    expect(escopo).toHaveTextContent('Rentabilidade da carteira inteira: indisponível')
    expect(escopo).toHaveTextContent('Renda Fixa e Ações (BTG), XP, Ativos')
  })

  it('mês calculado: percentual, base e conferência com o publicado; acumulado declara histórico incompleto fora de janeiro', async () => {
    instalar(async () => disponivel([calculada('2026-03', 1.1)]))
    render(<MinhaRentabilidade />)
    expect(await screen.findByTestId('minha-rentabilidade-percentual')).toHaveTextContent('+1,10% em mar/2026')
    expect(screen.getByTestId('minha-rentabilidade-base')).toHaveTextContent('R$ 1.000,00')
    expect(screen.getByTestId('minha-rentabilidade-base')).toHaveTextContent('conferido com o retorno publicado')
    expect(screen.getByTestId('minha-rentabilidade-acumulado')).toHaveTextContent('histórico incompleto')
  })

  it('mês indisponível: motivo do backend, nenhum percentual e nenhum zero', async () => {
    instalar(async () => disponivel([indisponivel('2026-03')]))
    render(<MinhaRentabilidade />)
    const caixa = await screen.findByTestId('minha-rentabilidade-indisponivel')
    expect(caixa).toHaveTextContent('Rentabilidade indisponível em mar/2026')
    expect(caixa).toHaveTextContent('não traz as datas')
    expect(screen.queryByTestId('minha-rentabilidade-percentual')).toBeNull()
    expect(document.body.textContent).not.toMatch(/0,00%/)
  })

  it('troca de mês e detalhe por fundo mostrando calculado × publicado', async () => {
    instalar(async () => disponivel([calculada('2026-02', 0.9), indisponivel('2026-03')]))
    render(<MinhaRentabilidade />)
    await screen.findByTestId('minha-rentabilidade-indisponivel') // abre no mês mais recente
    await userEvent.click(screen.getByTestId('minha-rentabilidade-mes-2026-02'))
    expect(screen.getByTestId('minha-rentabilidade-percentual')).toHaveTextContent('+0,90%')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByTestId('minha-rentabilidade-detalhes-tabela')).toHaveTextContent('FUNDO ALFA')
    expect(screen.getByTestId('minha-rentabilidade-detalhes-tabela')).toHaveTextContent('+0,90%')
  })

  it('ausente, identidade bloqueada e falha são estados distintos (nunca 0%)', async () => {
    instalar(async () => ({ estado: 'ausente' }))
    const a = render(<MinhaRentabilidade />)
    expect(await screen.findByTestId('minha-rentabilidade-ausente')).toBeInTheDocument()
    a.unmount()
    instalar(async () => ({ estado: 'identidade-bloqueada', motivo: 'x' }))
    const b = render(<MinhaRentabilidade />)
    expect(await screen.findByTestId('minha-rentabilidade-identidade-bloqueada')).toBeInTheDocument()
    b.unmount()
    instalar(() => Promise.reject(new Error('x')))
    render(<MinhaRentabilidade />)
    expect(await screen.findByTestId('minha-rentabilidade-erro')).toHaveTextContent('não significa que ela seja zero')
  })

  it('privacidade: com valores ocultos os saldos não entram no DOM', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    instalar(async () => disponivel([calculada('2026-03', 1.1)]))
    const { container } = render(<MinhaRentabilidade />)
    await screen.findByTestId('minha-rentabilidade-base')
    expect(container.textContent).not.toMatch(/1\.000,00|1\.010,00/)
    localStorage.clear()
  })
})
