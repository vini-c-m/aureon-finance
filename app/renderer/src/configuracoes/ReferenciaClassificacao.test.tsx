// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ResultadoAplicarComplementoIpc, SelecaoComplementoClassificacaoIpc } from '../../../application/ipc-contract'
import { ReferenciaClassificacao } from './ReferenciaClassificacao'

const VALIDO: SelecaoComplementoClassificacaoIpc = {
  resultado: 'valido',
  resumo: { regras: 5, extensoesTaxonomia: 1, mapeamentos: 2, ignoradas: 3, motivosIgnoradas: [{ motivo: 'palavra-curta', quantidade: 2 }, { motivo: 'incompleta', quantidade: 1 }] }
}
const APLICADO: ResultadoAplicarComplementoIpc = { resultado: 'aplicado', regrasNovas: 4, regrasAtualizadas: 0, regrasJaExistentes: 1, regrasEmRevisao: 1, mapeamentosNovos: 2, categoriasNovas: 1, podemSerReavaliados: 12, arquivoGuardado: true }

let estado: ReturnType<typeof vi.fn>
let selecionar: ReturnType<typeof vi.fn>
let aplicar: ReturnType<typeof vi.fn>
beforeEach(() => {
  estado = vi.fn(async () => ({ importacaoDisponivel: true, regrasAtivas: 0, regrasEmRevisao: 0, complementoGuardado: null }))
  selecionar = vi.fn(async (): Promise<SelecaoComplementoClassificacaoIpc> => VALIDO)
  aplicar = vi.fn(async (): Promise<ResultadoAplicarComplementoIpc> => APLICADO)
  ;(window as unknown as { aureon: unknown }).aureon = { referenciaClassificacao: { estado, selecionar, aplicar } }
})
afterEach(() => cleanup())

describe('ReferenciaClassificacao', () => {
  it('informa a ausência de referência em linguagem simples, sem JSON nem pastas internas', async () => {
    const { container } = render(<ReferenciaClassificacao />)
    expect(await screen.findByTestId('referencia-estado')).toHaveTextContent('Nenhuma referência carregada ainda')
    expect(container.textContent).not.toMatch(/json|userData|pasta interna/i)
    expect(aplicar).not.toHaveBeenCalled()
  })

  it('escolher só confere: mostra o que entra e o que é ignorado, e o botão exige confirmação', async () => {
    render(<ReferenciaClassificacao />)
    await userEvent.click(await screen.findByTestId('referencia-escolher'))
    expect(await screen.findByTestId('referencia-conferencia-regras')).toHaveTextContent('5')
    expect(screen.getByTestId('referencia-conferencia-ignoradas')).toHaveTextContent('3')
    expect(screen.getByTestId('referencia-conferencia-motivos')).toHaveTextContent('2 com palavra de busca curta demais')
    expect(screen.getByTestId('referencia-aplicar')).toBeDisabled()
    expect(aplicar).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('referencia-confirmacao'))
    expect(screen.getByTestId('referencia-aplicar')).toBeEnabled()
  })

  it('aplica após confirmar e informa regras novas, em revisão e lançamentos que podem ser reavaliados', async () => {
    const onAplicou = vi.fn()
    render(<ReferenciaClassificacao onAplicou={onAplicou} />)
    await userEvent.click(await screen.findByTestId('referencia-escolher'))
    await userEvent.click(await screen.findByTestId('referencia-confirmacao'))
    await userEvent.click(screen.getByTestId('referencia-aplicar'))
    expect(aplicar).toHaveBeenCalledWith({ confirmar: true })
    expect(await screen.findByTestId('referencia-resultado')).toHaveTextContent('4 novas')
    expect(screen.getByTestId('referencia-resultado-revisao')).toHaveTextContent('1')
    expect(screen.getByTestId('referencia-resultado-reavaliar')).toHaveTextContent('12')
    expect(onAplicou).toHaveBeenCalled()
    expect(estado).toHaveBeenCalledTimes(2) // recarrega o estado depois de aplicar
  })

  it('arquivo inválido: mensagem clara, sem botão de aplicar, e promete que nada foi alterado', async () => {
    selecionar.mockResolvedValueOnce({ resultado: 'invalido', motivo: 'versao-nao-suportada' })
    render(<ReferenciaClassificacao />)
    await userEvent.click(await screen.findByTestId('referencia-escolher'))
    expect(await screen.findByTestId('referencia-invalido')).toHaveTextContent(/outra versão do Aureon.*Nenhuma regra foi alterada/)
    expect(screen.queryByTestId('referencia-aplicar')).toBeNull()
  })

  it('cancelar o seletor não muda nada; falha do aplicativo vira mensagem e não aplica', async () => {
    selecionar.mockResolvedValueOnce({ resultado: 'cancelado' })
    render(<ReferenciaClassificacao />)
    await userEvent.click(await screen.findByTestId('referencia-escolher'))
    expect(screen.queryByTestId('referencia-conferencia')).toBeNull()
    expect(screen.queryByTestId('referencia-invalido')).toBeNull()
    selecionar.mockRejectedValueOnce(new Error('x'))
    await userEvent.click(screen.getByTestId('referencia-escolher'))
    expect(await screen.findByTestId('referencia-falha')).toHaveTextContent('Nada foi alterado')
  })

  it('importação em andamento: recusa explicada, nada aplicado', async () => {
    aplicar.mockResolvedValueOnce({ resultado: 'recusada', motivo: 'importacao-em-andamento' })
    render(<ReferenciaClassificacao />)
    await userEvent.click(await screen.findByTestId('referencia-escolher'))
    await userEvent.click(await screen.findByTestId('referencia-confirmacao'))
    await userEvent.click(screen.getByTestId('referencia-aplicar'))
    expect(await screen.findByTestId('referencia-recusada')).toHaveTextContent('importação em andamento')
  })

  it('aplicativo distribuído: sem botão nem texto de importação; orienta a editar categorias e corrigir lançamentos', async () => {
    estado.mockResolvedValue({ importacaoDisponivel: false, regrasAtivas: 0, regrasEmRevisao: 0, complementoGuardado: null })
    const { container } = render(<ReferenciaClassificacao />)
    expect(await screen.findByTestId('referencia-aprovadas')).toHaveTextContent('As regras aprovadas já fazem parte do Aureon')
    expect(screen.getByTestId('referencia-aprovadas')).toHaveTextContent('o Aureon aprende com a sua correção')
    expect(screen.queryByTestId('referencia-escolher')).toBeNull()
    expect(screen.queryByTestId('referencia-estado')).toBeNull()
    expect(container.textContent).not.toMatch(/importa|planilha|arquivo de regras|json/i)
    expect(selecionar).not.toHaveBeenCalled()
    expect(aplicar).not.toHaveBeenCalled()
  })

  it('backend recusa (indisponível) mesmo que a tela esteja aberta: nada é conferido nem aplicado', async () => {
    selecionar.mockResolvedValueOnce({ resultado: 'indisponivel' })
    estado.mockResolvedValueOnce({ importacaoDisponivel: true, regrasAtivas: 0, regrasEmRevisao: 0, complementoGuardado: null }).mockResolvedValue({ importacaoDisponivel: false, regrasAtivas: 0, regrasEmRevisao: 0, complementoGuardado: null })
    render(<ReferenciaClassificacao />)
    await userEvent.click(await screen.findByTestId('referencia-escolher'))
    expect(await screen.findByTestId('referencia-aprovadas')).toBeInTheDocument()
    expect(screen.queryByTestId('referencia-conferencia')).toBeNull()
    expect(aplicar).not.toHaveBeenCalled()
  })
})
