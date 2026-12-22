// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Patrimonio } from './Patrimonio'
import { App } from '../App'
import type { PosicaoIpc, ReceitaIpc } from '../../../application/ipc-contract'

/**
 * Patrimônio por titular (correção pós-demo) — `titular` só existe quando o
 * PRÓPRIO documento prova quem é (aqui, sintético — nunca o nome real do
 * usuário). BTG (sem essa evidência) sempre entra com `titular: null` e
 * nunca deve aparecer sob uma aba de titular específico, só em Consolidado.
 */

const POSICAO_XP_TITULAR_A: PosicaoIpc = {
  id: 1,
  ativo: 'Fundo Alternativo A',
  codigoAtivo: null,
  quantidade: null,
  precoFechamento: null,
  precoMedio: null,
  saldoBruto: '10000.00',
  classeAtivo: 'Alternativos',
  valorAplicado: '9000.00',
  percentualAlocacao: 50,
  dataPosicao: '2026-03-31',
  titular: 'Titular Sintetico A',
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  instituicao: null,
  ganho: null,
  percentualGanho: null,
  periodoAno: null,
  periodoMes: null,
  aindaSemPeriodoResolvido: false,
  versao: 0
}

const POSICAO_XP_TITULAR_B: PosicaoIpc = {
  id: 2,
  ativo: 'Fundo Alternativo B',
  codigoAtivo: null,
  quantidade: null,
  precoFechamento: null,
  precoMedio: null,
  saldoBruto: '5000.00',
  classeAtivo: 'Alternativos',
  valorAplicado: '4500.00',
  percentualAlocacao: 50,
  dataPosicao: '2026-03-31',
  titular: 'Titular Sintetico B',
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  instituicao: null,
  ganho: null,
  percentualGanho: null,
  periodoAno: null,
  periodoMes: null,
  aindaSemPeriodoResolvido: false,
  versao: 0
}

const POSICAO_BTG_SEM_TITULAR: PosicaoIpc = {
  id: 3,
  ativo: 'AAAA3',
  codigoAtivo: 'AAAA3',
  quantidade: 100,
  precoFechamento: '10.00',
  precoMedio: '9.00',
  saldoBruto: '1000.00',
  classeAtivo: null,
  valorAplicado: null,
  percentualAlocacao: null,
  dataPosicao: null,
  titular: null,
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  instituicao: null,
  ganho: null,
  percentualGanho: null,
  periodoAno: null,
  periodoMes: null,
  aindaSemPeriodoResolvido: true,
  versao: 0
}

const RECEITA_BTG: ReceitaIpc = {
  id: 1,
  descricao: 'DIVIDENDOS - AAAA3',
  tipoProvento: 'Dividendo',
  dataLiquidacao: '2026-03-10',
  valor: '50.00',
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null,
  instituicao: null,
  versao: 0
}

beforeEach(() => {
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: {
      listarPosicoes: vi.fn().mockResolvedValue([POSICAO_XP_TITULAR_A, POSICAO_XP_TITULAR_B, POSICAO_BTG_SEM_TITULAR]),
      listarReceitas: vi.fn().mockResolvedValue([RECEITA_BTG]),
      // Resumo da Carteira (Fase 5) é renderizado dentro de Patrimônio — sem posição datada
      // sintética nestes testes, fica no estado "vazio", nunca interfere nas asserções existentes.
      mesesDisponiveis: vi.fn().mockResolvedValue([]),
      resumoCarteiraMensal: vi.fn(),
      titularesDisponiveis: vi.fn().mockResolvedValue([]),
      documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]),
      declararCompetencia: vi.fn().mockResolvedValue({ sucesso: true, versao: 1 }),
      taxonomiaListar: vi.fn().mockResolvedValue([]),
      classificarComAprendizado: vi.fn()
    },
    // Resultado Realizado é renderizado dentro de Patrimônio — sem snapshot vigente
    // sintético nestes testes, fica no estado "sem-vigente", nunca interfere nas asserções existentes.
    resultadoRealizado: {
      periodosDisponiveis: vi.fn().mockResolvedValue({ vigente: false, periodos: [] }),
      mensal: vi.fn()
    },
    // Meus Proventos: sem extrato de conta por padrão — nunca interfere nas asserções existentes.
    rendasRecebidas: {
      periodosDisponiveis: vi.fn().mockResolvedValue({ estado: 'ausente', periodos: [] }),
      mensal: vi.fn()
    }
  }
})

