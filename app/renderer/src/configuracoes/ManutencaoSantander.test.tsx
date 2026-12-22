// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ManutencaoSantander } from './ManutencaoSantander'
import type { PreviaManutencaoSantanderIpc, ResultadoManutencaoSantanderIpc } from '../../../application/ipc-contract'

/** Manutenção do backfill Santander: a UI só apresenta o que o backend devolve; gravação exige confirmação explícita. */
const PRONTIDAO = { semEscopo: 1, naoAvaliados: 0, emConflito: 0, decisoesEmDocumentoNaoVigente: 0 }
const previa = (p: Partial<PreviaManutencaoSantanderIpc> = {}): PreviaManutencaoSantanderIpc => ({
  estado: 'pronta',
  documentoConfere: true,
  semEscopo: 1,
  elegiveis: 1,
  bloqueados: 0,
  prontidao: PRONTIDAO,
  mensagem: 'O arquivo confere.',
  efeitoEsperado: ['Será criado um backup verificado do banco antes de qualquer gravação.'],
  impressao: 'b'.repeat(32),
  ...p
})
const concluido: ResultadoManutencaoSantanderIpc = {
  resultado: 'concluido',
  mensagem: 'Cobertura registrado e verificado.',
  gravados: 1,
  falhas: 0,
  idempotente: true,
  movimentacoesEClassificacoesIguais: true,
  totaisIguais: true,
  vigencia: { registrado: 0, vigente: 1, substituido: 0, equivalente: 0, contido: 0, conflito: 0 },
  prontidao: { semEscopo: 0, naoAvaliados: 0, emConflito: 0, decisoesEmDocumentoNaoVigente: 0 },
  backup: { criado: true, verificado: true, arquivo: 'aureon-antes-backfill-santander-x.db', hash: 'c'.repeat(16), chaveInstalacao: 'copiada' }
}

const previaMock = vi.fn()
const executarMock = vi.fn()
beforeEach(() => {
  previaMock.mockReset()
  executarMock.mockReset()
  ;(window as unknown as { aureon: unknown }).aureon = { manutencaoSantander: { previa: previaMock, executar: executarMock } }
})

const arquivo = () => new File([new Uint8Array([1, 2, 3])], 'qualquer.pdf', { type: 'application/pdf' })
async function escolher() {
  render(<ManutencaoSantander />)
  fireEvent.change(screen.getByTestId('manutencao-santander-arquivo'), { target: { files: [arquivo()] } })
  await waitFor(() => expect(previaMock).toHaveBeenCalled())
}

describe('ManutencaoSantander', () => {
  it('prévia pronta: mostra contagens e efeito; gravar só depois da confirmação; envia token e confirmar:true', async () => {
    previaMock.mockResolvedValue(previa())
    executarMock.mockResolvedValue(concluido)
    await escolher()
    expect(await screen.findByTestId('manutencao-santander-elegiveis')).toHaveTextContent('1')
    expect(screen.getByTestId('manutencao-santander-efeito')).toHaveTextContent('backup verificado')
    expect(screen.getByTestId('manutencao-santander-executar')).toBeDisabled()
    fireEvent.click(screen.getByTestId('manutencao-santander-confirmacao'))
    fireEvent.click(screen.getByTestId('manutencao-santander-executar'))
    await waitFor(() => expect(executarMock).toHaveBeenCalledTimes(1))
    const enviado = executarMock.mock.calls[0]![0] as { impressaoEsperada: string; confirmar: boolean; bytes: Uint8Array }
    expect(enviado).toMatchObject({ impressaoEsperada: 'b'.repeat(32), confirmar: true })
    expect(enviado.bytes).toBeInstanceOf(Uint8Array)
    expect(await screen.findByTestId('manutencao-santander-resultado')).toHaveAttribute('data-resultado', 'concluido')
    expect(screen.getByTestId('manutencao-santander-prontidao')).toHaveTextContent('sem cobertura registrada 0, não avaliados 0, em conflito 0, correções não reconhecidas 0')
    expect(screen.queryByTestId('manutencao-santander-executar')).toBeNull() // a prévia foi consumida
  })

  it.each(['documento-nao-confere', 'chave-ausente', 'bloqueada', 'nada-a-fazer', 'erro'] as const)('estado %s: sem botão de gravar', async (estado) => {
    previaMock.mockResolvedValue(previa({ estado, documentoConfere: false, impressao: undefined, efeitoEsperado: [], mensagem: 'Nada foi alterado.' }))
    await escolher()
    await screen.findByTestId('manutencao-santander-previa')
    expect(screen.getByTestId('manutencao-santander-previa')).toHaveAttribute('data-estado', estado)
    expect(screen.queryByTestId('manutencao-santander-executar')).toBeNull()
    expect(executarMock).not.toHaveBeenCalled()
  })

  it('recusa do servidor é mostrada como erro, sem afirmar sucesso', async () => {
    previaMock.mockResolvedValue(previa())
    executarMock.mockResolvedValue({ resultado: 'recusado', motivo: 'estado-mudou', mensagem: 'O estado mudou. Nada foi alterado.' } satisfies ResultadoManutencaoSantanderIpc)
    await escolher()
    fireEvent.click(await screen.findByTestId('manutencao-santander-confirmacao'))
    fireEvent.click(screen.getByTestId('manutencao-santander-executar'))
    const r = await screen.findByTestId('manutencao-santander-resultado')
    expect(r).toHaveAttribute('data-resultado', 'recusado')
    expect(r).toHaveTextContent('Nada foi alterado')
    expect(screen.queryByTestId('manutencao-santander-gravados')).toBeNull()
  })

  it('falha de IPC na prévia: mensagem segura e nada é gravado', async () => {
    previaMock.mockRejectedValue(new Error('detalhe técnico'))
    render(<ManutencaoSantander />)
    fireEvent.change(screen.getByTestId('manutencao-santander-arquivo'), { target: { files: [arquivo()] } })
    expect(await screen.findByTestId('manutencao-santander-falha')).toHaveTextContent('Nada foi alterado')
    expect(screen.getByTestId('manutencao-santander-falha')).not.toHaveTextContent('detalhe técnico')
    expect(executarMock).not.toHaveBeenCalled()
  })
})
