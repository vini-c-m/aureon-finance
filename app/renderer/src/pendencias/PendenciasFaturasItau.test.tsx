// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PendenciasFaturasItau } from './PendenciasFaturasItau'
import { Pendencias } from './Pendencias'
import type { CorrespondenciaOcrIpc, DocumentoFaturaItauIpc, GrupoFaturaItauIpc, PendenciasFaturasItauIpc, ResultadoFaturaItauIpc } from '../../../application/ipc-contract'

/** Resolução de faturas Itaú (UI): só apresenta o DTO; erro nunca vira "tudo certo"; reconhecimento explícito; nunca reaplica escolha antiga. */
const doc = (p: Partial<DocumentoFaturaItauIpc> & Pick<DocumentoFaturaItauIpc, 'ref'>): DocumentoFaturaItauIpc => ({
  rotulo: `Fatura ${p.ref.slice(1)}`,
  nomeArquivo: `fatura-${p.ref}.pdf`,
  importadoEm: '2026-04-01T10:00:00.000Z',
  itens: 3,
  total: '50.00',
  emissaoDeclarada: '2026-03-01',
  estado: 'equivalente',
  correcoesManuais: 0,
  podeSerEscolhido: true,
  ...p
})
const G = (p: Partial<GrupoFaturaItauIpc> = {}): GrupoFaturaItauIpc => ({
  grupo: 'f' + 'a'.repeat(24),
  vencimento: '2026-03-10',
  estado: 'conteudo-distinto',
  impressao: 'b'.repeat(32),
  documentos: [doc({ ref: 'd1', estado: 'conteudo-distinto', podeSerEscolhido: false }), doc({ ref: 'd2', estado: 'conteudo-distinto', podeSerEscolhido: false }), doc({ ref: 'd3', estado: 'conteudo-distinto', itens: 4, total: '55.00' })],
  decisaoAtiva: null,
  decisaoInvalidadaPorNovoDocumento: false,
  correcoesEmDocumentosNaoEscolhidos: null,
  ...p
})
const OK = (
  grupos: GrupoFaturaItauIpc[],
  semResolucao: Extract<PendenciasFaturasItauIpc, { estado: 'ok' }>['semResolucao'] = [],
  opcoes: { filtroAtivo?: boolean; itauIndeterminado?: boolean } = {}
): PendenciasFaturasItauIpc => ({ estado: 'ok', grupos, semResolucao, correspondenciasOcr: [], filtroAtivo: opcoes.filtroAtivo ?? false, itauIndeterminado: opcoes.itauIndeterminado ?? false })

function api(aplicar: () => Promise<ResultadoFaturaItauIpc> = async () => ({ resultado: 'aplicado' }), revogar: () => Promise<ResultadoFaturaItauIpc> = async () => ({ resultado: 'aplicado' })) {
  const a = { aplicar: vi.fn(aplicar), revogar: vi.fn(revogar), pendencias: vi.fn() }
  ;(window as unknown as { aureon: unknown }).aureon = { faturasItau: a }
  return a
}