describe('Patrimônio por titular (correção pós-demo)', () => {
  it('recorte não é patrimônio consolidado e fonte não comprova instituição', async () => {
    const user = userEvent.setup()
    render(<Patrimonio />)
    await screen.findByTestId('patrimonio-resumo')
    expect(screen.getByTestId('patrimonio-resumo')).toHaveTextContent('Soma das posições listadas — não consolidada')
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('R$ 16.000,00')
    await user.click(screen.getByRole('button', { name: /Sem titular comprovado \(1\)/ }))
    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(1)
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('R$ 1.000,00')
    // Nenhuma fonte prova a instituição no conteúdo (regra F3-C) — o filtro de instituição não oferece escolha e não é exibido
    expect(screen.queryByRole('group', { name: 'Filtrar por instituição' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Sem instituição comprovada$/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('R$ 1.000,00')
    expect(screen.queryByRole('button', { name: /^XP$/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^BTG$/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(3)
    expect(screen.getByTestId('patrimonio-total-pendente')).toHaveTextContent('Consolidação pendente')
  })
  it('compõe titular e classe; recorte ausente não se transforma em valor zero', async () => {
    const user = userEvent.setup()
    render(<Patrimonio />)
    await screen.findByTestId('patrimonio-resumo')
    await user.click(screen.getByTestId('filtro-titular-Titular Sintetico A'))
    await user.click(screen.getByRole('button', { name: /^Alternativos$/ }))
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('R$ 10.000,00')
    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: /^Sem classe identificada$/ }))
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('Sem posições no recorte')
    expect(screen.getByTestId('patrimonio-valor-recorte')).not.toHaveTextContent('R$ 0,00')
    expect(screen.queryByTestId('posicoes-lista')).not.toBeInTheDocument()
  })
  it('mostra abas Consolidado + um botão por titular realmente observado no documento', async () => {
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    expect(screen.getByTestId('filtro-titular-consolidado')).toBeInTheDocument()
    expect(screen.getByTestId('filtro-titular-Titular Sintetico A')).toBeInTheDocument()
    expect(screen.getByTestId('filtro-titular-Titular Sintetico B')).toBeInTheDocument()
  })

  it('Consolidado soma TODAS as posições, inclusive a sem titular (BTG)', async () => {
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    // Gate de dupla contagem Ativos↔BTG↔XP (Fase 5) — hero nunca mostra soma cruzando fontes.
    expect(screen.getByTestId('patrimonio-total-pendente')).toHaveTextContent('Consolidação pendente')
    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(3)
  })

  it('aba de um titular específico mostra só as posições PROVADAS dele — nunca a posição sem titular (BTG)', async () => {
    const user = userEvent.setup()
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    await user.click(screen.getByTestId('filtro-titular-Titular Sintetico A'))

    expect(screen.getByTestId('posicao-1')).toBeInTheDocument()
    expect(screen.queryByTestId('posicao-2')).not.toBeInTheDocument()
    expect(screen.queryByTestId('posicao-3')).not.toBeInTheDocument()
    // Receita (BTG, sem titular provado) não é filtrada por `filtroTitular` — a apresentação de
    // proventos migrou para `<MeusProventos />` (Fase 6), sempre Consolidado, própria cobertura
    // em MeusProventos.test.tsx.
  })

  it('nota explícita de "sem titular identificado" aparece só no Consolidado, com a contagem real', async () => {
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    expect(screen.getByTestId('patrimonio-titular-nao-identificado')).toHaveTextContent('1 posição sem titular identificado')
  })

  it('nunca deixa uma posição repetida sem titular parecer duplicado acidental: aviso explícito aparece', async () => {
    ;(window as unknown as { aureon: { patrimonio: { listarPosicoes: () => Promise<PosicaoIpc[]> } } }).aureon.patrimonio.listarPosicoes =
      vi.fn().mockResolvedValue([POSICAO_BTG_SEM_TITULAR, { ...POSICAO_BTG_SEM_TITULAR, id: 4, saldoBruto: '2000.00' }])
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    expect(screen.getByTestId('patrimonio-nota-repeticao')).toBeInTheDocument()
  })

  it('sem repetição real, o aviso de duplicidade não aparece', async () => {
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    expect(screen.queryByTestId('patrimonio-nota-repeticao')).not.toBeInTheDocument()
  })

  it('o módulo "Insights do Aureon" não existe mais (redundante: maior posição e classe já estão na lista/composição)', async () => {
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())
    expect(screen.queryByTestId('patrimonio-insights')).not.toBeInTheDocument()
    expect(screen.queryByTestId('patrimonio-maiores-posicoes')).not.toBeInTheDocument()
  })
})

/**
 * Composição: UMA visualização principal, a da fonte "Ativos" (`fontes[Ativos].composicaoPorCategoria`) com o
 * percentual canônico do backend. Antes havia uma "Composição por classe" que misturava Ativos, BTG e XP (e um treemap):
 * mesclar fontes sem correspondência comprovada superestimava percentuais — por isso saiu. A classe de ativo de cada posição
 * (inclusive "Sem classe identificada") continua na lista de Posições e nos filtros de classe.
 */
describe('Composição do patrimônio — uma visualização principal, a da fonte Ativos', () => {
  const ATIVOS = {
    origem: 'Ativos', temCobertura: true, totalDentroDaFonte: '2000.00', quantidadePosicoes: 4, quantidadeSemClassificacao: 1, ambiguidadeTemporal: false,
    composicaoPorCategoria: [
      { categoria: 'Renda Fixa', subcategoria: 'Pós-fixado', valor: '1200.00', quantidade: 2, percentualDentroDaFonte: 60 },
      { categoria: null, subcategoria: null, valor: '800.00', quantidade: 2, percentualDentroDaFonte: 40 }
    ],
    composicaoPorAtivo: []
  }
  const SEM = (origem: string) => ({ origem, temCobertura: false, totalDentroDaFonte: null, quantidadePosicoes: 0, quantidadeSemClassificacao: 0, ambiguidadeTemporal: false, composicaoPorCategoria: [], composicaoPorAtivo: [] })
  const RESUMO_COM_TOTAL = {
    periodo: { ano: 2026, mes: 3 }, visao: { tipo: 'consolidado' },
    fontes: [{ ...SEM('BTG'), temCobertura: true, totalDentroDaFonte: '1000.00', quantidadePosicoes: 1 }, SEM('XP'), ATIVOS],
    patrimonioTotal: { disponivel: true, total: '2000.00', baseadoEm: 'Ativos', competenciaMensal: false }
  }
  // Posições XP com a competência da base (2026-03): com um mês declarado, só entram as do mês mais recente (+ as sem data por natureza).
  const em03 = (p: PosicaoIpc): PosicaoIpc => ({ ...p, periodoAno: 2026, periodoMes: 3 })
  function montarComResumo(posicoes: PosicaoIpc[], resumo: unknown, meses = [{ ano: 2026, mes: 3 }]) {
    const patr = (window as unknown as { aureon: { patrimonio: Record<string, unknown> } }).aureon.patrimonio
    patr.listarPosicoes = vi.fn().mockResolvedValue(posicoes)
    patr.mesesDisponiveis = vi.fn().mockResolvedValue(meses)
    patr.resumoCarteiraMensal = vi.fn().mockResolvedValue(resumo)
    return patr.resumoCarteiraMensal as ReturnType<typeof vi.fn>
  }

  it('o patrimônio informado e a composição vêm da fonte Ativos; a soma das posições exibidas é um número SEPARADO e rotulado, nunca o patrimônio', async () => {
    montarComResumo([em03(POSICAO_XP_TITULAR_A), em03(POSICAO_XP_TITULAR_B), POSICAO_BTG_SEM_TITULAR], RESUMO_COM_TOTAL)
    render(<Patrimonio />)
    await screen.findByTestId('resumo-carteira-patrimonio-total-valor')
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-valor')).toHaveTextContent('R$ 2.000,00')
    expect(screen.getByTestId('patrimonio-principal-origem')).toHaveTextContent('Ativos')
    // composição única, com o percentual canônico
    expect(screen.getAllByTestId('patrimonio-composicao')).toHaveLength(1)
    expect(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · Pós-fixado')).toHaveTextContent('60,0%')
    expect(screen.getByTestId('patrimonio-composicao-item-Sem classificação identificada')).toHaveTextContent('40,0%')
    // a soma das posições (16.000,00: três posições, fontes distintas) continua visível, mas rebaixada e rotulada
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('R$ 16.000,00')
    expect(screen.getByTestId('patrimonio-resumo')).toHaveTextContent('Consolidação pendente')
    // O rótulo ("não consolidada") segue visível; a frase que o repetia fica no ⓘ, a um clique
    expect(screen.getByTestId('patrimonio-resumo')).toHaveTextContent('Soma das posições listadas — não consolidada')
    await userEvent.setup().click(screen.getByTestId('patrimonio-soma-explicacao-botao'))
    expect(screen.getByTestId('patrimonio-soma-explicacao')).toHaveTextContent('não patrimônio consolidado')
    expect(screen.getByTestId('patrimonio-principal')).not.toHaveTextContent('16.000,00')
  })

  it('treemap e "Maiores posições" não existem mais; nenhuma "Composição por classe" mistura fontes', async () => {
    montarComResumo([POSICAO_XP_TITULAR_A, POSICAO_BTG_SEM_TITULAR], RESUMO_COM_TOTAL)
    render(<Patrimonio />)
    await screen.findByTestId('patrimonio-composicao')
    expect(screen.queryByTestId('patrimonio-treemap')).not.toBeInTheDocument()
    expect(screen.queryByTestId('patrimonio-maiores-posicoes')).not.toBeInTheDocument()
    expect(screen.queryByTestId('patrimonio-composicao-nota-fontes')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Composição por classe' })).not.toBeInTheDocument()
  })

  it('sem competência declarada: o patrimônio informado fica INDISPONÍVEL (sem composição) e a lista de posições segue completa', async () => {
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())
    expect(screen.getByTestId('resumo-carteira-vazio')).toHaveTextContent('Indisponível')
    expect(screen.queryByTestId('patrimonio-composicao')).not.toBeInTheDocument()
    expect(screen.queryByTestId('resumo-carteira-patrimonio-total')).not.toBeInTheDocument()
    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(3)
  })

  it('documento sem competência: a tela oferece declarar o mês e, depois da declaração humana, o patrimônio informado e a composição aparecem (sem recarregar o app)', async () => {
    const user = userEvent.setup()
    const patr = (window as unknown as { aureon: { patrimonio: Record<string, unknown> } }).aureon.patrimonio
    patr.listarPosicoes = vi.fn().mockResolvedValue([POSICAO_BTG_SEM_TITULAR])
    let declarado = false
    patr.mesesDisponiveis = vi.fn().mockImplementation(async () => (declarado ? [{ ano: 2026, mes: 3 }] : []))
    patr.resumoCarteiraMensal = vi.fn().mockResolvedValue(RESUMO_COM_TOTAL)
    patr.documentosComCompetenciaPendente = vi.fn().mockImplementation(async () => (declarado ? [] : [{ documentoFisicoId: 'doc-1', nomeArquivoOriginal: 'ativos-sintetico.xls' }]))
    patr.declararCompetencia = vi.fn().mockImplementation(async () => { declarado = true; return { sucesso: true, versao: 1 } })
    await renderizarAppComCompetenciaPendente()
    await screen.findByTestId('resumo-carteira-vazio')
    expect(screen.queryByTestId('patrimonio-composicao')).not.toBeInTheDocument()
    const pendente = await screen.findByTestId('resumo-carteira-competencia-pendente-doc-1')
    await user.selectOptions(within(pendente).getByLabelText('Ano do documento'), '2026')
    await user.selectOptions(within(pendente).getByLabelText('Mês do documento'), '3')
    await user.click(within(pendente).getByRole('button', { name: 'Confirmar mês' }))
    await screen.findByTestId('resumo-carteira-patrimonio-total-valor')
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-valor')).toHaveTextContent('R$ 2.000,00')
    expect(screen.getByTestId('patrimonio-composicao')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('nav-selo-pendencias')).not.toBeInTheDocument())
    expect(screen.getByTestId('nav-patrimonio')).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByTestId('resumo-carteira-competencia-pendente')).not.toBeInTheDocument()
  })

  it.each([false, true])('declaração no mesmo mês/visão recarrega resumo; outras pendências restantes: %s', async (outrasPendencias) => {
    const user = userEvent.setup()
    const patr = window.aureon.patrimonio
    const bloqueado = {
      ...RESUMO_COM_TOTAL,
      patrimonioTotal: { disponivel: false, motivo: 'ativos-ambiguos' },
      fontes: RESUMO_COM_TOTAL.fontes.map((f) => f.origem === 'Ativos' ? { ...f, ambiguidadeTemporal: true } : f)
    }
    const consultar = montarComResumo([em03(POSICAO_BTG_SEM_TITULAR)], bloqueado)
    let declarado = false
    const docs = [{ documentoFisicoId: 'doc-1', nomeArquivoOriginal: 'ativos-sintetico.xls' }]
    const restantes = outrasPendencias ? [{ documentoFisicoId: 'doc-2', nomeArquivoOriginal: 'outro-sintetico.xls' }] : []
    patr.documentosComCompetenciaPendente = vi.fn().mockImplementation(async () => declarado ? restantes : [...docs, ...restantes])
    patr.declararCompetencia = vi.fn().mockImplementation(async () => { declarado = true; return { sucesso: true, versao: 1 } })
    consultar.mockImplementation(async () => declarado && !outrasPendencias ? RESUMO_COM_TOTAL : bloqueado)
    render(<Patrimonio />)
    await screen.findByTestId('resumo-carteira-nota-consolidacao')
    const chamadasAntes = consultar.mock.calls.length
    const form = within(screen.getByTestId('declarar-competencia-doc-1'))
    await user.selectOptions(form.getByLabelText('Ano do documento'), '2026')
    await user.selectOptions(form.getByLabelText('Mês do documento'), '3')
    await user.click(form.getByRole('button', { name: 'Confirmar mês' }))
    await waitFor(() => expect(consultar.mock.calls.length).toBeGreaterThan(chamadasAntes))
    expect(consultar).toHaveBeenLastCalledWith({ ano: 2026, mes: 3 }, { tipo: 'consolidado' })
    await waitFor(() => expect(screen.queryByTestId('declarar-competencia-doc-1')).not.toBeInTheDocument())
    if (outrasPendencias) {
      expect(screen.getByTestId('declarar-competencia-doc-2')).toBeInTheDocument()
      expect(screen.queryByTestId('resumo-carteira-patrimonio-total-valor')).not.toBeInTheDocument()
      expect(screen.queryByTestId('patrimonio-composicao')).not.toBeInTheDocument()
    } else {
      expect(await screen.findByTestId('resumo-carteira-patrimonio-total-valor')).toHaveTextContent('R$ 2.000,00')
      expect(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · Pós-fixado')).toHaveTextContent('60,0%')
      expect(screen.getByTestId('patrimonio-composicao-item-Sem classificação identificada')).toHaveTextContent('40,0%')
      expect(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · Pós-fixado')).toHaveTextContent('R$ 1.200,00')
      expect(screen.getByTestId('patrimonio-composicao-item-Sem classificação identificada')).toHaveTextContent('R$ 800,00')
      expect(screen.queryByTestId('resumo-carteira-competencia-pendente')).not.toBeInTheDocument()
    }
  })

  it.each(['conflito', 'falha'] as const)('declaração com %s não dispara refresh de sucesso', async (modo) => {
    const user = userEvent.setup()
    const patr = window.aureon.patrimonio
    const consultar = montarComResumo([em03(POSICAO_BTG_SEM_TITULAR)], RESUMO_COM_TOTAL)
    patr.documentosComCompetenciaPendente = vi.fn().mockResolvedValue([{ documentoFisicoId: 'doc-1' }])
    patr.declararCompetencia = modo === 'conflito'
      ? vi.fn().mockResolvedValue({ sucesso: false, motivo: 'conflito_versao' })
      : vi.fn().mockRejectedValue(new Error('falha sintética'))
    await renderizarAppComCompetenciaPendente()
    await screen.findByTestId('resumo-carteira-patrimonio-total-valor')
    const antes = [consultar.mock.calls.length, vi.mocked(patr.listarPosicoes).mock.calls.length, vi.mocked(patr.documentosComCompetenciaPendente).mock.calls.length]
    const form = within(await screen.findByTestId('declarar-competencia-doc-1'))
    await user.selectOptions(form.getByLabelText('Ano do documento'), '2026')
    await user.selectOptions(form.getByLabelText('Mês do documento'), '3')
    await user.click(form.getByRole('button', { name: 'Confirmar mês' }))
    await form.findByText('Não foi possível salvar — tente novamente.')
    expect([consultar.mock.calls.length, vi.mocked(patr.listarPosicoes).mock.calls.length, vi.mocked(patr.documentosComCompetenciaPendente).mock.calls.length]).toEqual(antes)
    expect(screen.getByTestId('declarar-competencia-doc-1')).toBeInTheDocument()
    expect(screen.getByTestId('nav-selo-pendencias')).toHaveTextContent('1')
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-valor')).toHaveTextContent('R$ 2.000,00')
  })

  it('UI preserva quantidade decimal da consulta e valores monetários declarados independentes', async () => {
    const posicao = { ...em03(POSICAO_BTG_SEM_TITULAR), quantidade: -0.01, saldoBruto: '-150.00', valorAplicado: '-120.00', ganho: '-29.99', percentualGanho: -25.55 }
    const resumo = {
      ...RESUMO_COM_TOTAL,
      fontes: [SEM('BTG'), SEM('XP'), { ...ATIVOS, totalDentroDaFonte: '-150.00', composicaoPorCategoria: [
        { categoria: null, subcategoria: null, valor: '-150.00', quantidade: 1, percentualDentroDaFonte: 100 }
      ] }],
      patrimonioTotal: { ...RESUMO_COM_TOTAL.patrimonioTotal, total: '-150.00' }
    }
    montarComResumo([posicao], resumo)
    render(<Patrimonio />)
    const linha = await screen.findByTestId(`posicao-${posicao.id}`)
    expect(linha).toHaveTextContent('-0,01 unidades') // Mesma quantidade da consulta, escrita em pt-BR (nenhum dígito cortado)
    expect(linha).toHaveTextContent(/-\s*R\$\s*150,00/)
    expect(await screen.findByTestId('resumo-carteira-patrimonio-total-valor')).toHaveTextContent(/[-−]\s*R\$\s*150,00/)
    expect(screen.getByTestId('patrimonio-composicao-item-Sem classificação identificada')).toHaveTextContent('100,0%')
  })

  it('classe negativa vinda do backend não vira arco: fica fora do gráfico, na legenda, com nota', async () => {
    const resumo = {
      ...RESUMO_COM_TOTAL,
      fontes: RESUMO_COM_TOTAL.fontes.map((f) => (f.origem === 'Ativos'
        ? { ...f, composicaoPorCategoria: [
            { categoria: null, subcategoria: null, valor: '2165.00', quantidade: 3, percentualDentroDaFonte: 108.25 },
            { categoria: 'Renda Variável', subcategoria: 'Opções', valor: '-165.00', quantidade: 1, percentualDentroDaFonte: -8.25 }
          ] }
        : f))
    }
    montarComResumo([POSICAO_XP_TITULAR_A], resumo)
    const { container } = render(<Patrimonio />)
    await screen.findByTestId('patrimonio-composicao')
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(1)
    expect(screen.getByTestId('patrimonio-composicao-item-Renda Variável · Opções')).toHaveTextContent('fora do gráfico')
    expect(screen.getByTestId('patrimonio-composicao-nota-negativas')).toHaveTextContent('Renda Variável · Opções')
    expect(screen.getByTestId('patrimonio-composicao-nota-percentual')).toBeInTheDocument()
  })

  it('o MESMO recorte (data-base e titular) orienta o patrimônio informado e a lista; "sem titular" nunca vira visão por titular', async () => {
    const user = userEvent.setup()
    const resumoMock = montarComResumo([em03(POSICAO_XP_TITULAR_A), em03(POSICAO_XP_TITULAR_B), POSICAO_BTG_SEM_TITULAR], RESUMO_COM_TOTAL)
    render(<Patrimonio />)
    await screen.findByTestId('resumo-carteira-patrimonio-total-valor')
    expect(resumoMock).toHaveBeenLastCalledWith({ ano: 2026, mes: 3 }, { tipo: 'consolidado' })
    await user.click(screen.getByTestId('filtro-titular-Titular Sintetico A'))
    await waitFor(() => expect(resumoMock).toHaveBeenLastCalledWith({ ano: 2026, mes: 3 }, { tipo: 'titular', nome: 'Titular Sintetico A' }))
    await user.click(screen.getByRole('button', { name: /Sem titular comprovado \(1\)/ }))
    await waitFor(() => expect(resumoMock).toHaveBeenLastCalledWith({ ano: 2026, mes: 3 }, { tipo: 'consolidado' }))
  })

  it('fontes separadas existem como contexto secundário e nunca são somadas ao patrimônio informado', async () => {
    montarComResumo([POSICAO_XP_TITULAR_A], RESUMO_COM_TOTAL)
    render(<Patrimonio />)
    await screen.findByTestId('resumo-carteira')
    expect(screen.getByTestId('resumo-carteira-fonte-BTG-total')).toHaveTextContent('1.000,00')
    expect(screen.getByTestId('resumo-carteira-fonte-XP-sem-cobertura')).toHaveTextContent('Sem posições confirmadas')
    expect(screen.getByTestId('resumo-carteira-fonte-Ativos')).toHaveTextContent('Base do patrimônio informado')
    expect(document.body.textContent).not.toContain('3.000,00') // 2.000 (Ativos) + 1.000 (BTG): soma proibida
  })

  it('a ordem da tela responde às perguntas: patrimônio e composição → posições → fontes separadas → leituras relacionadas', async () => {
    montarComResumo([POSICAO_XP_TITULAR_A], RESUMO_COM_TOTAL)
    render(<Patrimonio />)
    await screen.findByTestId('resumo-carteira')
    const ordem = ['patrimonio-principal', 'patrimonio-posicoes', 'resumo-carteira']
    const nos = ordem.map((id) => screen.getByTestId(id))
    for (let i = 1; i < nos.length; i++) expect(nos[i - 1]!.compareDocumentPosition(nos[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, `${ordem[i - 1]} antes de ${ordem[i]}`).toBeTruthy()
    const leituras = screen.getByRole('region', { name: 'Leituras financeiras relacionadas' })
    expect(nos[2]!.compareDocumentPosition(leituras) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(leituras).toContainElement(screen.getByTestId('meus-proventos'))
  })

  it('valores ocultos: nenhum valor monetário no hero, na composição nem nas fontes', async () => {
    try { localStorage.setItem('aureon:ocultarValores', 'true') } catch { /* sem storage */ }
    try {
      montarComResumo([POSICAO_XP_TITULAR_A], RESUMO_COM_TOTAL)
      const { container } = render(<Patrimonio />)
      await screen.findByTestId('resumo-carteira')
      const html = container.innerHTML
      for (const v of ['2.000,00', '1.200,00', '1.000,00', '10.000,00', '2000.00', '1200.00', '1000.00']) expect(html, `valor ${v} vazou`).not.toContain(v)
      expect(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · Pós-fixado').getAttribute('aria-label')).not.toMatch(/R\$/)
    } finally {
      try { localStorage.removeItem('aureon:ocultarValores') } catch { /* sem storage */ }
    }
  })

  it('sem nenhuma posição (estado vazio): não renderiza composição nem quebra por divisão por zero', async () => {
    montarComResumo([], RESUMO_COM_TOTAL)
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-vazio')).toBeInTheDocument())
    expect(screen.queryByTestId('patrimonio-composicao')).not.toBeInTheDocument()
  })
})

/**
 * Exploração compacta de Posições (NO-GO visual — recomposição): nunca renderiza dezenas
 * de cards grandes em sequência. Com poucas posições (≤ 8), mostra tudo direto (já coberto
 * pelos describes acima, sempre com 2-3 itens). Aqui cobrimos o caso com MUITAS posições —
 * nunca esconde dado (tudo continua acessível via "Ver todas" ou busca), só controla quanto
 * aparece de uma vez sem pedir.
 */
describe('Patrimônio — exploração compacta de Posições (busca e expansão, nunca esconde dado)', () => {
  function gerarPosicoes(qtd: number): PosicaoIpc[] {
    return Array.from({ length: qtd }, (_, i) => ({
      ...POSICAO_BTG_SEM_TITULAR,
      id: i + 1,
      ativo: `Ativo ${String(i + 1).padStart(2, '0')}`,
      codigoAtivo: `ATV${i + 1}`,
      saldoBruto: `${(qtd - i) * 100}.00` // decrescente, para ordem previsível por valor
    }))
  }

  it('com mais de 8 posições, mostra só as 8 maiores por valor e o botão "Ver todas"', async () => {
    ;(window as unknown as { aureon: { patrimonio: { listarPosicoes: () => Promise<PosicaoIpc[]>; listarReceitas: () => Promise<ReceitaIpc[]>; mesesDisponiveis: () => Promise<unknown[]>; resumoCarteiraMensal: () => Promise<unknown>; titularesDisponiveis: () => Promise<unknown[]>; documentosComCompetenciaPendente: () => Promise<unknown[]>; declararCompetencia: () => Promise<unknown>; taxonomiaListar: () => Promise<unknown[]>; classificarComAprendizado: () => Promise<unknown> } } }).aureon.patrimonio =
      {
        listarPosicoes: vi.fn().mockResolvedValue(gerarPosicoes(12)),
        listarReceitas: vi.fn().mockResolvedValue([]),
        mesesDisponiveis: vi.fn().mockResolvedValue([]),
        resumoCarteiraMensal: vi.fn(),
        titularesDisponiveis: vi.fn().mockResolvedValue([]),
        documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]),
        declararCompetencia: vi.fn().mockResolvedValue({ sucesso: true, versao: 1 }),
      taxonomiaListar: vi.fn().mockResolvedValue([]),
      classificarComAprendizado: vi.fn()
      }
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('posicoes-lista')).toBeInTheDocument())

    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(8)
    // A maior (Ativo 01, 1200.00) aparece; a menor (Ativo 12, 100.00) fica de fora até expandir.
    expect(screen.getByTestId('posicao-1')).toBeInTheDocument()
    expect(screen.queryByTestId('posicao-12')).not.toBeInTheDocument()
    expect(screen.getByTestId('patrimonio-ver-todas-posicoes')).toHaveTextContent('Ver todas as 12 posições')
  })

  it('clicar em "Ver todas" revela as demais posições — nenhum dado fica inacessível', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { aureon: { patrimonio: { listarPosicoes: () => Promise<PosicaoIpc[]>; listarReceitas: () => Promise<ReceitaIpc[]>; mesesDisponiveis: () => Promise<unknown[]>; resumoCarteiraMensal: () => Promise<unknown>; titularesDisponiveis: () => Promise<unknown[]>; documentosComCompetenciaPendente: () => Promise<unknown[]>; declararCompetencia: () => Promise<unknown>; taxonomiaListar: () => Promise<unknown[]>; classificarComAprendizado: () => Promise<unknown> } } }).aureon.patrimonio =
      {
        listarPosicoes: vi.fn().mockResolvedValue(gerarPosicoes(12)),
        listarReceitas: vi.fn().mockResolvedValue([]),
        mesesDisponiveis: vi.fn().mockResolvedValue([]),
        resumoCarteiraMensal: vi.fn(),
        titularesDisponiveis: vi.fn().mockResolvedValue([]),
        documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]),
        declararCompetencia: vi.fn().mockResolvedValue({ sucesso: true, versao: 1 }),
      taxonomiaListar: vi.fn().mockResolvedValue([]),
      classificarComAprendizado: vi.fn()
      }
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-ver-todas-posicoes')).toBeInTheDocument())

    await user.click(screen.getByTestId('patrimonio-ver-todas-posicoes'))

    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(12)
    expect(screen.getByTestId('posicao-12')).toBeInTheDocument()
    expect(screen.queryByTestId('patrimonio-ver-todas-posicoes')).not.toBeInTheDocument()
  })

  it('busca filtra por ativo/código, mostrando todos os resultados mesmo com truncamento ativo', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { aureon: { patrimonio: { listarPosicoes: () => Promise<PosicaoIpc[]>; listarReceitas: () => Promise<ReceitaIpc[]>; mesesDisponiveis: () => Promise<unknown[]>; resumoCarteiraMensal: () => Promise<unknown>; titularesDisponiveis: () => Promise<unknown[]>; documentosComCompetenciaPendente: () => Promise<unknown[]>; declararCompetencia: () => Promise<unknown>; taxonomiaListar: () => Promise<unknown[]>; classificarComAprendizado: () => Promise<unknown> } } }).aureon.patrimonio =
      {
        listarPosicoes: vi.fn().mockResolvedValue(gerarPosicoes(12)),
        listarReceitas: vi.fn().mockResolvedValue([]),
        mesesDisponiveis: vi.fn().mockResolvedValue([]),
        resumoCarteiraMensal: vi.fn(),
        titularesDisponiveis: vi.fn().mockResolvedValue([]),
        documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]),
        declararCompetencia: vi.fn().mockResolvedValue({ sucesso: true, versao: 1 }),
      taxonomiaListar: vi.fn().mockResolvedValue([]),
      classificarComAprendizado: vi.fn()
      }
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-busca-posicoes')).toBeInTheDocument())

    await user.type(screen.getByTestId('patrimonio-busca-posicoes'), 'Ativo 12')

    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(1)
    expect(screen.getByTestId('posicao-12')).toBeInTheDocument()
    // Busca ativa nunca trunca resultado — não mostra "Ver todas" enquanto filtra.
    expect(screen.queryByTestId('patrimonio-ver-todas-posicoes')).not.toBeInTheDocument()
  })

  it('busca sem nenhum resultado mostra mensagem clara, nunca lista vazia silenciosa', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { aureon: { patrimonio: { listarPosicoes: () => Promise<PosicaoIpc[]>; listarReceitas: () => Promise<ReceitaIpc[]>; mesesDisponiveis: () => Promise<unknown[]>; resumoCarteiraMensal: () => Promise<unknown>; titularesDisponiveis: () => Promise<unknown[]>; documentosComCompetenciaPendente: () => Promise<unknown[]>; declararCompetencia: () => Promise<unknown>; taxonomiaListar: () => Promise<unknown[]>; classificarComAprendizado: () => Promise<unknown> } } }).aureon.patrimonio =
      {
        listarPosicoes: vi.fn().mockResolvedValue(gerarPosicoes(12)),
        listarReceitas: vi.fn().mockResolvedValue([]),
        mesesDisponiveis: vi.fn().mockResolvedValue([]),
        resumoCarteiraMensal: vi.fn(),
        titularesDisponiveis: vi.fn().mockResolvedValue([]),
        documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]),
        declararCompetencia: vi.fn().mockResolvedValue({ sucesso: true, versao: 1 }),
      taxonomiaListar: vi.fn().mockResolvedValue([]),
      classificarComAprendizado: vi.fn()
      }
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-busca-posicoes')).toBeInTheDocument())

    await user.type(screen.getByTestId('patrimonio-busca-posicoes'), 'não existe nenhuma posição assim')

    expect(screen.queryByTestId('posicoes-lista')).not.toBeInTheDocument()
    expect(screen.getByText(/Nenhuma posição encontrada/)).toBeInTheDocument()
  })
})

