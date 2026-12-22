// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AvisosDoMes } from './AvisosDoMes'
import { QualidadeDoMes } from './QualidadeDoMes'
import type { FinanceiroMensalIpc } from '../../../application/ipc-contract'

/** O mesmo resumo do mês produz os MESMOS avisos nas duas telas — o chip de qualidade nunca diz "Sem avisos" numa e "Dados parciais" na outra. Dados inventados. */
const resumo = {
  fontesDoMes: { noMes: ['C6 (conta)'], naBase: ['C6 (conta)', 'Itaú (cartão)'], ausentesNoMes: ['Itaú (cartão)'] },
  cartoesForaDosTotais: undefined,
  integridadePromocao: { estado: 'completa' },
  integridadeCartao: { estado: 'ok', alertas: [{ tipo: 'pagamento-sem-vinculo-confirmado', quantidade: 2, valor: '100.00' }] },
  competenciaItauIndeterminada: false
} as unknown as FinanceiroMensalIpc

const tela = (prefixo: string) =>
  render(
    <QualidadeDoMes testId={`${prefixo}-qualidade`}>
      <AvisosDoMes resumo={resumo} prefixo={prefixo} mascarar={(v) => v} onResolverCartoes={() => {}} onAbrirPendencias={() => {}} />
    </QualidadeDoMes>
  )

describe('AvisosDoMes', () => {
  it('Resumo e Movimentações contam os mesmos avisos para o mesmo mês', () => {
    tela('financeiro')
    tela('movimentacoes')
    expect(screen.getByTestId('financeiro-qualidade')).toHaveAttribute('data-qualidade', 'parcial')
    expect(screen.getByTestId('movimentacoes-qualidade')).toHaveAttribute('data-qualidade', 'parcial')
    expect(screen.getByTestId('financeiro-qualidade-chip')).toHaveTextContent('(2)')
    expect(screen.getByTestId('movimentacoes-qualidade-chip')).toHaveTextContent('(2)')
    expect(screen.getByTestId('movimentacoes-fontes-do-mes')).toBeInTheDocument()
    expect(screen.getByTestId('movimentacoes-integridade-cartao')).toBeInTheDocument()
  })

  it('sem nada a avisar, nenhuma das duas telas inventa aviso', () => {
    const limpo = { ...resumo, fontesDoMes: { noMes: [], naBase: [], ausentesNoMes: [] }, integridadeCartao: { estado: 'ok', alertas: [] } } as unknown as FinanceiroMensalIpc
    render(
      <QualidadeDoMes testId="movimentacoes-qualidade">
        <AvisosDoMes resumo={limpo} prefixo="movimentacoes" mascarar={(v) => v} onResolverCartoes={() => {}} onAbrirPendencias={() => {}} />
      </QualidadeDoMes>
    )
    expect(screen.getByTestId('movimentacoes-qualidade')).toHaveAttribute('data-qualidade', 'sem-avisos')
  })
})
