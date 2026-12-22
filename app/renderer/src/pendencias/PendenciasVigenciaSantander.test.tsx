// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Pendencias } from './Pendencias'
import type {
  ExtratoVigenciaSantanderIpc,
  GrupoVigenciaSantanderIpc,
  PendenciasVigenciaSantanderIpc,
  ResultadoVigenciaSantanderIpc
} from '../../../application/ipc-contract'

/**
 * Resolução da vigência Santander na tela de Pendências. O renderer só apresenta o que o backend devolveu e
 * devolve a escolha com o token opaco; após qualquer ação relê o estado; estado antigo/decisão invalidada
 * pedem NOVA revisão e nunca reaplicam a escolha anterior. Vigência SEPARADA das pendências de itens.
 */
const ITENS_VAZIO = { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] }

const extrato = (n: number, p: Partial<ExtratoVigenciaSantanderIpc> = {}): ExtratoVigenciaSantanderIpc => ({
  ref: `e${n}`,
  rotulo: `Extrato ${n}`,
  nomeArquivo: `extrato-${n}.pdf`,
  importadoEm: `2026-04-0${n}T10:00:00.000Z`,
  movimentacoes: 131,
  coberturaAte: '2026-03-31',
  estado: 'conflito',
  correcoesManuais: 0,
  podeSerEscolhido: true,
  ...p
})

const grupo = (p: Partial<GrupoVigenciaSantanderIpc> = {}): GrupoVigenciaSantanderIpc => ({
  grupo: '2026-3-1',
  ano: 2026,
  mes: 3,
  estado: 'em-conflito',
  impressao: 'a'.repeat(32),
  extratos: [extrato(1), extrato(2), extrato(3)],
  diasDivergentes: [
    {
      data: '2026-03-05',
      porExtrato: [
        { ref: 'e1', movimentacoes: 3, liquido: '-10.00' },
        { ref: 'e2', movimentacoes: 4, liquido: '-15.50' },
        { ref: 'e3', movimentacoes: 3, liquido: '-10.00' }
      ],
      itens: [{ descricao: 'COMPRA FICTICIA', valor: '-5.50', porExtrato: [{ ref: 'e1', quantidade: 0 }, { ref: 'e2', quantidade: 1 }, { ref: 'e3', quantidade: 0 }] }],
      itensTruncados: false
    }
  ],
  totalDiasDivergentes: 1,
  decisaoAtiva: null,
  decisaoInvalidadaPorNovoExtrato: false,
  correcoesNaoReconhecidas: 0,
  ...p
})

let pendenciasVigencia: PendenciasVigenciaSantanderIpc
const aplicar = vi.fn<(i: unknown) => Promise<ResultadoVigenciaSantanderIpc>>()
const revogar = vi.fn<(i: unknown) => Promise<ResultadoVigenciaSantanderIpc>>()
const lerVigencia = vi.fn<() => Promise<PendenciasVigenciaSantanderIpc>>()

function configurar(itens: unknown = ITENS_VAZIO) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: { documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]) }, // fonte de competências (Pendências): sem ela a tela é incompleta e, de propósito, nunca diz "Tudo certo"
    pendencias: { resumo: vi.fn().mockResolvedValue(itens), aplicarDecisao: vi.fn() },
    vigenciaSantander: { pendencias: lerVigencia, aplicar, revogar }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo()] }
  lerVigencia.mockImplementation(async () => pendenciasVigencia)
  aplicar.mockResolvedValue({ resultado: 'aplicado' })
  revogar.mockResolvedValue({ resultado: 'aplicado' })
})

async function abrir() {
  configurar()
  render(<Pendencias />)
  await waitFor(() => expect(screen.getByTestId('vigencia-santander')).toBeInTheDocument())
}