/**
 * Migração de Proventos para `<MeusProventos />` (Fase 6) — nunca duplicado
 * simultaneamente na estrutura antiga de `Patrimonio.tsx` e na nova
 * subseção. Cobertura de conteúdo (totais, distribuição por tipo, Data de
 * Liquidação) vive em `MeusProventos.test.tsx`; aqui só a garantia de que a
 * apresentação antiga não sobrevive dentro de `Patrimonio.tsx`.
 */
describe('Patrimônio — Proventos não duplica entre a estrutura antiga e a subseção própria', () => {
  it('renderiza a subseção "Meus Proventos" e nunca os antigos cards "Proventos"/"Receitas"', async () => {
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos')).toBeInTheDocument())

    expect(screen.getByRole('heading', { name: 'Meus Proventos' })).toBeInTheDocument()
    expect(screen.queryByTestId('patrimonio-proventos')).not.toBeInTheDocument()
    expect(screen.queryByTestId('receitas-lista')).not.toBeInTheDocument()
    expect(screen.queryByTestId('receitas-vazio')).not.toBeInTheDocument()
    expect(screen.queryByTestId('receita-1')).not.toBeInTheDocument()
  })
})


/**
 * Gate de estado vazio e indicadores (pré-checkpoint Fatias 3/4): Meus Proventos
 * depende SÓ da fonte canônica de rendas recebidas — nunca de posições nem do
 * caminho legado de "receitas" (Valores em Trânsito).
 */
