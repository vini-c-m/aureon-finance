// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClassificacaoPatrimonialEditor } from './ClassificacaoPatrimonialEditor'
import { Patrimonio } from './Patrimonio'
import type { PosicaoIpc } from '../../../application/ipc-contract'

/** S6 — Patrimônio: selo de aprendizado distinto de "Classificado manualmente" e composição atualizada após salvar (sem sair da tela). */
const TAXONOMIA = [
  { categoria: 'Renda Variável', subcategoria: 'Opções' },
  { categoria: 'Renda Fixa', subcategoria: 'CDB' }
]

describe('ClassificacaoPatrimonialEditor — proveniência (S6)', () => {
  const props = { entidadeDefinitivaId: 1, categoria: 'Renda Variável', subcategoria: 'Opções', versao: 1, taxonomia: TAXONOMIA, onAtualizado: () => {} }

  it('reaplicada por aprendizado: "Aprendido da sua decisão anterior" (e não "Classificado manualmente")', () => {
    render(<ClassificacaoPatrimonialEditor {...props} origem="manual" aprendidaDeDecisaoAnterior />)
    expect(screen.getByTestId('classificacao-patrimonial-origem-aprendida-1')).toHaveTextContent('Aprendido da sua decisão anterior')
    expect(screen.queryByTestId('classificacao-patrimonial-origem-manual-1')).not.toBeInTheDocument()
  })

  it('digitada nesta posição continua "Classificado manualmente"', () => {
    render(<ClassificacaoPatrimonialEditor {...props} origem="manual" />)
    expect(screen.getByTestId('classificacao-patrimonial-origem-manual-1')).toHaveTextContent('Classificado manualmente')
    expect(screen.queryByTestId('classificacao-patrimonial-origem-aprendida-1')).not.toBeInTheDocument()
  })

  it('depois de corrigir uma posição aprendida, o selo passa a "digitada" (a proveniência é limpa)', async () => {
    const atualizar = vi.fn()
    ;(window as unknown as { aureon: unknown }).aureon = {
      patrimonio: { classificarComAprendizado: vi.fn().mockResolvedValue({ sucesso: true, versao: 2 }) },
      classificacao: { obter: vi.fn() }
    }
    const user = userEvent.setup()
    render(<ClassificacaoPatrimonialEditor {...props} origem="manual" aprendidaDeDecisaoAnterior onAtualizado={atualizar} />)
    await user.click(screen.getByTestId('classificacao-patrimonial-editar-1'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-1'), 'Renda Fixa')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-1'), 'CDB')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-1'))
    await waitFor(() => expect(atualizar).toHaveBeenCalledWith(expect.objectContaining({ origem: 'manual', aprendidaDeDecisaoAnterior: false, versao: 2 })))
  })
})

describe('Patrimônio — composição por categoria acompanha o salvar (S6)', () => {
  const POSICAO: PosicaoIpc = {
    id: 7, ativo: 'Ativo Sintetico', codigoAtivo: null, quantidade: null, precoFechamento: null, precoMedio: null, saldoBruto: '1000.00', classeAtivo: 'Alternativos', valorAplicado: null,
    percentualAlocacao: 100, dataPosicao: '2026-03-31', titular: 'Titular Sintetico A', tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, instituicao: null, ganho: null,
    percentualGanho: null, periodoAno: 2026, periodoMes: 3, aindaSemPeriodoResolvido: false, versao: 0
  }
  const fonte = (categoria: string | null, subcategoria: string | null) => ({
    origem: 'Ativos', temCobertura: true, totalDentroDaFonte: '1000.00', quantidadePosicoes: 1, quantidadeSemClassificacao: categoria === null ? 1 : 0, ambiguidadeTemporal: false,
    composicaoPorCategoria: [{ categoria, subcategoria, valor: '1000.00', quantidade: 1, percentualDentroDaFonte: 100 }], composicaoPorAtivo: []
  })
  const resumo = (ativos: unknown) => ({
    periodo: { ano: 2026, mes: 3 }, visao: { tipo: 'consolidado' },
    fontes: [ativos],
    patrimonioTotal: { disponivel: true, total: '1000.00', baseadoEm: 'Ativos', competenciaMensal: false }
  })

  it('depois de salvar a classificação de uma posição, a composição é relida e mostra a nova categoria na mesma tela', async () => {
    const resumoCarteiraMensal = vi.fn().mockResolvedValueOnce(resumo(fonte(null, null))).mockResolvedValue(resumo(fonte('Renda Fixa', 'CDB')))
    ;(window as unknown as { aureon: unknown }).aureon = {
      patrimonio: {
        listarPosicoes: vi.fn().mockResolvedValue([POSICAO]),
        listarReceitas: vi.fn().mockResolvedValue([]),
        mesesDisponiveis: vi.fn().mockResolvedValue([{ ano: 2026, mes: 3 }]),
        resumoCarteiraMensal,
        titularesDisponiveis: vi.fn().mockResolvedValue([]),
        documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]),
        declararCompetencia: vi.fn(),
        taxonomiaListar: vi.fn().mockResolvedValue(TAXONOMIA),
        classificarComAprendizado: vi.fn().mockResolvedValue({ sucesso: true, versao: 1 })
      },
      classificacao: { obter: vi.fn(), corrigir: vi.fn() },
      resultadoRealizado: { periodosDisponiveis: vi.fn().mockResolvedValue({ vigente: false, periodos: [] }), mensal: vi.fn() },
      rendasRecebidas: { periodosDisponiveis: vi.fn().mockResolvedValue({ estado: 'ausente', periodos: [] }), mensal: vi.fn() }
    }
    const user = userEvent.setup()
    render(<Patrimonio />)
    await screen.findByTestId('patrimonio-composicao')
    expect(screen.queryByTestId('patrimonio-composicao-item-Renda Fixa · CDB')).not.toBeInTheDocument()

    await user.click(await screen.findByTestId('classificacao-patrimonial-editar-7'))
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-categoria-7'), 'Renda Fixa')
    await user.selectOptions(screen.getByTestId('classificacao-patrimonial-subcategoria-7'), 'CDB')
    await user.click(screen.getByTestId('classificacao-patrimonial-salvar-7'))

    await waitFor(() => expect(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · CDB')).toBeInTheDocument())
    expect(resumoCarteiraMensal).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('patrimonio-composicao')).toBeInTheDocument() // a tela não voltou a "carregando"
  })
})
