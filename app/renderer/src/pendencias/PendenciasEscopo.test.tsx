// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { Pendencias } from './Pendencias'
import { comporDecisoes, DOMINIO_DA_FONTE } from '../home/useDecisoesPendentes'

/**
 * As MESMAS fontes de Pendências, vistas por domínio. Despesas mostra só o que é de cartões/faturas/classificação; Patrimônio, só o de
 * investimentos. Cada decisão aparece em exatamente UM domínio, e a visão transversal (`todas`) continua mostrando tudo, com a contagem total.
 */
const ITENS_VAZIO = { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] }
const ITENS_BTG = { prontas: 0, necessitaDecisao: 1, itensProntos: [], grupos: [{ tipo: 'btg-receita-data-liquidacao-ausente', itensAfetados: 1, opcoes: { tipoResposta: 'data_iso' }, itens: [{ itemPropostoId: 1, descricao: 'RENDA SINTETICA', valor: 5 }] }] }
const SANT_VAZIO = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] }
const ITAU_VAZIO = { estado: 'ok', filtroAtivo: false, grupos: [], semResolucao: [], correspondenciasOcr: [] }
const C6_UM = { estado: 'ok', pendentes: [{ documentoFisicoId: 'c6-sintetico', importadoEm: '2026-03-01T10:00:00.000Z', itens: 3, total: '10.00', nomeArquivoOriginal: 'fatura-c6.pdf' }], decisoesAtivas: [], documentos: [] }
const C6_VAZIO = { estado: 'ok', pendentes: [], decisoesAtivas: [], documentos: [] }

function configurar(o: { itens?: unknown; c6?: unknown; lote?: unknown } = {}) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: { documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]) },
    pendencias: { resumo: vi.fn().mockResolvedValue(o.itens ?? ITENS_VAZIO), aplicarDecisao: vi.fn() },
    vigenciaSantander: { pendencias: vi.fn().mockResolvedValue(SANT_VAZIO) },
    faturasItau: { pendencias: vi.fn().mockResolvedValue(ITAU_VAZIO) },
    faturaC6: { pendencias: vi.fn().mockResolvedValue(o.c6 ?? C6_VAZIO) },
    home: { resumo: vi.fn().mockResolvedValue({ movimentacoesSemFinalidade: 3 }) },
    ...(o.lote ? { revisaoLote: { obter: vi.fn().mockResolvedValue(o.lote), previa: vi.fn(), aplicar: vi.fn(), desfazer: vi.fn() }, taxonomia: { listar: vi.fn().mockResolvedValue([]) } } : {})
  }
}
// Revisão em lote com PIX/TED de valor material (a tela de Pendências precisa contá-los como "precisa de você", igual à faixa, ao selo e à Home)
const LOTE_COM_MATERIAL = (n: number) => ({ estado: 'ok', resumo: { total: 10, comCategoria: 2, soPeloTipo: 0, semFinalidade: 0, resolvidas: 3, pendentes: n, foraDeGrupo: 0, metaResolvidas: 8, faltam: 5, decisoesEstimadas: 2, movimentosEmGrupos: n, pixTedMateriais: { quantidade: n, valor: 'R$ 12.345,67' } }, grupos: [], lotes: [] })
beforeEach(() => vi.clearAllMocks())