describe('Patrimônio — Meus Proventos independe de posições e do caminho legado', () => {
  type Aureon = { patrimonio: Record<string, unknown>; rendasRecebidas: { periodosDisponiveis: unknown; mensal: unknown } }
  const aureon = () => (window as unknown as { aureon: Aureon }).aureon

  function semPosicoesNemLegado(periodos: unknown, mensal: unknown = { estado: 'ausente', motivo: 'sem-extrato-vigente', periodo: { ano: 2026, mes: 5 }, periodosDisponiveis: [] }) {
    const listarReceitas = vi.fn().mockResolvedValue([])
    aureon().patrimonio.listarPosicoes = vi.fn().mockResolvedValue([])
    aureon().patrimonio.listarReceitas = listarReceitas
    aureon().rendasRecebidas = { periodosDisponiveis: vi.fn().mockResolvedValue(periodos), mensal: vi.fn().mockResolvedValue(mensal) }
    return { listarReceitas }
  }

  it('sem posições + sem receitas legadas + rendas recebidas disponíveis → a seção Meus Proventos continua visível', async () => {
    semPosicoesNemLegado(
      { estado: 'disponivel', periodos: [{ ano: 2026, mes: 5 }], processamentoDesatualizado: false },
      { estado: 'disponivel', periodo: { ano: 2026, mes: 5 }, totalRecebido: '10.00', gruposContemplados: ['Dividendos', 'RendimentosFii'], quantidade: 1, cobertura: { estado: 'completa', contasConhecidas: 1, contasComCoberturaCompleta: 1 }, processamentoDesatualizado: false, porGrupo: [], porAtivo: [], rendas: [], periodosDisponiveis: [{ ano: 2026, mes: 5 }] }
    )
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos')).toBeInTheDocument())
    expect(screen.queryByTestId('patrimonio-vazio')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('meus-proventos-total')).toBeInTheDocument())
  })

  it('identidade de conta bloqueada também mantém a seção acessível (o bloqueio precisa ser visível, nunca sumir)', async () => {
    semPosicoesNemLegado({ estado: 'identidade-bloqueada', motivo: 'sem-referencia' })
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-identidade-bloqueada')).toBeInTheDocument())
    expect(screen.queryByTestId('patrimonio-vazio')).not.toBeInTheDocument()
  })

  it('sem posições, sem resultado realizado e sem rendas recebidas → estado vazio; receitas LEGADAS não mantêm a tela viva', async () => {
    semPosicoesNemLegado({ estado: 'ausente', periodos: [] })
    aureon().patrimonio.listarReceitas = vi.fn().mockResolvedValue([RECEITA_BTG]) // legado com dado (Valores em Trânsito)
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-vazio')).toBeInTheDocument())
    expect(screen.queryByTestId('meus-proventos')).not.toBeInTheDocument()
  })

  it('o hero não apresenta mais o contador legado "receitas identificadas" e Patrimônio nunca consulta patrimonio:listarReceitas', async () => {
    const { listarReceitas } = semPosicoesNemLegado({ estado: 'ausente', periodos: [] })
    aureon().patrimonio.listarPosicoes = vi.fn().mockResolvedValue([POSICAO_XP_TITULAR_A])
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())
    expect(document.body.textContent).not.toMatch(/receitas identificadas/i)
    expect(listarReceitas).not.toHaveBeenCalled()
  })
})

