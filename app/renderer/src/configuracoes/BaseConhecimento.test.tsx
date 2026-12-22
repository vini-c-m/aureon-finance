// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { EstadoBaseConhecimentoIpc, ExecucaoAtivacaoIpc, ResultadoBaseConhecimentoIpc } from '../../../application/ipc-contract'
import { BaseConhecimento } from './BaseConhecimento'

const BASE: EstadoBaseConhecimentoIpc = { situacao: 'sem-pacote', versaoAtiva: null, versaoDisponivel: null, instaladaEm: null, podeReverter: false, conflitosAbertos: 0 }
const SEM_CHAVE: EstadoBaseConhecimentoIpc = { ...BASE, situacao: 'sem-chave', versaoDisponivel: 9 }
const INSTALADA: EstadoBaseConhecimentoIpc = { ...BASE, situacao: 'instalada', versaoAtiva: 1, versaoDisponivel: 1, instaladaEm: '2026-10-20T12:00:00.000Z', podeReverter: true, conflitosAbertos: 3 }

let estado: ReturnType<typeof vi.fn>
let reverter: ReturnType<typeof vi.fn>

function api(e: EstadoBaseConhecimentoIpc, historico: () => Promise<ExecucaoAtivacaoIpc[]> = async () => []) {
  estado = vi.fn(async () => e)
  reverter = vi.fn(async (): Promise<ResultadoBaseConhecimentoIpc> => ({ ok: true, mensagem: 'A base de conhecimento foi desativada.', estado: BASE }))
  ;(window as unknown as { aureon: unknown }).aureon = { baseConhecimento: { estado, reverter, historico, aoMudar: () => () => undefined } }
}

beforeEach(() => api(BASE))
afterEach(() => cleanup())

describe('BaseConhecimento', () => {
  it('sem pacote e sem versão ativa: não aparece (instalador genérico)', async () => {
    const { container } = render(<BaseConhecimento />)
    await waitFor(() => expect(estado).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('sem ativação: nenhum campo de senha ou código; instalador sem a chave da base diz isso como erro, sem pedir nada', async () => {
    api(SEM_CHAVE)
    render(<BaseConhecimento />)
    expect(await screen.findByTestId('base-situacao')).toHaveTextContent('não traz a chave')
    expect(document.querySelector('input[type="password"]')).toBeNull()
    expect(screen.queryByTestId('base-ativacao-campo')).toBeNull()
    expect(screen.queryByTestId('base-codigo')).toBeNull()
  })

  it('histórico das instalações vem de baseConhecimento.historico (sem a antiga ponte de ativação)', async () => {
    const historico = vi.fn(async () => [{ id: 1, versao: 9, iniciadaEm: '2026-11-19T12:00:00.000Z', concluidaEm: '2026-11-19T12:00:01.000Z', estado: 'concluida' as const, etapaConcluida: 'patrimonio', backupCriado: true, chaveGravada: true, reavaliadas: 0, preservadas: 0, posicoes: 0, falhas: 0, retomadas: 0 }])
    api(INSTALADA, historico)
    render(<BaseConhecimento />)
    expect(await screen.findByTestId('base-historico-ativacoes')).toHaveTextContent('Histórico de instalações (1)')
    expect(screen.getByTestId('base-historico-linha')).toHaveTextContent('versão 9')
  })

  it('instalada: mostra versão e pontos para decisão, e a reversão exige confirmação', async () => {
    api(INSTALADA)
    render(<BaseConhecimento />)
    expect(await screen.findByTestId('base-situacao')).toHaveTextContent('Versão 1 ativa')
    expect(screen.getByTestId('base-situacao')).toHaveTextContent('3 pontos')
    const botao = screen.getByTestId('base-reverter')
    expect(botao).toBeDisabled()
    await userEvent.click(screen.getByTestId('base-reverter-confirmacao'))
    await userEvent.click(botao)
    await waitFor(() => expect(reverter).toHaveBeenCalledWith({ confirmar: true }))
    expect(await screen.findByTestId('base-mensagem')).toHaveTextContent('desativada')
  })

  it('recusa da reversão aparece como alerta e nada vira sucesso', async () => {
    api(INSTALADA)
    reverter.mockResolvedValueOnce({ ok: false, mensagem: 'Não foi possível voltar à versão anterior. Nada foi alterado.', estado: INSTALADA })
    render(<BaseConhecimento />)
    await userEvent.click(await screen.findByTestId('base-reverter-confirmacao'))
    await userEvent.click(screen.getByTestId('base-reverter'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Nada foi alterado')
  })
})
