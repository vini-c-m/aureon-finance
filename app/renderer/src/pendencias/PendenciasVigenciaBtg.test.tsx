// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Pendencias } from './Pendencias'
import type { ConflitoVigenciaBtgIpc, PendenciasVigenciaBtgIpc, ResultadoVigenciaBtgIpc } from '../../../application/ipc-contract'

/**
 * QA-BTG-01 — o conflito de vigência dos extratos BTG aparece em Pendências como decisão resolúvel e a tela NUNCA declara
 * "Tudo certo" enquanto houver conflito. O renderer só apresenta o que o backend devolveu e devolve a decisão com o token opaco.
 */
const ITENS_VAZIO = { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] }

const conflito = (p: Partial<ConflitoVigenciaBtgIpc> = {}): ConflitoVigenciaBtgIpc => ({
  ref: 'c1',
  conta: 'Conta BTG 1',
  periodoInicio: '2026-03-01',
  periodoFim: '2026-03-31',
  emitidoEm: '2026-04-16 14:47',
  motivo: 'emissao-empatada',
  creditosNoExtrato: 3,
  diasDivergentes: 2,
  vigentesSobrepostos: [{ periodoInicio: '2026-03-01', periodoFim: '2026-03-31', emitidoEm: '2026-04-16 14:47' }],
  podeAdotar: true,
  motivoNaoAdotar: null,
  impressao: 'a'.repeat(32),
  ...p
})

let btg: PendenciasVigenciaBtgIpc
const aplicar = vi.fn<(i: unknown) => Promise<ResultadoVigenciaBtgIpc>>()
const ler = vi.fn<() => Promise<PendenciasVigenciaBtgIpc>>()

function configurar() {
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: { documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]) },
    pendencias: { resumo: vi.fn().mockResolvedValue(ITENS_VAZIO), aplicarDecisao: vi.fn() },
    vigenciaSantander: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', grupos: [], filtroAtivo: false, santanderIndeterminado: false }) },
    vigenciaBtg: { pendencias: ler, aplicar }
  }
}

beforeEach(() => {
  btg = { estado: 'ok', conflitos: [conflito()] }
  ler.mockReset().mockImplementation(async () => btg)
  aplicar.mockReset().mockResolvedValue({ resultado: 'aplicado' })
  configurar()
})