/**
 * Achado de auditoria — topo do Patrimônio (674 posições históricas apresentadas como se fossem
 * "as posições" atuais): `Patrimonio.tsx` chamava `listarPosicoes()` sem nenhum recorte de período,
 * somando TODO snapshot já confirmado em qualquer mês. A correção usa a MESMA base "aprovada" que
 * Home/ResumoCarteira já usam (`mesesDisponiveis()` + período mais recente): só as posições do mês
 * mais recente com competência declarada, mais as sem data de referência por natureza (Ativos/BTG
 * Ações/Renda Fixa — `periodoAno === null`), nunca uma soma cruzando meses.
 */
describe('Patrimônio — topo nunca soma snapshots de meses diferentes (achado de auditoria)', () => {
  type Aureon = { patrimonio: Record<string, unknown>; rendasRecebidas: { periodosDisponiveis: unknown; mensal: unknown } }
  const aureon = () => (window as unknown as { aureon: Aureon }).aureon

  it('Havendo instituição PROVADA em alguma posição e mais de uma opção, o filtro de instituição aparece', async () => {
    montarAmbiente([{ ...POSICAO_XP_TITULAR_A, instituicao: 'Instituicao Ficticia' }, POSICAO_XP_TITULAR_B], [])
    render(<Patrimonio />)
    await screen.findByTestId('patrimonio-resumo')
    const grupo = screen.getByRole('group', { name: 'Filtrar por instituição' })
    expect(within(grupo).getAllByRole('button').map((b) => b.textContent)).toEqual(['Instituicao Ficticia', 'Sem instituição comprovada'])
  })

  it('filtros de classe e instituição substituem as tabelas analíticas: escolhem o recorte da lista; o valor do recorte acompanha', async () => {
    montarAmbiente([POSICAO_XP_TITULAR_A, POSICAO_XP_TITULAR_B, POSICAO_BTG_SEM_TITULAR], [])
    render(<Patrimonio />)
    await screen.findByTestId('patrimonio-resumo')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    const classes = screen.getByRole('group', { name: 'Filtrar por classe' })
    expect(screen.queryByRole('group', { name: 'Filtrar por instituição' })).not.toBeInTheDocument() // Sem instituição provada, sem filtro
    expect(within(classes).getAllByRole('button').map((b) => b.textContent)).toEqual(['Alternativos', 'Sem classe identificada'])
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('R$ 16.000,00')
    await userEvent.setup().click(within(classes).getByRole('button', { name: 'Alternativos' }))
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('R$ 15.000,00')
    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(2)
    expect(within(classes).getByRole('button', { name: /^Alternativos ×$/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('patrimonio-resumo')).toHaveTextContent('não consolidada') // Rótulo
  })
  function montarAmbiente(posicoes: PosicaoIpc[], meses: { ano: number; mes: number }[]) {
    aureon().patrimonio.listarPosicoes = vi.fn().mockResolvedValue(posicoes)
    aureon().patrimonio.listarReceitas = vi.fn().mockResolvedValue([])
    aureon().patrimonio.mesesDisponiveis = vi.fn().mockResolvedValue(meses)
    aureon().patrimonio.resumoCarteiraMensal = vi.fn()
    aureon().patrimonio.titularesDisponiveis = vi.fn().mockResolvedValue([])
    aureon().patrimonio.documentosComCompetenciaPendente = vi.fn().mockResolvedValue([])
    aureon().patrimonio.declararCompetencia = vi.fn().mockResolvedValue({ sucesso: true, versao: 1 })
    aureon().patrimonio.taxonomiaListar = vi.fn().mockResolvedValue([])
    aureon().patrimonio.classificarComAprendizado = vi.fn()
  }

  // Mês antigo (jan/2026): posição XP que NÃO deve mais aparecer no topo depois da correção.
  const POSICAO_XP_MES_ANTIGO: PosicaoIpc = {
    ...POSICAO_XP_TITULAR_A,
    id: 101,
    ativo: 'Fundo Antigo (jan/2026)',
    periodoAno: 2026,
    periodoMes: 1
  }
  // Mês mais recente (mar/2026): posição XP que DEVE aparecer.
  const POSICAO_XP_MES_RECENTE: PosicaoIpc = {
    ...POSICAO_XP_TITULAR_A,
    id: 102,
    ativo: 'Fundo Recente (mar/2026)',
    periodoAno: 2026,
    periodoMes: 3
  }
  // Fonte sobreposta sem data de referência (BTG Ações/Ativos) — sempre aparece, independente do mês.
  const POSICAO_SEM_DATA_DE_REFERENCIA: PosicaoIpc = {
    ...POSICAO_BTG_SEM_TITULAR,
    id: 103,
    ativo: 'AAAA3 (sem data de referência)',
    periodoAno: null,
    periodoMes: null
  }

  it('meses diferentes: só o mês mais recente entra no topo — o snapshot antigo nunca aparece junto', async () => {
    montarAmbiente(
      [POSICAO_XP_MES_ANTIGO, POSICAO_XP_MES_RECENTE],
      [
        { ano: 2026, mes: 1 },
        { ano: 2026, mes: 3 }
      ]
    )
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(1)
    expect(screen.getByTestId('posicao-102')).toBeInTheDocument()
    expect(screen.queryByTestId('posicao-101')).not.toBeInTheDocument()
    expect(screen.getByTestId('patrimonio-posicoes-periodo')).toHaveTextContent('Março de 2026')
  })

  it('fontes sobrepostas: posição sem data de referência (Ativos/BTG) sempre aparece, mesmo com um mês declarado', async () => {
    montarAmbiente([POSICAO_XP_MES_ANTIGO, POSICAO_XP_MES_RECENTE, POSICAO_SEM_DATA_DE_REFERENCIA], [
      { ano: 2026, mes: 1 },
      { ano: 2026, mes: 3 }
    ])
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(2)
    expect(screen.getByTestId('posicao-102')).toBeInTheDocument()
    expect(screen.getByTestId('posicao-103')).toBeInTheDocument()
    expect(screen.queryByTestId('posicao-101')).not.toBeInTheDocument()
  })

  it('nenhuma competência declarada ainda ([]): mantém o conjunto completo, sem recorte — não regride o que já existia', async () => {
    montarAmbiente([POSICAO_XP_MES_ANTIGO, POSICAO_XP_MES_RECENTE], [])
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(2)
    expect(screen.getByTestId('patrimonio-posicoes-sem-competencia')).toBeInTheDocument()
  })

  // Achado de auditoria (elegibilidade pelo contrato aprovado, nunca por `periodoAno === null` sozinho):
  // uma posição de formato COM data de referência (XP/BTG Fundos) pode ter `periodoAno: null` por uma
  // falha real ao resolver o período (ex.: data malformada no documento) — isso NUNCA a torna elegível
  // para aparecer fora do mês mais recente. Só `aindaSemPeriodoResolvido` (o mesmo predicado aprovado que
  // `obterResumoCarteiraMensal`/Home usam) decide isso — nunca `periodoAno === null` isoladamente, que
  // divergiria da base da Home ao incluir esse órfão indevidamente.
  const POSICAO_XP_ORFA_SEM_PERIODO_RESOLVIDO: PosicaoIpc = {
    ...POSICAO_XP_TITULAR_A,
    id: 104,
    ativo: 'Fundo Órfão (falha ao resolver período)',
    periodoAno: null,
    periodoMes: null,
    aindaSemPeriodoResolvido: false
  }

  it('posição de formato datado com periodoAno null por falha de resolução NUNCA aparece fora do mês mais recente (nunca diverge da base da Home)', async () => {
    montarAmbiente([POSICAO_XP_MES_RECENTE, POSICAO_XP_ORFA_SEM_PERIODO_RESOLVIDO], [{ ano: 2026, mes: 3 }])
    render(<Patrimonio />)
    await waitFor(() => expect(screen.getByTestId('patrimonio-resumo')).toBeInTheDocument())

    expect(screen.getByTestId('posicoes-lista').querySelectorAll('li')).toHaveLength(1)
    expect(screen.getByTestId('posicao-102')).toBeInTheDocument()
    expect(screen.queryByTestId('posicao-104')).not.toBeInTheDocument()
  })
})

async function renderizarAppComCompetenciaPendente() {
  Object.assign(window.aureon, {
    pendencias: { resumo: vi.fn().mockResolvedValue({ necessitaDecisao: 0, grupos: [] }) },
    vigenciaSantander: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', grupos: [] }) },
    faturasItau: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [] }) },
    faturaC6: { pendencias: vi.fn().mockResolvedValue({ estado: 'ok', pendentes: [], decisoesAtivas: [] }) }
  })
  render(<App />)
  await userEvent.click(screen.getByTestId('nav-patrimonio'))
  await waitFor(() => expect(screen.getByTestId('nav-selo-pendencias')).toHaveTextContent('1'))
  // O mês não informado vive na faixa de pendências; o formulário abre na gaveta lateral.
  await userEvent.click(await screen.findByTestId('faixa-precisa'))
  await screen.findByTestId('resumo-carteira-competencia-pendente')
}

