// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CartoesForaDosTotais } from './CartoesForaDosTotais'
import type { CartoesForaDosTotaisIpc } from '../../../application/ipc-contract'

/** F05 (auditoria forense Pacote 3): a tela declara, com valor e motivo, o gasto de cartão que ainda NÃO está em nenhum mês. */
const mascara = (v: string) => v
const CARTOES: CartoesForaDosTotaisIpc = {
  itens: [
    { instituicao: 'Santander', motivo: 'retida-aguardando-revisao', rotulo: 'Fatura Santander · vencimento 15/02/2026', quantidade: 0, valor: '29711.02', valorTipo: 'total-impresso' },
    { instituicao: 'Santander', motivo: 'competencia-nao-declarada', rotulo: 'Fatura Santander · vencimento 15/03/2026', quantidade: 91, valor: '16130.25', valorTipo: 'compras-lidas' },
    { instituicao: 'C6', motivo: 'competencia-c6-nao-declarada', rotulo: 'Fatura C6 · documento 1 de 3', quantidade: 32, valor: '5627.84', valorTipo: 'compras-lidas' },
    { instituicao: 'Itaú', motivo: 'ocr-aguardando-revisao', rotulo: 'Fatura Itaú (imagem) · vencimento 01/04/2026', quantidade: 77, valor: null, valorTipo: 'nao-lido' }
  ]
}

describe('CartoesForaDosTotais', () => {
  it('lista cada fatura com motivo humano, valor e tipo do valor; avisa que Saídas/Resultado NÃO incluem esses gastos', () => {
    render(<CartoesForaDosTotais cartoes={CARTOES} mascarar={mascara} onResolver={vi.fn()} />)
    const bloco = screen.getByTestId('financeiro-cartoes-fora-dos-totais')
    expect(bloco).toHaveTextContent(/as Saídas e o Resultado de qualquer mês não incluem esses gastos/i)
    expect(bloco).toHaveTextContent(/Isso não significa que não houve gasto/i)
    expect(screen.getByTestId('financeiro-cartao-fora-retida-aguardando-revisao')).toHaveTextContent('R$ 29.711,02 (total impresso na fatura)')
    expect(screen.getByTestId('financeiro-cartao-fora-competencia-nao-declarada')).toHaveTextContent('R$ 16.130,25 (compras lidas) • 91 lançamentos')
    expect(screen.getByTestId('financeiro-cartao-fora-competencia-c6-nao-declarada')).toHaveTextContent('Fatura C6 · documento 1 de 3')
    expect(screen.getByTestId('financeiro-cartao-fora-ocr-aguardando-revisao')).toHaveTextContent('valor não lido')
    expect(bloco).toHaveTextContent(/não o deduz do arquivo/i) // nunca deduz o mês
  })

  it('"Resolver em Pendências" leva o usuário à decisão; sem itens, nada é exibido (ausência ≠ erro)', async () => {
    const onResolver = vi.fn()
    const { rerender } = render(<CartoesForaDosTotais cartoes={CARTOES} mascarar={mascara} onResolver={onResolver} />)
    await userEvent.click(screen.getByTestId('financeiro-cartoes-fora-resolver'))
    expect(onResolver).toHaveBeenCalledTimes(1)
    rerender(<CartoesForaDosTotais cartoes={{ itens: [] }} mascarar={mascara} onResolver={onResolver} />)
    expect(screen.queryByTestId('financeiro-cartoes-fora-dos-totais')).not.toBeInTheDocument()
    rerender(<CartoesForaDosTotais cartoes={undefined} mascarar={mascara} onResolver={onResolver} />)
    expect(screen.queryByTestId('financeiro-cartoes-fora-dos-totais')).not.toBeInTheDocument()
  })

  it('valor mascarado quando o usuário oculta valores', () => {
    render(<CartoesForaDosTotais cartoes={CARTOES} mascarar={() => '•••'} onResolver={vi.fn()} />)
    expect(screen.getByTestId('financeiro-cartao-fora-retida-aguardando-revisao')).toHaveTextContent('••• (total impresso na fatura)')
    expect(screen.getByTestId('financeiro-cartao-fora-retida-aguardando-revisao')).not.toHaveTextContent('29.711,02')
  })
  it('leitura indisponível: declara que não foi possível verificar (lista vazia NÃO é "nada fora dos totais")', () => {
    render(<CartoesForaDosTotais cartoes={{ itens: [], indisponivel: true }} mascarar={mascara} onResolver={vi.fn()} />)
    expect(screen.getByTestId('financeiro-cartoes-fora-indisponivel')).toHaveTextContent('Não foi possível verificar')
    expect(screen.getByTestId('financeiro-cartoes-fora-indisponivel')).toHaveTextContent('Isso não significa que não existam')
  })
})
