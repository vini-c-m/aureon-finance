// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Explicacao } from './Explicacao'
import { LeituraIndisponivel } from './LeituraIndisponivel'
import { Selo } from './Selo'

/** Selo sempre com texto, explicação por clique e teclado, leitura indisponível com o significado da própria mensagem. */
describe('Selo', () => {
  it('sempre tem texto legível (nunca só cor) e o glifo é decorativo', () => {
    render(<Selo tipo="conceito" testId="s">não é rendimento</Selo>)
    const selo = screen.getByTestId('s')
    expect(selo).toHaveTextContent('não é rendimento')
    expect(selo.querySelector('[aria-hidden="true"]')).not.toBeNull()
    expect(selo).toHaveClass('selo-ui--conceito')
  })
})

describe('Explicacao', () => {
  it('fechada não põe o texto na tela; abre por clique e fecha clicando fora', async () => {
    const user = userEvent.setup()
    render(<><Explicacao rotulo="Como ler este valor" testId="ex"><p>Texto completo</p></Explicacao><button type="button">fora</button></>)
    const botao = screen.getByRole('button', { name: 'Como ler este valor' })
    expect(botao).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Texto completo')).not.toBeInTheDocument()
    await user.click(botao)
    expect(botao).toHaveAttribute('aria-expanded', 'true')
    const balao = screen.getByTestId('ex')
    expect(balao).toHaveTextContent('Texto completo')
    expect(botao).toHaveAttribute('aria-controls', balao.id)
    expect(balao).toHaveAttribute('role', 'dialog')
    await user.click(screen.getByRole('button', { name: 'fora' }))
    expect(screen.queryByTestId('ex')).not.toBeInTheDocument()
  })

  it('abre por teclado (Enter), recebe o foco e Esc fecha devolvendo o foco ao botão, sem propagar o Esc', async () => {
    const user = userEvent.setup()
    const aoTeclarNaJanela = vi.fn()
    window.addEventListener('keydown', aoTeclarNaJanela)
    render(<Explicacao rotulo="Por que não é rendimento" testId="ex"><p>Inclui aportes.</p></Explicacao>)
    const botao = screen.getByRole('button', { name: 'Por que não é rendimento' })
    botao.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('ex')).toHaveFocus()
    aoTeclarNaJanela.mockClear()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('ex')).not.toBeInTheDocument()
    expect(botao).toHaveFocus()
    expect(aoTeclarNaJanela).not.toHaveBeenCalled()
    window.removeEventListener('keydown', aoTeclarNaJanela)
  })

  it('Tab dentro do balão fecha e volta ao botão (o foco nunca se perde no fim da página)', async () => {
    const user = userEvent.setup()
    render(<Explicacao rotulo="Detalhe" testId="ex"><p>x</p></Explicacao>)
    await user.click(screen.getByRole('button', { name: 'Detalhe' }))
    await user.keyboard('{Tab}')
    expect(screen.queryByTestId('ex')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Detalhe' })).toHaveFocus()
  })
})

describe('LeituraIndisponivel', () => {
  it('mantém o significado próprio da mensagem: o que falhou, o que NÃO significa e a consequência, com nova tentativa', async () => {
    const user = userEvent.setup()
    const tentar = vi.fn()
    render(
      <LeituraIndisponivel
        testId="li"
        testIdTentar="li-tentar"
        titulo="Não foi possível carregar o patrimônio."
        naoSignifica="Isso não significa patrimônio zero nem ausência de posições"
        consequencia="Nenhum valor é apresentado até a leitura funcionar."
        onTentar={tentar}
      />
    )
    const aviso = screen.getByTestId('li')
    expect(aviso).toHaveAttribute('role', 'alert')
    expect(aviso).toHaveTextContent('Não foi possível carregar o patrimônio.')
    expect(aviso).toHaveTextContent('Isso não significa patrimônio zero nem ausência de posições')
    expect(aviso).toHaveTextContent('Nenhum valor é apresentado até a leitura funcionar.')
    expect(aviso).not.toHaveTextContent('R$')
    await user.click(screen.getByTestId('li-tentar'))
    expect(tentar).toHaveBeenCalledTimes(1)
  })

  it('ausência legítima (status) não tem botão de nova tentativa', () => {
    render(<LeituraIndisponivel papel="status" testId="li" titulo="Nenhum documento tem data-base em dezembro de 2026." naoSignifica="Isso não significa patrimônio zero" />)
    expect(screen.getByTestId('li')).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument()
  })
})