describe('Patrimônio — carteiras do usuário e participação declarada', () => {
  const aureon = () => (window as unknown as { aureon: Record<string, unknown> }).aureon

  it('mostra Minhas carteiras e a declaração por ativo, usando o código de negociação como chave; a carteira não vira titular', async () => {
    const declararAtivo = vi.fn().mockResolvedValue({ ok: true })
    const listar = vi
      .fn()
      .mockResolvedValueOnce({ carteiras: [{ chave: 'c1', nome: 'Dividendos', quantidadeAtivos: 0 }], declaracoes: [] })
      .mockResolvedValue({
        carteiras: [{ chave: 'c1', nome: 'Dividendos', quantidadeAtivos: 1 }],
        declaracoes: [{ chaveAtivo: 'sem-fonte|sem-titular|AAAA3', carteiraChave: 'c1', participacaoPercentual: 7.5 }]
      })
    aureon()['carteiras'] = { listar, criar: vi.fn(), renomear: vi.fn(), excluir: vi.fn(), declararAtivo }
    render(<Patrimonio />)
    await screen.findByTestId('carteiras')
    expect(await screen.findByTestId('carteira-c1-nome')).toHaveTextContent('Dividendos')
    await userEvent.click(screen.getByTestId('declaracao-sem_fonte_sem_titular_AAAA3-editar'))
    await userEvent.selectOptions(screen.getByTestId('declaracao-sem_fonte_sem_titular_AAAA3-carteira'), 'c1')
    await userEvent.type(screen.getByTestId('declaracao-sem_fonte_sem_titular_AAAA3-participacao'), '7,5')
    await userEvent.click(screen.getByTestId('declaracao-sem_fonte_sem_titular_AAAA3-salvar'))
    await waitFor(() => expect(declararAtivo).toHaveBeenCalledWith({ chaveAtivo: 'sem-fonte|sem-titular|AAAA3', carteiraChave: 'c1', participacao: '7,5' }))
    await waitFor(() => expect(screen.getByTestId('declaracao-sem_fonte_sem_titular_AAAA3-resumo')).toHaveTextContent('Carteira: Dividendos · Participação declarada: 7,50%'))
    // a carteira não é titular nem altera valores: a posição segue "sem titular comprovado" e o total do recorte não muda
    expect(screen.getByTestId('posicao-3-titular-ausente')).toBeInTheDocument()
    expect(screen.getByTestId('patrimonio-valor-recorte')).toHaveTextContent('R$ 16.000,00')
  })

  it('falha ao ler carteiras não derruba a tela de Patrimônio e não finge "nenhuma carteira"', async () => {
    aureon()['carteiras'] = { listar: vi.fn().mockRejectedValue(new Error('x')) }
    render(<Patrimonio />)
    expect(await screen.findByTestId('carteiras-erro')).toBeInTheDocument()
    expect(screen.queryByTestId('carteiras-vazio')).toBeNull()
    expect(screen.getByTestId('posicoes-lista')).toBeInTheDocument()
  })
})