describe('Pendências — vigência dos extratos BTG', () => {
  it('Pergunta em linguagem simples, impacto sem valor provisório e botões que dizem o que fazem', async () => {
    render(<Pendencias />)
    const pergunta = (await screen.findByTestId('pendencias-btg-c1-pergunta')).textContent ?? ''
    expect(pergunta).toMatch(/Recebemos duas versões do extrato BTG deste período/)
    expect(pergunta).toMatch(/Escolha qual usar/)
    const impacto = screen.getByTestId('pendencias-btg-c1-impacto').textContent ?? ''
    expect(impacto).toContain("01/03/2026 a 31/03/2026")
    expect(impacto).toMatch(/incompletos/)
    expect(impacto).toMatch(/nenhum valor provisório/)
    expect(screen.getByTestId('pendencias-btg-c1-adotar').textContent).toBe('Usar este extrato')
    expect(screen.getByTestId('pendencias-btg-c1-descartar').textContent).toBe('Manter o que já está em uso')
  })

  it('continuidade não comprovada explica a suspensão, impede adotar e permite revisar o descarte', async () => {
    btg = { estado: 'ok', conflitos: [conflito({ motivo: 'continuidade-de-chave-nao-comprovada', podeAdotar: false, motivoNaoAdotar: 'continuidade-nao-comprovada' })] }
    render(<Pendencias />)
    expect((await screen.findByTestId('pendencias-btg-c1-motivo')).textContent).toMatch(/totais BTG estão suspensos/)
    expect((screen.getByTestId('pendencias-btg-c1-adotar') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('pendencias-btg-c1-nao-adotar').textContent).toMatch(/comprovar a continuidade/)
    fireEvent.click(screen.getByTestId('pendencias-btg-c1-descartar'))
    expect(screen.getByTestId('pendencias-btg-c1-confirmacao').textContent).toMatch(/fora de todos os totais/)
    expect(aplicar).not.toHaveBeenCalled()
  })

  it('mostra o conflito com período, emissão, motivo e créditos não contabilizados; nunca "Tudo certo"', async () => {
    render(<Pendencias />)
    expect(await screen.findByTestId('pendencias-btg')).toBeTruthy()
    expect(screen.queryByTestId('pendencias-vazio')).toBeNull()
    expect(screen.getByTestId('pendencias-cabecalho').textContent).toMatch(/1 decisão precisa de você/)
    expect(screen.getByTestId('pendencias-tipos').textContent).toMatch(/1 extrato BTG em conflito/)
    expect(screen.getByTestId('pendencias-btg-cabecalho').textContent).toMatch(/1 extrato BTG em conflito de versão/)
    expect(screen.getByTestId('pendencias-btg-explicacao').textContent).toMatch(/não estão completos/)
    expect(screen.getByTestId('pendencias-btg-c1').textContent).toMatch(/01\/03\/2026 a 31\/03\/2026/)
    expect(screen.getByTestId('pendencias-btg-c1-motivo').textContent).toMatch(/mesmo minuto/)
    expect(screen.getByTestId('pendencias-btg-c1-creditos').textContent).toMatch(/3 créditos de proventos identificados neste extrato — não contabilizados/)
  })

  it('adotar exige confirmação e envia só referência opaca, impressão e decisão; depois relê o estado', async () => {
    render(<Pendencias />)
    fireEvent.click(await screen.findByTestId('pendencias-btg-c1-adotar'))
    expect(aplicar).not.toHaveBeenCalled()
    expect(screen.getByTestId('pendencias-btg-c1-confirmacao').textContent).toMatch(/substitui o extrato em uso/)

    btg = { estado: 'ok', conflitos: [] }
    fireEvent.click(screen.getByTestId('pendencias-btg-c1-confirmar'))
    await waitFor(() => expect(aplicar).toHaveBeenCalledWith({ ref: 'c1', impressao: 'a'.repeat(32), decisao: 'adotar' }))
    await waitFor(() => expect(screen.queryByTestId('pendencias-btg')).toBeNull())
    expect(ler.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('após decisão confirmada avisa o App (contagem da sidebar); recusa não avisa', async () => {
    const aoDecidir = vi.fn()
    const { unmount } = render(<Pendencias onDecisaoBtgAplicada={aoDecidir} />)
    fireEvent.click(await screen.findByTestId('pendencias-btg-c1-adotar'))
    fireEvent.click(screen.getByTestId('pendencias-btg-c1-confirmar'))
    await waitFor(() => expect(aoDecidir).toHaveBeenCalledTimes(1))
    unmount()

    const recusa = vi.fn()
    aplicar.mockResolvedValue({ resultado: 'recusado', motivo: 'recusada', mensagem: 'x', requerRevisao: false })
    render(<Pendencias onDecisaoBtgAplicada={recusa} />)
    fireEvent.click(await screen.findByTestId('pendencias-btg-c1-adotar'))
    fireEvent.click(screen.getByTestId('pendencias-btg-c1-confirmar'))
    await screen.findByTestId('pendencias-btg-c1-mensagem')
    expect(recusa).not.toHaveBeenCalled()
  })

  it('descartar também exige confirmação e avisa que os proventos do extrato continuam fora', async () => {
    render(<Pendencias />)
    fireEvent.click(await screen.findByTestId('pendencias-btg-c1-descartar'))
    expect(screen.getByTestId('pendencias-btg-c1-confirmacao').textContent).toMatch(/fora de todos os totais/)
    fireEvent.click(screen.getByTestId('pendencias-btg-c1-confirmar'))
    await waitFor(() => expect(aplicar).toHaveBeenCalledWith({ ref: 'c1', impressao: 'a'.repeat(32), decisao: 'descartar' }))
  })

  it('quando a adoção não é segura o botão fica desabilitado e a limitação é explicada', async () => {
    btg = { estado: 'ok', conflitos: [conflito({ motivo: 'sobreposicao-parcial', podeAdotar: false, motivoNaoAdotar: 'sobreposicao-parcial-com-vigente' })] }
    render(<Pendencias />)
    const adotar = (await screen.findByTestId('pendencias-btg-c1-adotar')) as HTMLButtonElement
    expect(adotar.disabled).toBe(true)
    expect(screen.getByTestId('pendencias-btg-c1-nao-adotar').textContent).toMatch(/deixaria dias sem cobertura/)
    // A limitação não esconde o conflito: ele segue contando como decisão pendente.
    expect(screen.getByTestId('pendencias-cabecalho').textContent).toMatch(/1 decisão precisa de você/)
  })

  it('recusa do servidor mostra a mensagem e não afirma que foi resolvido', async () => {
    aplicar.mockResolvedValue({ resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'Os extratos mudaram desde que você abriu esta decisão.', requerRevisao: true })
    render(<Pendencias />)
    fireEvent.click(await screen.findByTestId('pendencias-btg-c1-adotar'))
    fireEvent.click(screen.getByTestId('pendencias-btg-c1-confirmar'))
    expect((await screen.findByTestId('pendencias-btg-c1-mensagem')).textContent).toMatch(/mudaram/)
    expect(screen.getByTestId('pendencias-btg')).toBeTruthy()
  })

  it('falha de leitura nunca vira "nenhuma pendência" nem "Tudo certo"', async () => {
    ler.mockReset().mockRejectedValue(new Error('x'))
    render(<Pendencias />)
    expect(await screen.findByTestId('pendencias-btg-erro')).toBeTruthy()
    expect(screen.queryByTestId('pendencias-vazio')).toBeNull()
    expect(screen.getByTestId('pendencias-incompleto')).toBeTruthy()
  })
})
