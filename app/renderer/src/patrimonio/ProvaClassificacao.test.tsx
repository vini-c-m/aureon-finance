// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ProvaClassificacaoPatrimonialIpc } from '../../../application/ipc-contract'
import { ProvaClassificacao } from './ProvaClassificacao'

const zero = { posicoes: 0, ativos: 0 }
const PROVA: ProvaClassificacaoPatrimonialIpc = {
  totalPosicoes: 10,
  provadaDuasFontes: { posicoes: 2, ativos: 1 },
  provadaUmaFonte: { posicoes: 6, ativos: 1 },
  semProva: { posicoes: 2, ativos: 1 },
  conflito: zero,
  categoriaDivergente: zero,
  semCategoria: zero
}

describe('ProvaClassificacao', () => {
  it('mostra comprovadas × total e deixa claro que classe comprovada não é a categoria aprovada', () => {
    render(<ProvaClassificacao prova={PROVA} />)
    expect(screen.getByText('8 de 10 posições')).toBeInTheDocument()
    expect(screen.getByTestId('prova-sem')).toHaveTextContent('2')
    expect(screen.getByTestId('prova-classificacao-nota')).toHaveTextContent('A categoria continua sendo a que você aprovou')
    expect(screen.getByTestId('prova-classificacao-nota')).toHaveTextContent('não quer dizer errada')
  })

  it('opções: mostra pareadas, divergentes e sem par sem somar valores', () => {
    render(<ProvaClassificacao prova={{ ...PROVA, opcoesBtg: { posicoesAtivos: 10, pareadas: 7, divergentes: 1, semPar: 2 } }} />)
    const t = screen.getByTestId('prova-opcoes-btg')
    expect(t).toHaveTextContent('7 de 10')
    expect(t).toHaveTextContent('1 têm o mesmo código com tipo, posição ou quantidade diferentes')
    expect(t).toHaveTextContent('2 sem correspondência comprovada')
    expect(t).toHaveTextContent('não entra no patrimônio informado')
  })

  it('sem opções não mostra a linha de conferência', () => {
    render(<ProvaClassificacao prova={PROVA} />)
    expect(screen.queryByTestId('prova-opcoes-btg')).toBeNull()
  })

  it('sem dados não renderiza nada', () => {
    expect(render(<ProvaClassificacao prova={undefined} />).container).toBeEmptyDOMElement()
    expect(render(<ProvaClassificacao prova={{ ...PROVA, totalPosicoes: 0 }} />).container).toBeEmptyDOMElement()
  })
})

describe('ProvaClassificacao — barra das situações', () => {
  it('desenha uma parte por situação com contagem, proporcional às posições do contrato', () => {
    render(<ProvaClassificacao prova={PROVA} />)
    const partes = screen.getByTestId('prova-classificacao-barra').querySelectorAll('span')
    expect([...partes].map((p) => p.style.flexGrow)).toEqual(['2', '6', '2'])
  })

  it('não desenha a barra quando as contagens não fecham com o total (nunca completa a imagem com dado inexistente)', () => {
    render(<ProvaClassificacao prova={{ ...PROVA, totalPosicoes: 11 }} />)
    expect(screen.queryByTestId('prova-classificacao-barra')).toBeNull()
    expect(screen.getByText('8 de 11 posições')).toBeInTheDocument()
  })
})
