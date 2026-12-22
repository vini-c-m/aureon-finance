// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { Home } from './Home'
import { VigenciaSantanderHome } from '../financeiro/VigenciaSantander'
import type { ResumoHome, VigenciaSantanderHomeIpc } from '../../../application/ipc-contract'

/** Aviso da Home: só reage ao DTO. Falha de leitura e ausência nunca são "sem problema". */
const V = (p: Partial<VigenciaSantanderHomeIpc> & Pick<VigenciaSantanderHomeIpc, 'estado'>): VigenciaSantanderHomeIpc => ({
  extratos: 0,
  vigentes: 0,
  naoVigentes: 0,
  emConflito: 0,
  naoAvaliados: 0,
  decisoesForaDaVigencia: 0,
  correcoesNaoReconhecidas: 0,
  filtroAtivo: false,
  totaisSantanderIndeterminados: false,
  totaisIncluemDocumentosNaoVigentes: false,
  totaisNaoConfirmados: false,
  ...p
})

describe('VigenciaSantanderHome (componente)', () => {
  it('totais confirmados: nada é renderizado', () => {
    const a = render(<VigenciaSantanderHome vigencia={V({ estado: 'sem-extrato-santander' })} testId="v" />)
    expect(a.container).toBeEmptyDOMElement()
    const b = render(<VigenciaSantanderHome vigencia={V({ estado: 'definida', extratos: 2, vigentes: 2 })} testId="v" />)
    expect(b.container).toBeEmptyDOMElement()
  })

  it('cada motivo de insegurança tem aviso explícito de "não confirmados" e de filtro inativo', () => {
    const casos: [VigenciaSantanderHomeIpc, string, string][] = [
      [V({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisNaoConfirmados: true }), 'em-conflito', '2 extratos Santander estão em conflito de versão'],
      [V({ estado: 'nao-avaliada', extratos: 1, naoAvaliados: 1, totaisNaoConfirmados: true }), 'nao-avaliada', '1 extrato Santander ainda não teve a versão em uso avaliada'],
      [V({ estado: 'definida', extratos: 3, vigentes: 1, naoVigentes: 2, totaisIncluemDocumentosNaoVigentes: true, totaisNaoConfirmados: true }), 'definida', '2 extratos Santander além do que está em uso'],
      [V({ estado: 'indeterminada', totaisNaoConfirmados: true }), 'indeterminada', 'Não foi possível verificar a versão em uso']
    ]
    for (const [vigencia, estado, texto] of casos) {
      const r = render(<VigenciaSantanderHome vigencia={vigencia} testId="v" />)
      const aviso = r.getByTestId('v')
      expect(aviso).toHaveAttribute('data-estado', estado)
      expect(aviso).toHaveTextContent('Totais da Home não confirmados')
      expect(aviso).toHaveTextContent(texto)
      expect(aviso).toHaveTextContent('O filtro de versão em uso ainda não está ativo')
      expect(aviso).toHaveTextContent('Destaques, quando aparecem, vêm marcados como parciais')
      r.unmount()
    }
  })

  it('correção do usuário fora da vigência é mencionada (e não se perde)', () => {
    render(<VigenciaSantanderHome vigencia={V({ estado: 'definida', extratos: 2, vigentes: 1, naoVigentes: 1, decisoesForaDaVigencia: 3, totaisIncluemDocumentosNaoVigentes: true, totaisNaoConfirmados: true })} testId="v" />)
    expect(screen.getByTestId('v')).toHaveTextContent('3 correções suas estão em extrato que não é o que está em uso e não se perde')
  })
})

const RESUMO: ResumoHome = {
  documentosProcessados: 2,
  movimentacoesConfirmadas: 10,
  entradasObservadas: 3,
  entradasValor: '300.00',
  salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 3, demaisEntradasValor: '300.00' },
  saidasObservadas: 7,
  saidasValor: '-700.00',
  movimentacoesComFinalidade: 5,
  movimentacoesSemFinalidade: 5,
  distribuicaoCategorias: [],
  distribuicaoOutrasMovimentacoes: [],
  competenciaC6Indeterminada: false,
  itauIndeterminado: false,
  insights: [],
  posicoesConfirmadas: 0,
  receitasConfirmadas: 0,
  pendencias: 0,
  integridadePromocao: { estado: 'completa' },
  vigenciaSantander: V({ estado: 'sem-extrato-santander' }),
  periodo: null,
  pagamentosCartaoSemVinculoComprovado: { quantidade: 0, total: null }
}

function configurar(resumo: ResumoHome) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    home: { resumo: vi.fn().mockResolvedValue(resumo) },
    pendencias: { resumo: vi.fn().mockResolvedValue({ prontas: 0, necessitaDecisao: resumo.pendencias, grupos: [], itensProntos: [] }) },
    vigenciaSantander: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', grupos: [], filtroAtivo: false, santanderIndeterminado: false }) },
    faturasItau: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false }) },
    faturaC6: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', pendentes: [], decisoesAtivas: [] }) },
    patrimonio: { listarPosicoes: vi.fn().mockResolvedValue([]) }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Home — totais não confirmados por vigência Santander', () => {
  it('mostra o aviso junto dos valores (que continuam visíveis) e nenhum insight', async () => {
    configurar({ ...RESUMO, vigenciaSantander: V({ estado: 'em-conflito', extratos: 2, emConflito: 2, totaisNaoConfirmados: true }) })
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-vigencia')).toHaveAttribute('data-estado', 'em-conflito'))
    expect(screen.getByTestId('home-decisoes')).toBeInTheDocument()
    expect(screen.queryByTestId('home-insights')).not.toBeInTheDocument()
  })

  it('sem problema comprovado: nenhum aviso', async () => {
    configurar(RESUMO)
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-decisoes')).toBeInTheDocument())
    expect(screen.queryByTestId('home-vigencia')).not.toBeInTheDocument()
  })

  it('leitura indeterminada aparece como aviso próprio, nunca como "sem problema"', async () => {
    configurar({ ...RESUMO, vigenciaSantander: V({ estado: 'indeterminada', totaisNaoConfirmados: true }) })
    render(<Home onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('home-vigencia')).toHaveAttribute('data-estado', 'indeterminada'))
  })
})