describe('Pendências por domínio', () => {
  it('Despesas mostra a fatura C6 e não mostra o item de investimento; a contagem é do domínio', async () => {
    configurar({ itens: ITENS_BTG, c6: C6_UM })
    render(<Pendencias escopo="despesas" embutida />)
    expect(await screen.findByTestId('pendencias-cabecalho')).toHaveTextContent('1 decisão precisa de você em Despesas')
    expect(screen.getByTestId('decisoes-despesas')).toBeInTheDocument()
    expect(screen.queryByTestId('pendencias-itens')).not.toBeInTheDocument() // liquidação BTG é de Patrimônio
    expect(screen.queryByTestId('pendencias-a-classificar')).not.toBeInTheDocument() // embutida: sem o atalho de volta para a própria tela
  })

  it('Patrimônio mostra o item de investimento e não mostra a fatura C6', async () => {
    configurar({ itens: ITENS_BTG, c6: C6_UM })
    render(<Pendencias escopo="patrimonio" embutida />)
    expect(await screen.findByTestId('pendencias-cabecalho')).toHaveTextContent('1 decisão precisa de você em Patrimônio')
    expect(screen.getByTestId('pendencias-itens')).toBeInTheDocument()
    expect(screen.queryByTestId('fatura-c6-lista-pendentes')).not.toBeInTheDocument()
    expect(screen.queryByText(/fatura-c6/)).not.toBeInTheDocument()
  })

  it('PIX/TED materiais contam em "precisa de você" também no cabeçalho de Pendências (mesma contagem da faixa, do selo e da Home)', async () => {
    configurar({ lote: LOTE_COM_MATERIAL(4) })
    render(<Pendencias escopo="despesas" embutida />)
    expect(await screen.findByTestId('pendencias-cabecalho')).toHaveTextContent('4 decisões precisam de você em Despesas')
    expect(screen.getByTestId('pendencias-tipos')).toHaveTextContent('4 PIX/TED de R$ 5 mil ou mais sem finalidade')
  })

  it('visão transversal (todas) segue mostrando as duas e a soma', async () => {
    configurar({ itens: ITENS_BTG, c6: C6_UM })
    render(<Pendencias onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('pendencias-cabecalho')).toHaveTextContent('2 decisões precisam de você')
    expect(screen.getByTestId('pendencias-itens')).toBeInTheDocument()
    expect(screen.getByText(/fatura-c6/)).toBeInTheDocument()
  })

  it('recorte sem decisão: linha discreta, nunca a tela cheia "Tudo certo"; domínio vizinho com decisão não conta', async () => {
    configurar({ c6: C6_UM })
    render(<Pendencias escopo="patrimonio" embutida />)
    await waitFor(() => expect(screen.getByTestId('decisoes-patrimonio-vazio')).toBeInTheDocument())
    expect(screen.getByTestId('decisoes-patrimonio-vazio')).toHaveTextContent('Nenhuma decisão pendente em Patrimônio')
    expect(screen.queryByTestId('pendencias-vazio')).not.toBeInTheDocument()
  })

  it('falha numa fonte nunca vira "nenhuma decisão" no recorte', async () => {
    configurar()
    window.aureon.faturaC6.pendencias = vi.fn().mockRejectedValue(new Error('falha'))
    render(<Pendencias escopo="despesas" embutida />)
    expect(await screen.findByTestId('pendencias-incompleto')).toBeInTheDocument()
    expect(screen.queryByTestId('decisoes-despesas-vazio')).not.toBeInTheDocument()
  })

  it('nenhuma pendência fica sem dono: cada fonte pertence a UM domínio e a soma dos dois recortes é a contagem transversal', () => {
    const doc = { documentoFisicoId: 'd', nomeArquivoOriginal: null, criadoEm: '' }
    const todas = comporDecisoes({
      itens: ITENS_BTG as never,
      santander: { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [{ estado: 'pendente' }] } as never,
      itau: { estado: 'ok', filtroAtivo: false, grupos: [{ estado: 'pendente' }], semResolucao: [], correspondenciasOcr: [] } as never,
      c6: C6_UM as never,
      ocr: { estado: 'ok', documentos: [{ resumo: { classificacoes: { A: 0, B: 0, C: 1 } } }, { resumo: { classificacoes: { A: 0, B: 1, C: 0 } } }] } as never,
      ocrInterrompido: { estado: 'ok', documentos: [{ estado: 'interrompido' }] } as never,
      competencias: [doc],
      btg: { estado: 'ok', conflitos: [{}] } as never,
      revisaoSantander: { estado: 'ok', documentos: [{}] } as never,
      rendaPendenteQualificacao: { estado: 'ok', pendentes: [{}] } as never,
      ativosSemClassificacao: { estado: 'ok', ativos: [{}], propostas: [] } as never,
      fluxosContaBtg: { estado: 'ok', resumo: { semDecisao: 2 } } as never,
      revisaoLote: { estado: 'ok', resumo: { pixTedMateriais: { quantidade: 4, valor: 'R$ 1,00' } }, grupos: [], lotes: [] } as never,
      documentosRecusados: { estado: 'ok', documentos: [{ id: 1, nomeArquivo: 'x.xlsx', motivo: 'senha', mensagem: '', tentativas: 1, primeiraTentativaEm: '', ultimaTentativaEm: '' }] },
      extratosSobrepostos: { estado: 'ok', extratos: [{ id: 1, nomeArquivo: 'x.xlsx', motivo: 'dia-divergente', dataInicio: '2026-03-02', dataFim: '2026-03-10', diasDivergentes: ['2026-03-04'], linhasRetidas: 1 }] },
      ativosDivergentes: { estado: 'ok', documentos: [{ documentoFisicoId: 'd', nomeArquivo: 'x.xls', mesInformado: { ano: 2026, mes: 3 }, titularInformado: null, mesEvidencia: { ano: 2026, mes: 2 }, titularEvidencia: 'T', podeUsarEvidencia: true }] },
      naturezasPagamento: { estado: 'ok', abertos: [{ pagamentoId: 1, data: '2026-03-10', valor: '1.00', instituicao: 'Banco', creditoMesmoValorNoDia: false, decisao: null }], decididos: [] },
      creditosFaturaAmbiguos: { estado: 'ok', abertos: [{ id: 1, estabelecimento: 'LOJA X', valor: '-1.00', data: '2026-03-02', instituicao: 'C6', cartao: null, competencia: { ano: 2026, mes: 3 }, motivo: 'credito-fatura-sem-contrato' }] },
      ativosSemTitular: { estado: 'ok', documentos: [{ documentoFisicoId: 'd', nomeArquivo: 'x.xls', mes: { ano: 2026, mes: 2 }, posicoes: 1 }] },
      versoesDocumento: { estado: 'ok', abertos: [{ tipo: 'xp', chave: 'c', meses: [], escolhido: null, documentos: [] }], decididos: [] }
    })
    expect(new Set(todas.decisoes.map((d) => d.fonte))).toEqual(new Set(Object.keys(DOMINIO_DA_FONTE)))
    const por = (dominio: string) => todas.decisoes.filter((d) => DOMINIO_DA_FONTE[d.fonte] === dominio).reduce((n, d) => n + d.quantidade, 0)
    expect(por('despesas') + por('patrimonio')).toBe(todas.total + todas.paraConferir) // Os dois níveis juntos
    expect(por('despesas')).toBeGreaterThan(0)
    expect(por('patrimonio')).toBeGreaterThan(0)
  })
})