describe('PendenciasFaturasItau', () => {
  it('mostra o grupo, o vencimento DECLARADO, cada fatura e a declaração de que nenhum filtro está ativo — sem hash, cartão nem identidade', () => {
    api()
    render(<PendenciasFaturasItau dados={OK([G()])} onAtualizar={async () => {}} />)
    const g = G()
    expect(screen.getByTestId('faturas-itau-cabecalho')).toHaveTextContent('1 grupo de faturas Itaú precisa de você')
    // A origem da seção é um rótulo; a explicação repetida "separado das pendências…" saiu (a separação é visual, não textual).
    expect(screen.getByTestId('faturas-itau')).toHaveTextContent('Faturas Itaú')
    expect(screen.getByTestId('faturas-itau-aviso-filtro')).toHaveTextContent('Nenhum filtro de faturas está ativo')
    expect(screen.getByTestId(`faturas-itau-grupo-${g.grupo}`)).toHaveTextContent('vencimento declarado 10/03/2026')
    expect(screen.getByTestId(`faturas-itau-documento-${g.grupo}-d3`)).toHaveTextContent('emissão declarada 01/03/2026 (informativa)')
    expect(document.body.textContent).not.toMatch(/[0-9a-f]{32}/)
  })

  it('com o filtro LIGADO (guarda ok), o aviso declara que a escolha pode mudar totais — nunca "nenhum filtro está ativo"', () => {
    api()
    render(<PendenciasFaturasItau dados={OK([G()], [], { filtroAtivo: true, itauIndeterminado: false })} onAtualizar={async () => {}} />)
    const aviso = screen.getByTestId('faturas-itau-aviso-filtro')
    expect(aviso).toHaveTextContent('O filtro de faturas Itaú está ATIVO')
    expect(aviso).toHaveTextContent('pode mudar os totais confirmados')
    expect(aviso).not.toHaveTextContent('Nenhum filtro de faturas está ativo')
  })

  it('com a GUARDA FALHANDO (Itaú indeterminado), o aviso nunca afirma "totais confirmados" nem "nenhum filtro está ativo"', () => {
    api()
    render(<PendenciasFaturasItau dados={OK([G()], [], { filtroAtivo: true, itauIndeterminado: true })} onAtualizar={async () => {}} />)
    const aviso = screen.getByTestId('faturas-itau-aviso-filtro')
    expect(aviso).toHaveTextContent('A verificação de versão em uso das faturas Itaú falhou')
    expect(aviso).toHaveTextContent('indeterminados')
    expect(aviso).not.toHaveTextContent('totais confirmados')
    expect(aviso).not.toHaveTextContent('Nenhum filtro de faturas está ativo')
  })

  it('só o documento elegível pode ser escolhido; o de menor conteúdo fica desabilitado com o motivo', () => {
    api()
    const g = G({ documentos: G().documentos.map((d) => (d.ref === 'd1' ? { ...d, motivoNaoEscolhido: 'menor-conteudo' as const } : d)) })
    render(<PendenciasFaturasItau dados={OK([g])} onAtualizar={async () => {}} />)
    expect(screen.getByTestId(`faturas-itau-opcao-${g.grupo}-d1`)).toBeDisabled()
    expect(screen.getByTestId(`faturas-itau-opcao-${g.grupo}-d3`)).toBeEnabled()
    expect(screen.getByTestId(`faturas-itau-escolha-${g.grupo}`)).toHaveTextContent('tem menos lançamentos que outra fatura do grupo')
  })

  it('sem correções manuais: escolher e confirmar envia a escolha com a impressão do estado visto', async () => {
    const a = api()
    const onAtualizar = vi.fn(async () => {})
    const g = G()
    render(<PendenciasFaturasItau dados={OK([g])} onAtualizar={onAtualizar} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId(`faturas-itau-opcao-${g.grupo}-d3`))
    expect(screen.getByTestId(`faturas-itau-impacto-${g.grupo}`)).toHaveTextContent('Nada é apagado nem copiado entre lançamentos')
    await user.click(screen.getByTestId(`faturas-itau-confirmar-${g.grupo}`))
    await waitFor(() => expect(a.aplicar).toHaveBeenCalledWith({ grupo: g.grupo, impressao: g.impressao, documento: 'd3', correcoesReconhecidas: {} }))
    await waitFor(() => expect(onAtualizar).toHaveBeenCalled())
  })

  it('COM correções manuais em fatura não escolhida: mostra quantas, exige o reconhecimento explícito e o envia com as quantidades exatas', async () => {
    const a = api()
    const g = G({ documentos: G().documentos.map((d) => (d.ref === 'd1' ? { ...d, correcoesManuais: 2 } : d)) })
    render(<PendenciasFaturasItau dados={OK([g])} onAtualizar={async () => {}} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId(`faturas-itau-opcao-${g.grupo}-d3`))
    expect(screen.getByTestId(`faturas-itau-inativas-${g.grupo}`)).toHaveTextContent('2 correções suas ficam em faturas não escolhidas (continuam registradas): Fatura 1 (2)')
    expect(screen.getByTestId(`faturas-itau-confirmar-${g.grupo}`)).toBeDisabled() // sem reconhecer, não confirma
    await user.click(screen.getByTestId(`faturas-itau-reconhecimento-${g.grupo}`))
    expect(screen.getByTestId(`faturas-itau-confirmar-${g.grupo}`)).toBeEnabled()
    await user.click(screen.getByTestId(`faturas-itau-confirmar-${g.grupo}`))
    await waitFor(() => expect(a.aplicar).toHaveBeenCalledWith({ grupo: g.grupo, impressao: g.impressao, documento: 'd3', correcoesReconhecidas: { d1: 2 } }))
  })

  it('recusa por ESTADO ANTIGO: mostra a mensagem, releia o estado e limpa a escolha (nunca reenvia sozinha)', async () => {
    const a = api(async () => ({ resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'As faturas deste vencimento mudaram desde que você abriu esta decisão.', requerRevisao: true }))
    const onAtualizar = vi.fn(async () => {})
    const g = G()
    render(<PendenciasFaturasItau dados={OK([g])} onAtualizar={onAtualizar} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId(`faturas-itau-opcao-${g.grupo}-d3`))
    await user.click(screen.getByTestId(`faturas-itau-confirmar-${g.grupo}`))
    const msg = await screen.findByTestId(`faturas-itau-mensagem-${g.grupo}`)
    expect(msg).toHaveAttribute('data-revisao', 'sim')
    expect(msg).toHaveTextContent('Reveja os dados atualizados')
    expect(onAtualizar).toHaveBeenCalled()
    expect(screen.queryByTestId(`faturas-itau-impacto-${g.grupo}`)).not.toBeInTheDocument() // escolha limpa
    expect(a.aplicar).toHaveBeenCalledTimes(1)
  })

  it('falha do IPC: não presume sucesso; mensagem de que nada foi alterado e nova leitura', async () => {
    const a = api(async () => {
      throw new Error('falha')
    })
    const onAtualizar = vi.fn(async () => {})
    const g = G()
    render(<PendenciasFaturasItau dados={OK([g])} onAtualizar={onAtualizar} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId(`faturas-itau-opcao-${g.grupo}-d3`))
    await user.click(screen.getByTestId(`faturas-itau-confirmar-${g.grupo}`))
    expect(await screen.findByTestId(`faturas-itau-mensagem-${g.grupo}`)).toHaveTextContent('Nada foi alterado')
    expect(onAtualizar).toHaveBeenCalled()
    expect(a.aplicar).toHaveBeenCalled()
  })

  it('escolha registrada: mostra quantas correções estão em fatura não escolhida e revoga em DUAS etapas, com a impressão e o id da decisão', async () => {
    const a = api()
    const g = G({ estado: 'decidido', decisaoAtiva: { id: 7, ref: 'd3' }, correcoesEmDocumentosNaoEscolhidos: 2 })
    render(<PendenciasFaturasItau dados={OK([g])} onAtualizar={async () => {}} />)
    expect(screen.getByTestId('faturas-itau-cabecalho')).toHaveTextContent('Resolução de faturas Itaú') // nada pendente
    expect(screen.getByTestId(`faturas-itau-decisao-${g.grupo}`)).toHaveTextContent('usar a Fatura 3')
    expect(screen.getByTestId(`faturas-itau-decisao-inativas-${g.grupo}`)).toHaveTextContent('2 correções suas estão em fatura não escolhida')
    const user = userEvent.setup()
    await user.click(screen.getByTestId(`faturas-itau-revogar-${g.grupo}`))
    expect(a.revogar).not.toHaveBeenCalled() // uma etapa só não revoga
    await user.click(screen.getByTestId(`faturas-itau-confirmar-revogacao-${g.grupo}`))
    await waitFor(() => expect(a.revogar).toHaveBeenCalledWith({ grupo: g.grupo, impressao: g.impressao, decisao: 7 }))
  })

  it('escolha INVALIDADA por fatura nova: alerta de revisão, nenhuma opção marcada e nada reaplicado', () => {
    const a = api()
    const g = G({ estado: 'escolha-invalidada', decisaoInvalidadaPorNovoDocumento: true })
    render(<PendenciasFaturasItau dados={OK([g])} onAtualizar={async () => {}} />)
    expect(screen.getByTestId(`faturas-itau-revisao-${g.grupo}`)).toHaveTextContent('Chegou uma fatura nova')
    expect(screen.getByTestId(`faturas-itau-revisao-${g.grupo}`)).toHaveTextContent('não foi reaplicada')
    for (const d of g.documentos) expect((screen.getByTestId(`faturas-itau-opcao-${g.grupo}-${d.ref}`) as HTMLInputElement).checked).toBe(false)
    expect(a.aplicar).not.toHaveBeenCalled()
  })

  it('faturas FORA da escolha: cada motivo explica a evidência que falta; colisão de identidade parcial fica indeterminada', () => {
    api()
    const base = { nomeArquivo: 'f.pdf', importadoEm: '2026-04-01T10:00:00.000Z', vencimento: '2026-03-10', itens: 3, correcoesManuais: 0 } as const
    render(
      <PendenciasFaturasItau
        onAtualizar={async () => {}}
        dados={OK([], [
          { ref: 's1', motivo: 'identidade-colidente', ...base },
          { ref: 's2', motivo: 'sem-escopo', ...base, vencimento: null, itens: null },
          { ref: 's3', motivo: 'periodo-ausente', ...base, vencimento: null },
          { ref: 's4', motivo: 'bloqueado', ...base },
          { ref: 's5', motivo: 'identidade-insuficiente', ...base, correcoesManuais: 1 }
        ])}
      />
    )
    expect(screen.getByTestId('faturas-itau-sem-resolucao')).toHaveTextContent('nunca são escolhidas nem deduplicadas automaticamente')
    expect(screen.getByTestId('faturas-itau-fora-s1')).toHaveTextContent('Falta um identificador estável da fatura')
    expect(screen.getByTestId('faturas-itau-fora-s2')).toHaveTextContent('Reapresente o arquivo original')
    expect(screen.getByTestId('faturas-itau-fora-s3')).toHaveTextContent('não declara o vencimento')
    expect(screen.getByTestId('faturas-itau-fora-s4')).toHaveTextContent('contraditórios')
    expect(screen.getByTestId('faturas-itau-fora-s5')).toHaveTextContent('1 correção sua')
    expect(screen.queryByTestId(/faturas-itau-opcao/)).not.toBeInTheDocument() // nenhuma escolha oferecida
  })

  it('O mês sugerido vem preenchido e só é gravado com a confirmação', async () => {
    const informarMes = vi.fn(async () => ({ aplicado: true }))
    ;(window as unknown as { aureon: unknown }).aureon = { faturasItau: { informarMes } }
    const base = { nomeArquivo: 'f.pdf', importadoEm: '2026-04-01T10:00:00.000Z', vencimento: null, itens: 3, correcoesManuais: 0 } as const
    render(<PendenciasFaturasItau onAtualizar={async () => {}} dados={OK([], [{ ref: 's1', motivo: 'periodo-ausente', ...base, documentoRef: 'd' + 'a'.repeat(24), mesSugerido: { ano: 2026, mes: 2 } }])} />)
    expect(screen.getByLabelText('Mês do vencimento')).toHaveValue('2026-02')
    expect(screen.getByTestId('faturas-itau-mes-sugestao-s1')).toHaveTextContent('Confira antes de confirmar')
    expect(informarMes).not.toHaveBeenCalled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Confirmar mês' }))
    expect(informarMes).toHaveBeenCalledWith('d' + 'a'.repeat(24), { ano: 2026, mes: 2 })
  })

  it('ERRO de leitura: aparece como erro (não como ausência de pendências) e oferece nova tentativa; sem nada a mostrar, não renderiza', async () => {
    api()
    const onAtualizar = vi.fn(async () => {})
    const { unmount } = render(<PendenciasFaturasItau dados={{ estado: 'erro' }} onAtualizar={onAtualizar} />)
    expect(screen.getByTestId('faturas-itau-erro')).toHaveTextContent('Isso não significa que não haja nenhuma pendência')
    await userEvent.setup().click(screen.getByTestId('faturas-itau-tentar-de-novo'))
    expect(onAtualizar).toHaveBeenCalled()
    unmount()
    const { container } = render(<PendenciasFaturasItau dados={OK([])} onAtualizar={async () => {}} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('Pendencias — faturas Itaú separadas dos itens', () => {
  function montar(faturas: () => Promise<PendenciasFaturasItauIpc>) {
    ;(window as unknown as { aureon: unknown }).aureon = {
      patrimonio: { documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]) }, // fonte de competências (Pendências): sem ela a tela é incompleta e, de propósito, nunca diz "Tudo certo"
      pendencias: { resumo: vi.fn().mockResolvedValue({ necessitaDecisao: 0, prontas: 0, grupos: [] }), aplicarDecisao: vi.fn() },
      vigenciaSantander: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', grupos: [] }) },
      faturasItau: { pendencias: vi.fn(faturas), aplicar: vi.fn(), revogar: vi.fn() }
    }
    return render(<Pendencias />)
  }

  it('sem itens mas com faturas a resolver: NUNCA "Tudo certo"', async () => {
    montar(async () => OK([G()]))
    expect(await screen.findByTestId('faturas-itau')).toBeInTheDocument()
    expect(screen.queryByTestId('pendencias-vazio')).not.toBeInTheDocument()
  })

  it('erro ao ler as faturas: aparece como erro, nunca "Tudo certo"', async () => {
    montar(async () => ({ estado: 'erro' }))
    expect(await screen.findByTestId('faturas-itau-erro')).toBeInTheDocument()
    expect(screen.queryByTestId('pendencias-vazio')).not.toBeInTheDocument()
  })

  it('IPC de faturas rejeitado: tratado como erro', async () => {
    montar(async () => {
      throw new Error('falha')
    })
    expect(await screen.findByTestId('faturas-itau-erro')).toBeInTheDocument()
  })

  it('só correspondência OCR já resolvida (automática ou decidida): o card segue visível para revisão/revogação — nunca "Tudo certo"', async () => {
    const c: CorrespondenciaOcrIpc = {
      correspondencia: 'c' + 'a'.repeat(24),
      vencimento: '2026-03-10',
      estado: 'equivalente-automatica',
      motivo: 'prova-completa',
      linhasConfirmadas: 4,
      linhasCasadas: 4,
      linhasFracas: 0,
      totalIgual: true,
      impressao: 'b'.repeat(32),
      documentoOcr: { origem: 'ocr', nomeArquivo: null, importadoEm: '2026-03-01T00:00:00.000Z', lancamentos: 4, total: '10.00', correcoesManuais: 0, foraDosTotais: true },
      documentoPar: { origem: 'texto', nomeArquivo: 'a.pdf', importadoEm: '2026-03-01T00:00:00.000Z', lancamentos: 4, total: '10.00', correcoesManuais: 0, foraDosTotais: false },
      decisaoAtiva: null,
      decisaoInvalidadaPorMudanca: false
    }
    montar(async () => ({ ...OK([]), correspondenciasOcr: [c] }))
    expect(await screen.findByTestId(`correspondencia-${c.correspondencia}`)).toBeInTheDocument()
    expect(screen.queryByTestId('pendencias-vazio')).not.toBeInTheDocument()
  })

  it('tudo vazio (itens, vigência e faturas): aí sim "Tudo certo"', async () => {
    montar(async () => OK([]))
    expect(await screen.findByTestId('pendencias-vazio')).toBeInTheDocument()
  })
})
