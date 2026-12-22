// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CartaoSemDetalhe, GastosPorEstabelecimento } from './OndeGastei'

/** "Onde mais gastei" e "Cartão sem detalhe" — só apresentam o DTO; privacidade nos valores; ausência não vira zero. */
const naoMascara = (t: string) => t
const mascara = () => '••••••'

describe('GastosPorEstabelecimento', () => {
  const gastos = {
    itens: [
      { nome: 'Mercado A', quantidade: 3, valor: '350.00' },
      { nome: 'Cinema', quantidade: 1, valor: '40.00' }
    ],
    outros: { quantidade: 4, valor: '25.50', estabelecimentos: 2 }
  }

  it('lista na ordem recebida, com lançamentos no plural/singular (PIX/TED também aparecem aqui, então nunca "compras") e "Outros" com a contagem de estabelecimentos', () => {
    render(<GastosPorEstabelecimento gastos={gastos} mascarar={naoMascara} />)
    expect(screen.getByTestId('financeiro-estabelecimento-0')).toHaveTextContent('Mercado A')
    expect(screen.getByTestId('financeiro-estabelecimento-0')).toHaveTextContent('3 lançamentos')
    expect(screen.getByTestId('financeiro-estabelecimento-1')).toHaveTextContent('1 lançamento')
    expect(screen.getByTestId('financeiro-estabelecimentos-outros')).toHaveTextContent('Outros (2)')
  })

  it('a barra do maior valor ocupa 100% e as demais são proporcionais', () => {
    render(<GastosPorEstabelecimento gastos={gastos} mascarar={naoMascara} />)
    const largura = (id: string) => (screen.getByTestId(id).querySelector('.fin-barras__barra') as HTMLElement).style.width
    expect(largura('financeiro-estabelecimento-0')).toBe('100%')
    expect(largura('financeiro-estabelecimento-1')).toBe('11%')
  })

  it('valores passam pela máscara de privacidade', () => {
    render(<GastosPorEstabelecimento gastos={gastos} mascarar={mascara} />)
    expect(screen.getByTestId('financeiro-estabelecimento-0')).toHaveTextContent('••••••')
    expect(screen.getByTestId('financeiro-estabelecimento-0')).not.toHaveTextContent('350')
  })

  it('sem estabelecimentos: não desenha o bloco', () => {
    const { container } = render(<GastosPorEstabelecimento gastos={{ itens: [], outros: null }} mascarar={naoMascara} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('CartaoSemDetalhe', () => {
  const dados = { quantidade: 2, valor: '750.00', itens: [{ data: '2026-03-10', instituicao: 'C6', valor: '50.00' }, { data: '2026-03-12', instituicao: 'C6', valor: '700.00' }] }

  it('explica que o gasto não está detalhado, lista os pagamentos e nunca fala em ajuste de totais', () => {
    render(<CartaoSemDetalhe dados={dados} mascarar={naoMascara} />)
    expect(screen.getByTestId('financeiro-cartao-sem-detalhe')).toHaveTextContent('2 pagamentos')
    expect(screen.getByTestId('financeiro-cartao-sem-detalhe')).toHaveTextContent('não entra nas categorias')
    expect(screen.getByTestId('financeiro-cartao-sem-detalhe-1')).toHaveTextContent('C6')
  })

  it('sem pagamento sem detalhe (ou leitura indisponível) não desenha nada', () => {
    expect(render(<CartaoSemDetalhe dados={{ quantidade: 0, valor: '0.00', itens: [] }} mascarar={naoMascara} />).container).toBeEmptyDOMElement()
    expect(render(<CartaoSemDetalhe dados={null} mascarar={naoMascara} />).container).toBeEmptyDOMElement()
    expect(render(<CartaoSemDetalhe dados={undefined} mascarar={naoMascara} />).container).toBeEmptyDOMElement()
  })

  it('valores mascarados', () => {
    render(<CartaoSemDetalhe dados={dados} mascarar={mascara} />)
    expect(screen.getByTestId('financeiro-cartao-sem-detalhe')).not.toHaveTextContent('750')
  })
})
