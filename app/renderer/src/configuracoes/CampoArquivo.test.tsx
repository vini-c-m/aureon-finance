// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { CampoArquivo } from './CampoArquivo'

describe('CampoArquivo', () => {
  it('mantém o input real (testid), mostra o nome sem truncar e repassa o arquivo', () => {
    const onEscolher = vi.fn()
    render(<CampoArquivo rotulo="Escolher PDF" accept=".pdf" testId="campo" onEscolher={onEscolher} />)
    expect(screen.getByTestId('campo-nome')).toHaveTextContent('Nenhum arquivo escolhido')
    const arquivo = new File([new Uint8Array([1])], 'extrato-com-nome-muito-longo-2026.pdf')
    fireEvent.change(screen.getByTestId('campo'), { target: { files: [arquivo] } })
    expect(onEscolher).toHaveBeenCalledWith(arquivo)
    expect(screen.getByTestId('campo-nome')).toHaveTextContent('extrato-com-nome-muito-longo-2026.pdf')
  })
  it('desabilitado desabilita o input real', () => {
    render(<CampoArquivo rotulo="Escolher PDF" accept=".pdf" testId="campo" disabled onEscolher={vi.fn()} />)
    expect(screen.getByTestId('campo')).toBeDisabled()
  })
})
