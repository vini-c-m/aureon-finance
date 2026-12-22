// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClassificacaoEditor } from './ClassificacaoEditor'
import { Financeiro } from '../financeiro/Financeiro'
import { Home } from '../home/Home'
import type { ClassificacaoIpc, FinanceiroMensalIpc, MotivoBloqueioLoteSantanderIpc, ResumoHome, VigenciaSantanderHomeIpc } from '../../../application/ipc-contract'
import { DESPESAS_SEM_PROVA } from '../financeiro/despesas-fixture'

/** Lote no regime de vigência Santander e fallbacks indeterminados: a tela só traduz o ENUM do backend (nunca texto de mensagem). */
const VALOR: ClassificacaoIpc = { tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, instituicao: null, versao: 0, origem: null }

function configurar(busca: { ids: number[]; quantidade: number; bloqueio: MotivoBloqueioLoteSantanderIpc | null; santanderForaDoLote: number }) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    classificacao: {
      obter: vi.fn().mockResolvedValue(VALOR),
      corrigir: vi.fn().mockResolvedValue({ sucesso: true, versao: 1, alterado: true }),
      historico: vi.fn().mockResolvedValue([]),
      buscarEquivalentes: vi.fn().mockResolvedValue(busca),
      aplicarEmLote: vi.fn().mockResolvedValue({ aplicados: 0, ignorados: 0, idsAplicados: [], bloqueados: 0, bloqueio: null })
    }
  }
}

async function salvar(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('classificacao-editar-1'))
  await user.selectOptions(screen.getByTestId('classificacao-campo-1-categoria-acao'), 'definir')
  await user.type(screen.getByTestId('classificacao-campo-1-categoria-valor'), 'Transporte')
  await user.click(screen.getByTestId('classificacao-salvar-1'))
}

describe('ClassificacaoEditor — lote bloqueado para Santander', () => {
  const casos: [MotivoBloqueioLoteSantanderIpc, string][] = [
    ['nao-vigente', 'não é o que está em uso'],
    ['vigencia-nao-definida', 'conflito ou sem versão em uso definida'],
    ['indeterminado', 'Não foi possível verificar a versão em uso']
  ]
  for (const [bloqueio, texto] of casos) {
    it(`motivo "${bloqueio}": mostra o motivo compreensível e NÃO oferece o lote`, async () => {
      configurar({ ids: [], quantidade: 0, bloqueio, santanderForaDoLote: 0 })
      const user = userEvent.setup()
      render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={VALOR} campos={['categoria']} onAtualizado={() => {}} onLoteAplicado={() => {}} />)
      await salvar(user)
      await waitFor(() => expect(screen.getByTestId('classificacao-lote-bloqueado-1')).toHaveTextContent(texto))
      expect(screen.queryByTestId('classificacao-lote-1')).not.toBeInTheDocument()
    })
  }

  it('equivalentes Santander deixados de fora: o lote das demais é oferecido e o aviso diz quantas ficaram fora e por quê', async () => {
    configurar({ ids: [100, 101], quantidade: 2, bloqueio: null, santanderForaDoLote: 3 })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={VALOR} campos={['categoria']} onAtualizado={() => {}} onLoteAplicado={() => {}} />)
    await salvar(user)
    await waitFor(() => expect(screen.getByTestId('classificacao-lote-1')).toBeInTheDocument())
    expect(screen.getByTestId('classificacao-lote-bloqueado-1')).toHaveTextContent('3 movimentações equivalentes do Santander ficaram fora do lote')
  })

  it('sem bloqueio e sem exclusões: comportamento anterior (nenhum aviso)', async () => {
    configurar({ ids: [100], quantidade: 1, bloqueio: null, santanderForaDoLote: 0 })
    const user = userEvent.setup()
    render(<ClassificacaoEditor entidadeDefinitivaId={1} valor={VALOR} campos={['categoria']} onAtualizado={() => {}} onLoteAplicado={() => {}} />)
    await salvar(user)
    await waitFor(() => expect(screen.getByTestId('classificacao-lote-1')).toBeInTheDocument())
    expect(screen.queryByTestId('classificacao-lote-bloqueado-1')).not.toBeInTheDocument()
  })
})