describe('Pendências — vigência Santander', () => {
  it('conflito com TRÊS extratos: agrupado por mês, com arquivo, cobertura inferida, movimentações e sem hash/ID/JSON; nunca "Tudo certo"', async () => {
    await abrir()
    const card = screen.getByTestId('vigencia-grupo-2026-3-1')
    expect(card).toHaveTextContent('Março de 2026 — extratos Santander')
    expect(card).toHaveTextContent('3 extratos divergem entre si e o Aureon não escolheu qual vale.')
    for (const n of [1, 2, 3]) {
      const linha = screen.getByTestId(`vigencia-extrato-2026-3-1-e${n}`)
      expect(linha).toHaveTextContent(`Extrato ${n}`)
      expect(linha).toHaveTextContent(`extrato-${n}.pdf`)
      expect(linha).toHaveTextContent('131 movimentações')
      expect(linha).toHaveTextContent('tabela de saldos até 31/03 (indício de cobertura)')
      expect(linha).toHaveTextContent('Em conflito')
    }
    expect(screen.getByTestId('vigencia-aviso-filtro')).toHaveTextContent('O filtro de versão em uso ainda não está ativo')
    expect(screen.queryByTestId('pendencias-vazio')).not.toBeInTheDocument()
    expect(card.textContent).not.toMatch(/[0-9a-f]{20,}/)
    expect(card.textContent).not.toMatch(/[{}[\]"]/)
  })

  it('com o filtro LIGADO (produção real), o aviso declara que a decisão pode mudar totais — nunca o texto de "ainda não está ativo"', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: true, santanderIndeterminado: false, grupos: [grupo()] }
    configurar()
    render(<Pendencias />)
    await waitFor(() => expect(screen.getByTestId('vigencia-santander')).toBeInTheDocument())
    const aviso = screen.getByTestId('vigencia-aviso-filtro')
    expect(aviso).toHaveTextContent('O filtro de versão em uso está ATIVO')
    expect(aviso).toHaveTextContent('pode mudar os totais confirmados')
    expect(aviso).not.toHaveTextContent('ainda não está ativo')
  })

  it('com a GUARDA FALHANDO (Santander indeterminado), o aviso nunca afirma "totais confirmados" nem "filtro desligado"', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: true, santanderIndeterminado: true, grupos: [grupo()] }
    configurar()
    render(<Pendencias />)
    await waitFor(() => expect(screen.getByTestId('vigencia-santander')).toBeInTheDocument())
    const aviso = screen.getByTestId('vigencia-aviso-filtro')
    expect(aviso).toHaveTextContent('A verificação da versão em uso falhou')
    expect(aviso).toHaveTextContent('indeterminados')
    expect(aviso).not.toHaveTextContent('totais confirmados')
    expect(aviso).not.toHaveTextContent('ainda não está ativo')
  })

  it('diferenças por dia com "Ver detalhes"; valores mascarados pelo controle existente', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    await abrir()
    expect(screen.queryByTestId('vigencia-dia-2026-3-1-2026-03-05')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('vigencia-detalhes-2026-3-1'))
    const dia = screen.getByTestId('vigencia-dia-2026-3-1-2026-03-05')
    expect(dia).toHaveTextContent('05/03')
    expect(dia).toHaveTextContent('Extrato 2: 4 mov.')
    expect(dia).toHaveTextContent('COMPRA FICTICIA')
    expect(dia).toHaveTextContent('Extrato 2 ×1')
    expect(dia).toHaveTextContent('••••••')
    expect(dia.textContent).not.toMatch(/15[.,]50|5[.,]50/)
  })

  it('escolha SEM correções: confirma direto, devolve token e ordinais, e relê o estado', async () => {
    await abrir()
    expect(screen.queryByTestId('vigencia-confirmar-2026-3-1')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('vigencia-opcao-2026-3-1-e2'))
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo({ estado: 'decidido', decisaoAtiva: { id: 7, tipo: 'escolher-documento', ref: 'e2' } })] }
    fireEvent.click(screen.getByTestId('vigencia-confirmar-2026-3-1'))
    await waitFor(() => expect(aplicar).toHaveBeenCalledTimes(1))
    expect(aplicar).toHaveBeenCalledWith({ tipo: 'escolher', grupo: '2026-3-1', impressao: 'a'.repeat(32), extrato: 'e2', correcoesReconhecidas: {} })
    await waitFor(() => expect(screen.getByTestId('vigencia-decisao-2026-3-1')).toHaveTextContent('Decisão registrada: usar o Extrato 2'))
    expect(lerVigencia.mock.calls.length).toBeGreaterThanOrEqual(2) // releu depois da ação
  })

  it('correções em AMBOS os documentos: impacto explícito por extrato e confirmação BLOQUEADA até o reconhecimento; envia as quantidades vistas', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo({ extratos: [extrato(1, { correcoesManuais: 2 }), extrato(2, { correcoesManuais: 1 }), extrato(3)], correcoesNaoReconhecidas: 3 })] }
    await abrir()
    fireEvent.click(screen.getByTestId('vigencia-opcao-2026-3-1-e2'))
    expect(screen.getByTestId('vigencia-inativas-2026-3-1')).toHaveTextContent('2 correções suas ficam inativas (continuam registradas): Extrato 1 (2)')
    const confirmar = screen.getByTestId('vigencia-confirmar-2026-3-1')
    expect(confirmar).toBeDisabled()
    fireEvent.click(screen.getByTestId('vigencia-reconhecimento-2026-3-1'))
    expect(confirmar).toBeEnabled()
    fireEvent.click(confirmar)
    await waitFor(() => expect(aplicar).toHaveBeenCalled())
    expect(aplicar).toHaveBeenCalledWith({ tipo: 'escolher', grupo: '2026-3-1', impressao: 'a'.repeat(32), extrato: 'e2', correcoesReconhecidas: { e1: 2 } })
  })

  it('trocar a escolha zera o reconhecimento (nunca reaproveita o de outra opção)', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo({ extratos: [extrato(1, { correcoesManuais: 2 }), extrato(2, { correcoesManuais: 1 }), extrato(3)] })] }
    await abrir()
    fireEvent.click(screen.getByTestId('vigencia-opcao-2026-3-1-e2'))
    fireEvent.click(screen.getByTestId('vigencia-reconhecimento-2026-3-1'))
    fireEvent.click(screen.getByTestId('vigencia-opcao-2026-3-1-e1'))
    expect(screen.getByTestId('vigencia-reconhecimento-2026-3-1')).not.toBeChecked()
    expect(screen.getByTestId('vigencia-confirmar-2026-3-1')).toBeDisabled()
  })

  it('extrato de menor cobertura não pode ser escolhido e o motivo aparece', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo({ estado: 'correcoes-inativas', correcoesNaoReconhecidas: 1, extratos: [extrato(1, { estado: 'vigente' }), extrato(2, { estado: 'contido', podeSerEscolhido: false, motivoNaoEscolhido: 'menor-cobertura', correcoesManuais: 1 })] })] }
    await abrir()
    expect(screen.getByTestId('vigencia-opcao-2026-3-1-e2')).toBeDisabled()
    expect(screen.getByTestId('vigencia-escolha-2026-3-1')).toHaveTextContent('cobre menos dias que outro extrato')
  })

  it('correções em extrato não vigente sem conflito: "manter o vigente" exige reconhecimento e envia o tipo certo', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo({ estado: 'correcoes-inativas', correcoesNaoReconhecidas: 2, extratos: [extrato(1, { estado: 'vigente' }), extrato(2, { estado: 'equivalente', correcoesManuais: 2 })] })] }
    await abrir()
    const botao = screen.getByTestId('vigencia-manter-confirmar-2026-3-1')
    expect(botao).toBeDisabled()
    fireEvent.click(screen.getByTestId('vigencia-manter-reconhecimento-2026-3-1'))
    fireEvent.click(botao)
    await waitFor(() => expect(aplicar).toHaveBeenCalled())
    expect(aplicar).toHaveBeenCalledWith({ tipo: 'reconhecer', grupo: '2026-3-1', impressao: 'a'.repeat(32), correcoesReconhecidas: { e2: 2 } })
  })

  it('ESTADO ANTIGO: a recusa relê o estado, limpa a seleção, pede NOVA revisão e NÃO reaplica a escolha anterior', async () => {
    await abrir()
    fireEvent.click(screen.getByTestId('vigencia-opcao-2026-3-1-e3'))
    aplicar.mockResolvedValueOnce({ resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'Os extratos deste mês mudaram desde que você abriu esta decisão. Revise as informações e decida de novo.', requerRevisao: true })
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo({ impressao: 'b'.repeat(32), extratos: [extrato(1), extrato(2), extrato(3), extrato(4)] })] }
    fireEvent.click(screen.getByTestId('vigencia-confirmar-2026-3-1'))
    const mensagem = await screen.findByTestId('vigencia-mensagem-2026-3-1')
    expect(mensagem).toHaveAttribute('data-revisao', 'sim')
    expect(mensagem).toHaveTextContent('Revise as informações e decida de novo')
    expect(mensagem).toHaveTextContent('Reveja os dados atualizados abaixo antes de confirmar')
    await waitFor(() => expect(screen.getByTestId('vigencia-extrato-2026-3-1-e4')).toBeInTheDocument()) // estado novo carregado
    expect(screen.getByTestId('vigencia-opcao-2026-3-1-e3')).not.toBeChecked() // escolha anterior descartada
    expect(screen.queryByTestId('vigencia-confirmar-2026-3-1')).not.toBeInTheDocument()
    expect(aplicar).toHaveBeenCalledTimes(1) // nada foi reenviado sozinho
  })

  it('DECISÃO INVALIDADA por extrato novo: aviso de nova revisão, sem decisão ativa e sem reaplicar', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo({ decisaoInvalidadaPorNovoExtrato: true, extratos: [extrato(1), extrato(2), extrato(3), extrato(4)] })] }
    await abrir()
    expect(screen.getByTestId('vigencia-revisao-2026-3-1')).toHaveTextContent('Chegou um extrato novo depois da sua decisão anterior. Ela não vale mais e não foi reaplicada')
    expect(screen.queryByTestId('vigencia-decisao-2026-3-1')).not.toBeInTheDocument()
    expect(aplicar).not.toHaveBeenCalled()
  })

  it('FALHA DE IPC ao aplicar: mensagem honesta, nada assumido como aplicado, estado relido', async () => {
    await abrir()
    fireEvent.click(screen.getByTestId('vigencia-opcao-2026-3-1-e1'))
    aplicar.mockRejectedValueOnce(new Error('ipc'))
    fireEvent.click(screen.getByTestId('vigencia-confirmar-2026-3-1'))
    const mensagem = await screen.findByTestId('vigencia-mensagem-2026-3-1')
    expect(mensagem).toHaveTextContent('Nada foi alterado')
    expect(screen.queryByTestId('vigencia-decisao-2026-3-1')).not.toBeInTheDocument()
    expect(lerVigencia.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('FALHA DE IPC na leitura: alerta explícito (nunca "Tudo certo" nem "nenhuma pendência") e "Tentar de novo"', async () => {
    lerVigencia.mockRejectedValueOnce(new Error('ipc'))
    configurar()
    render(<Pendencias />)
    const erro = await screen.findByTestId('vigencia-erro')
    expect(erro).toHaveTextContent('Isso não significa que não haja nenhuma')
    expect(screen.queryByTestId('pendencias-vazio')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('vigencia-tentar-de-novo'))
    await waitFor(() => expect(screen.getByTestId('vigencia-grupo-2026-3-1')).toBeInTheDocument())
  })

  it('leitura com estado "erro" vindo do servidor também é explícita', async () => {
    pendenciasVigencia = { estado: 'erro' }
    configurar()
    render(<Pendencias />)
    expect(await screen.findByTestId('vigencia-erro')).toBeInTheDocument()
    expect(screen.queryByTestId('pendencias-vazio')).not.toBeInTheDocument()
  })

  it('decidido: mostra a decisão, permite ALTERAR e REVOGAR (duas etapas) com o token; nada é apagado', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [grupo({ estado: 'decidido', decisaoAtiva: { id: 7, tipo: 'escolher-documento', ref: 'e2' }, extratos: [extrato(1, { estado: 'substituido' }), extrato(2, { estado: 'vigente' }), extrato(3, { estado: 'substituido' })] })] }
    await abrir()
    expect(screen.getByTestId('vigencia-decisao-2026-3-1')).toHaveTextContent('Os demais ficam substituídos (nada foi apagado)')
    expect(screen.getByTestId('vigencia-escolha-2026-3-1')).toHaveTextContent('Alterar a decisão')
    fireEvent.click(screen.getByTestId('vigencia-revogar-2026-3-1'))
    expect(revogar).not.toHaveBeenCalled() // exige confirmação
    fireEvent.click(screen.getByTestId('vigencia-confirmar-revogacao-2026-3-1'))
    await waitFor(() => expect(revogar).toHaveBeenCalledWith({ grupo: '2026-3-1', impressao: 'a'.repeat(32), decisao: 7 }))
  })

  it('SEPARADA das pendências de itens: itens e vigência aparecem em seções distintas, com contagens próprias', async () => {
    configurar({
      prontas: 0,
      necessitaDecisao: 1,
      itensProntos: [],
      grupos: [{ tipo: 'btg-receita-data-liquidacao-ausente', itensAfetados: 1, opcoes: { tipoResposta: 'data_iso' }, itens: [{ itemPropostoId: 1, descricao: 'DIVIDENDOS FICTICIOS', valor: 5 }] }]
    })
    render(<Pendencias />)
    await waitFor(() => expect(screen.getByTestId('vigencia-santander')).toBeInTheDocument())
    // O cabeçalho da tela agora é o TOTAL único de decisões (mesma contagem do selo): 1 item + 1 mês de vigência.
    expect(screen.getByTestId('pendencias-cabecalho')).toHaveTextContent('2 decisões precisam de você')
    expect(screen.getByTestId('pendencias-itens-cabecalho')).toHaveTextContent('1 item precisa de você')
    expect(screen.getByTestId('vigencia-cabecalho')).toHaveTextContent('1 decisão de versão em uso precisa de você')
    expect(screen.getByTestId('grupos-decisao')).not.toContainElement(screen.getByTestId('vigencia-santander'))
  })

  it('sem nenhuma pendência (itens e vigência): "Tudo certo"', async () => {
    pendenciasVigencia = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] }
    configurar()
    render(<Pendencias />)
    expect(await screen.findByTestId('pendencias-vazio')).toBeInTheDocument()
    expect(screen.queryByTestId('vigencia-santander')).not.toBeInTheDocument()
  })
})
