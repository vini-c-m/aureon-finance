// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntegridadePromocao } from './IntegridadePromocao'

function api(retomarPromocao: ReturnType<typeof vi.fn>) {
  ;(window as unknown as { aureon: unknown }).aureon = { integridade: { retomarPromocao } }
}

describe('IntegridadePromocao — caminho de recuperação do processamento pendente', () => {
  it('estado completo não mostra nada', () => {
    const { container } = render(<IntegridadePromocao integridade={{ estado: 'completa' }} testId="x" onRetomado={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('processamento pendente oferece "Retomar processamento"; ao concluir informa e pede nova leitura', async () => {
    const retomar = vi.fn().mockResolvedValue({ prontasAntes: 3, promovidos: 3, falhas: 0, prontasDepois: 0, necessitaDecisao: 0 })
    api(retomar)
    const onRetomado = vi.fn()
    render(<IntegridadePromocao integridade={{ estado: 'incompleta', itensProntosNaoPromovidos: 3, abrangencia: 'global' }} testId="x" onRetomado={onRetomado} />)
    expect(screen.getByTestId('x')).toHaveTextContent('Processamento pendente')
    fireEvent.click(screen.getByTestId('x-retomar'))
    await waitFor(() => expect(screen.getByTestId('x-retomada')).toHaveTextContent('3 processados.'))
    expect(retomar).toHaveBeenCalledTimes(1)
    expect(onRetomado).toHaveBeenCalledTimes(1)
  })

  it('falha parcial nunca é apresentada como sucesso: os itens que continuam pendentes são declarados', async () => {
    api(vi.fn().mockResolvedValue({ prontasAntes: 3, promovidos: 1, falhas: 2, prontasDepois: 2, necessitaDecisao: 0 }))
    render(<IntegridadePromocao integridade={{ estado: 'incompleta', itensProntosNaoPromovidos: 3, abrangencia: 'global' }} testId="x" onRetomado={vi.fn()} />)
    fireEvent.click(screen.getByTestId('x-retomar'))
    await waitFor(() => expect(screen.getByTestId('x-retomada')).toHaveTextContent('1 processados; 2 continuam pendentes'))
  })

  it('erro na retomada: mensagem honesta e nada presumido', async () => {
    api(vi.fn().mockRejectedValue(new Error('x')))
    const onRetomado = vi.fn()
    render(<IntegridadePromocao integridade={{ estado: 'incompleta', itensProntosNaoPromovidos: 1, abrangencia: 'global' }} testId="x" onRetomado={onRetomado} />)
    fireEvent.click(screen.getByTestId('x-retomar'))
    await waitFor(() => expect(screen.getByTestId('x-retomada')).toHaveTextContent('Não foi possível retomar agora; nada foi alterado.'))
  })

  it('sem callback de releitura o botão não é oferecido (uso informativo)', () => {
    render(<IntegridadePromocao integridade={{ estado: 'incompleta', itensProntosNaoPromovidos: 1, abrangencia: 'global' }} testId="x" />)
    expect(screen.queryByTestId('x-retomar')).toBeNull()
  })
})