const V = (p: Partial<VigenciaSantanderHomeIpc>): VigenciaSantanderHomeIpc => ({
  estado: 'indeterminada',
  extratos: 0,
  vigentes: 0,
  naoVigentes: 0,
  emConflito: 0,
  naoAvaliados: 0,
  decisoesForaDaVigencia: 0,
  correcoesNaoReconhecidas: 0,
  filtroAtivo: true,
  totaisIncluemDocumentosNaoVigentes: false,
  totaisSantanderIndeterminados: true,
  totaisNaoConfirmados: true,
  ...p
})

describe('fallback de leitura indeterminado (regime ativo)', () => {
  it('Financeiro: leitura que falhou por inteiro mostra INDETERMINADO — nunca R$ 0,00 nem "sem movimentações"', async () => {
    const resumo: FinanceiroMensalIpc = {
      periodo: { ano: 2026, mes: 3 },
      temCobertura: true,
      movimentacoesNosTotais: 0,
      receitasIdentificadas: { grupos: [], totalParcial: null, gruposComValor: 0, gruposIndisponiveis: 0, tiposNaoContemplados: [] },
      despesasIdentificadas: DESPESAS_SEM_PROVA,
      integridadePromocao: { estado: 'indeterminada' },
      vigenciaSantander: V({}),
      fluxo: { entradasQuantidade: 0, entradasValor: '0.00', saidasQuantidade: 0, saidasValor: '0.00', resultadoValor: '0.00', ambiguosQuantidade: 0, ambiguosValor: '0.00', salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' } },
      despesasPorCategoria: [],
      outrasMovimentacoes: [],
      comparativo: { disponivel: false, motivo: 'vigencia_nao_confirmada' },
      competenciaItauIndeterminada: false,
      coberturaItauFatura: { estado: 'sem-fatura-no-mes' },
      competenciaC6Indeterminada: false,
      insights: []
    }
    ;(window as unknown as { aureon: unknown }).aureon = {
      financeiro: { mesesDisponiveis: vi.fn().mockResolvedValue({ periodos: [{ ano: 2026, mes: 3 }], c6MesesIndeterminados: false }), resumoMensal: vi.fn().mockResolvedValue(resumo) }
    }
    render(<Financeiro onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('financeiro-totais-indeterminados')).toBeInTheDocument())
    expect(screen.getByTestId('financeiro-totais-indeterminados')).toHaveTextContent('Não foi possível ler ou verificar os dados deste mês')
    expect(screen.getByTestId('financeiro-totais-indeterminados')).toHaveTextContent('nem ausência de movimentações')
    expect(screen.queryByTestId('financeiro-sem-cobertura')).not.toBeInTheDocument()
    expect(screen.queryByTestId('financeiro-entradas')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$ 0,00')
  })

  it('Home: leitura que falhou por inteiro NÃO é "Ainda não há dados": mostra dados indeterminados', async () => {
    const resumo: ResumoHome = {
      documentosProcessados: 0,
      movimentacoesConfirmadas: 0,
      entradasObservadas: 0,
      entradasValor: '0.00',
      salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' },
      saidasObservadas: 0,
      saidasValor: '0.00',
      movimentacoesComFinalidade: 0,
      movimentacoesSemFinalidade: 0,
      distribuicaoCategorias: [],
      distribuicaoOutrasMovimentacoes: [],
      competenciaC6Indeterminada: false,
      itauIndeterminado: false,
      insights: [],
      posicoesConfirmadas: 0,
      receitasConfirmadas: 0,
      pendencias: 0,
      integridadePromocao: { estado: 'indeterminada' },
      vigenciaSantander: V({}),
      periodo: null,
      pagamentosCartaoSemVinculoComprovado: { quantidade: 0, total: null }
    }
    ;(window as unknown as { aureon: unknown }).aureon = {
      home: { resumo: vi.fn().mockResolvedValue(resumo) },
      patrimonio: { listarPosicoes: vi.fn().mockResolvedValue([]) },
      movimentacoes: { listar: vi.fn().mockResolvedValue([]) }
    }
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-totais-indeterminados')).toHaveTextContent('Não foi possível ler ou verificar os dados'))
    expect(screen.queryByTestId('home-vazio')).not.toBeInTheDocument()
  })
})