describe('Patrimônio — declaração por ativo não mistura o mesmo código de fontes/titulares distintos', () => {
  const aureon = () => (window as unknown as { aureon: Record<string, unknown> }).aureon

  it('declaração da PETR4 do BTG não aparece na PETR4 da XP (nem na de outro titular)', async () => {
    const base = { ...POSICAO_BTG_SEM_TITULAR, ativo: 'PETROBRAS PN', codigoAtivo: 'PETR4' }
    const btg: PosicaoIpc = { ...base, id: 101, fonte: 'BTG' }
    const xpAna: PosicaoIpc = { ...base, id: 102, fonte: 'XP', titular: 'Ana' }
    const xpBeto: PosicaoIpc = { ...base, id: 103, fonte: 'XP', titular: 'Beto' }
    ;(aureon()['patrimonio'] as Record<string, unknown>)['listarPosicoes'] = vi.fn().mockResolvedValue([btg, xpAna, xpBeto])
    aureon()['carteiras'] = {
      listar: vi.fn().mockResolvedValue({
        carteiras: [{ chave: 'c1', nome: 'Dividendos', quantidadeAtivos: 1 }],
        declaracoes: [{ chaveAtivo: 'BTG|sem-titular|PETR4', carteiraChave: 'c1', participacaoPercentual: 10 }]
      })
    }
    render(<Patrimonio />)
    await screen.findByTestId('carteiras')
    await waitFor(() => expect(screen.getByTestId('declaracao-BTG_sem_titular_PETR4-resumo')).toHaveTextContent('Carteira: Dividendos · Participação declarada: 10,00%'))
    expect(screen.getByTestId('declaracao-XP_Ana_PETR4-resumo')).toHaveTextContent('Sem carteira')
    expect(screen.getByTestId('declaracao-XP_Ana_PETR4-resumo')).not.toHaveTextContent('Participação')
    expect(screen.getByTestId('declaracao-XP_Beto_PETR4-resumo')).toHaveTextContent('Sem carteira')
    // o escopo é dito ao usuário no formulário
    await userEvent.click(screen.getByTestId('declaracao-XP_Ana_PETR4-editar'))
    expect(screen.getByTestId('declaracao-XP_Ana_PETR4-escopo')).toHaveTextContent('Vale só para PETR4 em XP · Ana')
  })
})

