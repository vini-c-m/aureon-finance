// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PreviaReavaliacaoClassificacoesIpc, ResultadoReavaliacaoClassificacoesIpc } from '../../../application/ipc-contract'
import { ReavaliarClassificacoes } from './ReavaliarClassificacoes'

const COMPOSICAO = { total: 100, manual: 4, regraPadrao: 3, regraImportada: 20, baseConhecimento: 0, estrutural: 10, semClassificacao: 63 }
const PREVIA: PreviaReavaliacaoClassificacoesIpc = {
  composicao: COMPOSICAO,
  manualPreservada: 4,
  elegiveis: 96,
  novasClassificacoes: 27,
  classificacoesAlteradas: 2,
  classificacoesRetiradas: 1,
  semMudanca: 40,
  semEvidencia: 25,
  conflitos: 2,
  passariamAExcluidoDoFluxo: 1,
  deixariamDeSerExcluido: 0,
  impactoNoFluxoCentavos: 12345
}

let previa: ReturnType<typeof vi.fn>
let executar: ReturnType<typeof vi.fn>
beforeEach(() => {
  previa = vi.fn(async () => PREVIA)
  executar = vi.fn(async (): Promise<ResultadoReavaliacaoClassificacoesIpc> => ({ resultado: 'concluida', reavaliadas: 29, semMudanca: 40, manualPreservada: 4, falhas: 0, composicao: COMPOSICAO }))
  ;(window as unknown as { aureon: unknown }).aureon = { reavaliacaoClassificacao: { previa, executar } }
})
afterEach(() => cleanup())

describe('ReavaliarClassificacoes', () => {
  it('não consulta nem altera nada sozinha; a conferência é somente leitura', async () => {
    render(<ReavaliarClassificacoes />)
    expect(previa).not.toHaveBeenCalled()
    expect(executar).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('reavaliar-conferir'))
    expect(await screen.findByTestId('reavaliar-previa')).toBeInTheDocument()
    expect(executar).not.toHaveBeenCalled()
  })

  it('mostra o que mudaria, o que é preservado e a composição por fonte', async () => {
    render(<ReavaliarClassificacoes />)
    await userEvent.click(screen.getByTestId('reavaliar-conferir'))
    expect(await screen.findByTestId('reavaliar-novas')).toHaveTextContent('27')
    expect(screen.getByTestId('reavaliar-alteradas')).toHaveTextContent('2')
    expect(screen.getByTestId('reavaliar-manual')).toHaveTextContent('Decisões suas preservadas: 4')
    expect(screen.getByTestId('reavaliar-retiradas')).toHaveTextContent('nenhuma regra atual a sustenta): 1')
    expect(screen.getByTestId('reavaliar-conflitos')).toHaveTextContent('2')
    expect(screen.getByTestId('reavaliar-fluxo')).toHaveTextContent('1 sairiam das entradas/saídas')
    expect(screen.getByTestId('reavaliar-composicao')).toHaveTextContent('regra padrão do Aureon: 3')
    expect(screen.getByTestId('reavaliar-composicao')).toHaveTextContent('referência importada: 20')
  })

  it('exige confirmação explícita antes de executar e mostra o resultado', async () => {
    render(<ReavaliarClassificacoes />)
    await userEvent.click(screen.getByTestId('reavaliar-conferir'))
    const botao = await screen.findByTestId('reavaliar-executar')
    expect(botao).toBeDisabled()
    await userEvent.click(screen.getByTestId('reavaliar-confirmacao'))
    await userEvent.click(botao)
    await waitFor(() => expect(executar).toHaveBeenCalledWith({ confirmar: true }))
    expect(await screen.findByTestId('reavaliar-resultado')).toHaveTextContent('29 lançamentos atualizados')
    expect(screen.getByTestId('reavaliar-resultado-falhas')).toHaveTextContent('0')
  })

  it('sem nada a mudar, não oferece executar', async () => {
    previa.mockResolvedValueOnce({ ...PREVIA, novasClassificacoes: 0, classificacoesAlteradas: 0, classificacoesRetiradas: 0 })
    render(<ReavaliarClassificacoes />)
    await userEvent.click(screen.getByTestId('reavaliar-conferir'))
    expect(await screen.findByTestId('reavaliar-mensagem')).toHaveTextContent('Nada a mudar')
    expect(screen.queryByTestId('reavaliar-executar')).not.toBeInTheDocument()
  })

  it('durante uma importação em andamento a execução é recusada com mensagem clara', async () => {
    executar.mockResolvedValueOnce({ resultado: 'recusada', motivo: 'importacao-em-andamento' })
    render(<ReavaliarClassificacoes />)
    await userEvent.click(screen.getByTestId('reavaliar-conferir'))
    await userEvent.click(await screen.findByTestId('reavaliar-confirmacao'))
    await userEvent.click(screen.getByTestId('reavaliar-executar'))
    expect(await screen.findByRole('alert')).toHaveTextContent('importação em andamento')
  })

  it('falha na conferência não altera nada e informa', async () => {
    previa.mockRejectedValueOnce(new Error('x'))
    render(<ReavaliarClassificacoes />)
    await userEvent.click(screen.getByTestId('reavaliar-conferir'))
    expect(await screen.findByTestId('reavaliar-falha')).toHaveTextContent('Nada foi alterado')
  })
})
