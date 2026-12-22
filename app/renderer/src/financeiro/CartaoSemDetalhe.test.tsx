// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { CartaoSemDetalhe } from './OndeGastei'

/** "Cartão sem detalhe" fica separado das Saídas, com o resultado após esse valor. Valores sintéticos. */
const base = { quantidade: 1, valor: '750.00', itens: [{ data: '2026-03-10', instituicao: 'C6', valor: '750.00' }] }
const semMascara = (t: string) => t
afterEach(() => cleanup())

describe('Cartão sem detalhe', () => {
  it('mostra o resultado após o valor sem detalhe e avisa que pode incluir investimento', () => {
    render(<CartaoSemDetalhe dados={{ ...base, resultadoAposCartao: '-750.00', aConferir: { quantidade: 0, valor: '0.00' } }} mascarar={semMascara} />)
    const linha = screen.getByTestId('financeiro-resultado-apos-cartao')
    expect(linha.textContent).toContain('Resultado após cartão sem detalhe')
    expect(linha.textContent).toContain('750')
    expect(linha.textContent).toContain('investimento')
    expect(screen.queryByTestId('financeiro-cartao-a-conferir')).toBeNull()
  })

  it('valor mascarado continua mascarado no resultado', () => {
    render(<CartaoSemDetalhe dados={{ ...base, resultadoAposCartao: '-750.00' }} mascarar={() => '•••'} />)
    expect(screen.getByTestId('financeiro-resultado-apos-cartao').textContent).toContain('•••')
    expect(screen.getByTestId('financeiro-resultado-apos-cartao').textContent).not.toContain('750')
  })

  it('só pagamentos a conferir: aparece o aviso, sem declarar valor sem detalhe', () => {
    render(<CartaoSemDetalhe dados={{ quantidade: 0, valor: '0.00', itens: [], aConferir: { quantidade: 2, valor: '750.00' } }} mascarar={semMascara} />)
    expect(screen.getByTestId('financeiro-cartao-a-conferir').textContent).toContain('2 pagamentos de cartão')
    expect(screen.queryByTestId('financeiro-cartao-sem-detalhe')).toBeNull()
  })

  it('sem pagamentos: nada aparece', () => {
    const { container } = render(<CartaoSemDetalhe dados={{ quantidade: 0, valor: '0.00', itens: [], aConferir: { quantidade: 0, valor: '0.00' } }} mascarar={semMascara} />)
    expect(container.textContent).toBe('')
  })
})