describe('Patrimônio — nome do ativo com espaços repetidos mantém a declaração (P1 da auditoria)', () => {
  it('a declaração gravada com a chave normalizada pelo backend é encontrada pela posição cujo nome vem com espaços repetidos', async () => {
    const posicao: PosicaoIpc = { ...POSICAO_BTG_SEM_TITULAR, id: 201, ativo: '  FUNDO   ALFA    CLASSE ', codigoAtivo: null, fonte: 'BTG' }
    ;((window as unknown as { aureon: Record<string, Record<string, unknown>> }).aureon['patrimonio'] as Record<string, unknown>)['listarPosicoes'] = vi.fn().mockResolvedValue([posicao])
    ;(window as unknown as { aureon: Record<string, unknown> }).aureon['carteiras'] = {
      listar: vi.fn().mockResolvedValue({
        carteiras: [{ chave: 'c1', nome: 'Dividendos', quantidadeAtivos: 1 }],
        declaracoes: [{ chaveAtivo: 'BTG|sem-titular|FUNDO ALFA CLASSE', carteiraChave: 'c1', participacaoPercentual: 12.5 }]
      })
    }
    render(<Patrimonio />)
    await screen.findByTestId('carteiras')
    await waitFor(() => expect(screen.getByTestId('declaracao-BTG_sem_titular_FUNDO_ALFA_CLASSE-resumo')).toHaveTextContent('Carteira: Dividendos · Participação declarada: 12,50%'))
  })
})

describe('Patrimônio: falha de leitura nunca vira "sem posições" nem "nenhum mês declarado"', () => {
  const patr = () => (window as unknown as { aureon: { patrimonio: Record<string, unknown> } }).aureon.patrimonio

  it('falha ao listar posições: erro explícito com nova tentativa, sem estado vazio nem valores', async () => {
    patr().listarPosicoes = vi.fn().mockRejectedValue(new Error('AUREON_LEITURA_INDISPONIVEL'))
    render(<Patrimonio />)
    const erro = await screen.findByTestId('patrimonio-erro')
    expect(erro).toHaveAttribute('role', 'alert')
    expect(screen.queryByTestId('patrimonio-vazio')).not.toBeInTheDocument()
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument()
  })

  it('falha ao ler os meses: nunca "Nenhum mês declarado ainda" somando posições de todos os meses', async () => {
    patr().mesesDisponiveis = vi.fn().mockRejectedValue(new Error('AUREON_LEITURA_INDISPONIVEL'))
    render(<Patrimonio />)
    await screen.findByTestId('patrimonio-erro')
    expect(screen.queryByTestId('patrimonio-posicoes-sem-competencia')).not.toBeInTheDocument()
    expect(screen.queryByTestId('patrimonio-valor-recorte')).not.toBeInTheDocument()
  })

  it('Tentar novamente recupera as posições quando a leitura volta a funcionar', async () => {
    patr().listarPosicoes = vi.fn().mockRejectedValueOnce(new Error('AUREON_LEITURA_INDISPONIVEL')).mockResolvedValue([POSICAO_XP_TITULAR_A])
    render(<Patrimonio />)
    const erro = await screen.findByTestId('patrimonio-erro')
    fireEvent.click(within(erro).getByRole('button', { name: 'Tentar novamente' }))
    await screen.findByTestId('patrimonio-posicoes')
    expect(screen.queryByTestId('patrimonio-erro')).not.toBeInTheDocument()
  })

  it('consulta legitimamente vazia continua "Nenhuma posição ou provento confirmado ainda", sem aviso de erro', async () => {
    patr().listarPosicoes = vi.fn().mockResolvedValue([])
    render(<Patrimonio />)
    await screen.findByTestId('patrimonio-vazio')
    expect(screen.queryByTestId('patrimonio-erro')).not.toBeInTheDocument()
  })
})
