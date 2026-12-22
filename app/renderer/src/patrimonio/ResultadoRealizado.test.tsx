// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ResultadoRealizado } from './ResultadoRealizado'
import type { OperacaoResultadoRealizadoIpc, PeriodoIpc, ResultadoRealizadoMensalIpc } from '../../../application/ipc-contract'

/**
 * UI de Resultado Realizado. Nunca "Minha Rentabilidade"
 * (nome reservado); nunca recalcula nada
 * só reapresenta os DTOs já prontos da aplicação.
 */

function operacao(overrides: Partial<OperacaoResultadoRealizadoIpc>): OperacaoResultadoRealizadoIpc {
  return {
    id: 1,
    ativo: 'TESTE3',
    operacao: 'Comprado',
    data: '2026-03-05',
    tipo: 'Ações',
    corretora: 'XP',
    resultado: '100.00',
    percentualResultado: 10,
    ...overrides
  }
}

const MENSAL_MARCO: ResultadoRealizadoMensalIpc = {
  vigente: true,
  periodo: { ano: 2026, mes: 3 },
  resultadoLiquido: '65.00',
  ganhosRealizados: '100.00',
  perdasRealizadas: '35.00',
  quantidadeOperacoesGanho: 1,
  quantidadeOperacoesPerda: 1,
  quantidadeOperacoesZero: 0,
  quantidadeTotalOperacoes: 2,
  distribuicaoPorTipo: [
    { tipo: 'Ações', quantidadeOperacoes: 1, resultadoLiquido: '100.00' },
    { tipo: 'Opções', quantidadeOperacoes: 1, resultadoLiquido: '-35.00' }
  ],
  operacoes: [
    operacao({ id: 1, ativo: 'GANHO3', resultado: '100.00', percentualResultado: 25.5 }),
    operacao({ id: 2, ativo: 'PERDA4', tipo: 'Opções', resultado: '-35.00', percentualResultado: -12.3 })
  ]
}

function mockarAureon(periodos: PeriodoIpc[], mensalPorPeriodo: (periodo: PeriodoIpc) => Promise<ResultadoRealizadoMensalIpc>) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    resultadoRealizado: {
      periodosDisponiveis: vi.fn().mockResolvedValue(periodos.length === 0 ? { vigente: false, periodos: [] } : { vigente: true, periodos }),
      mensal: vi.fn().mockImplementation(mensalPorPeriodo)
    }
  }
}

describe('ResultadoRealizado — nomenclatura nunca sugere rentabilidade percentual', () => {
  it('título é "Resultado Realizado", nunca "Minha Rentabilidade"', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado')).toBeInTheDocument())
    expect(screen.getByRole('heading', { name: 'Resultado Realizado' })).toBeInTheDocument()
    expect(screen.queryByText(/minha rentabilidade/i)).not.toBeInTheDocument()
  })

  it('nota explícita diz que não é rentabilidade percentual, sempre em contexto de negação — nunca como rótulo positivo de um número', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-nota-conceito')).toBeInTheDocument())
    const nota = screen.getByTestId('resultado-realizado-nota-conceito').textContent ?? ''
    expect(nota).toMatch(/não é rentabilidade nem proventos/i)
  })

  it('nenhum RÓTULO de número (resumo, cabeçalhos) usa vocabulário de rentabilidade/evolução/proventos — só a nota de negação explícita pode mencionar esses termos', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-resumo')).toBeInTheDocument())
    for (const testId of [
      'resultado-realizado-liquido',
      'resultado-realizado-ganhos',
      'resultado-realizado-perdas',
      'resultado-realizado-total-operacoes'
    ]) {
      const elemento = screen.getByTestId(testId)
      const rotulo = elemento.parentElement?.querySelector('.resultado-realizado__resumo-rotulo')?.textContent ?? ''
      expect(rotulo).not.toMatch(/rentabilidade|rendimento total|evolução patrimonial|proventos/i)
    }
    expect(screen.getByRole('heading', { name: 'Resultado Realizado' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Operações do mês' })).toBeInTheDocument()
  })
})

describe('ResultadoRealizado — estados obrigatórios', () => {
  it('sem snapshot vigente: estado explícito "Resultado Realizado indisponível", nunca zeros', async () => {
    mockarAureon([], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-sem-vigente')).toBeInTheDocument())
    expect(screen.getByTestId('resultado-realizado-sem-vigente')).toHaveTextContent('Resultado Realizado indisponível')
    expect(screen.queryByTestId('resultado-realizado-resumo')).not.toBeInTheDocument()
  })

  it('vigente mas mês sem operações: estado próprio de zero operações, nunca confundido com ausência de vigente', async () => {
    const mensalVazio: ResultadoRealizadoMensalIpc = {
      ...MENSAL_MARCO,
      resultadoLiquido: '0.00',
      ganhosRealizados: '0.00',
      perdasRealizadas: '0.00',
      quantidadeOperacoesGanho: 0,
      quantidadeOperacoesPerda: 0,
      quantidadeOperacoesZero: 0,
      quantidadeTotalOperacoes: 0,
      distribuicaoPorTipo: [],
      operacoes: []
    }
    mockarAureon([{ ano: 2026, mes: 6 }], async () => mensalVazio)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-mes-sem-operacoes')).toBeInTheDocument())
    expect(screen.queryByTestId('resultado-realizado-sem-vigente')).not.toBeInTheDocument()
    expect(screen.queryByTestId('resultado-realizado-resumo')).not.toBeInTheDocument()
  })

  it('erro técnico: estado próprio, nunca aparece como R$ 0,00', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {
      resultadoRealizado: {
        periodosDisponiveis: vi.fn().mockRejectedValue(new Error('falha técnica simulada')),
        mensal: vi.fn()
      }
    }
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-erro')).toBeInTheDocument())
    expect(screen.queryByText('0,00')).not.toBeInTheDocument()
    expect(screen.queryByTestId('resultado-realizado-sem-vigente')).not.toBeInTheDocument()
  })

  it('mês com operações: resumo + drill-down aparecem, valores correspondem exatamente ao DTO', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-resumo')).toBeInTheDocument())
    expect(screen.getByTestId('resultado-realizado-liquido')).toHaveTextContent('65,00')
    expect(screen.getByTestId('resultado-realizado-ganhos')).toHaveTextContent('100,00')
    expect(screen.getByTestId('resultado-realizado-perdas')).toHaveTextContent('35,00')
    expect(screen.getByTestId('resultado-realizado-total-operacoes')).toHaveTextContent('2')
  })
})

describe('ResultadoRealizado — contrato de sinal nunca reinterpretado', () => {
  it('perdasRealizadas (magnitude positiva) NUNCA aparece com sinal negativo na tela', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-perdas')).toBeInTheDocument())
    const texto = screen.getByTestId('resultado-realizado-perdas').textContent ?? ''
    expect(texto).not.toContain('-')
    expect(texto).toContain('35,00')
  })

  it('operação com resultado negativo aparece como prejuízo (classe/valor negativo), permanece negativa', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-operacao-2-resultado')).toBeInTheDocument())
    const el = screen.getByTestId('resultado-realizado-operacao-2-resultado')
    expect(el.textContent).toContain('- R$ 35,00')
    expect(el.className).toContain('resultado-realizado__valor--prejuizo')
  })

  it('resultado líquido positivo usa classe de ganho; se fosse negativo usaria classe de prejuízo (nunca ambas)', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-liquido')).toBeInTheDocument())
    const el = screen.getByTestId('resultado-realizado-liquido')
    expect(el.className).toContain('resultado-realizado__valor--ganho')
    expect(el.className).not.toContain('prejuizo')
  })
})

describe('ResultadoRealizado — seletor de período', () => {
  it('mostra só os períodos retornados por periodosDisponiveis, nunca fabrica mês intermediário', async () => {
    mockarAureon(
      [
        { ano: 2026, mes: 1 },
        { ano: 2026, mes: 3 }
      ],
      async (periodo) => ({ ...MENSAL_MARCO, periodo })
    )
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-mes-atual')).toBeInTheDocument())
    // Começa no último disponível (Março) — Fevereiro nunca é alcançável mesmo clicando "anterior" uma vez.
    expect(screen.getByTestId('resultado-realizado-mes-atual')).toHaveTextContent('Março de 2026')
    await userEvent.click(screen.getByTestId('resultado-realizado-mes-anterior'))
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-mes-atual')).toHaveTextContent('Janeiro de 2026'))
    expect(screen.getByTestId('resultado-realizado-mes-anterior')).toBeDisabled()
  })

  it('trocar o mês recarrega toda a tela exclusivamente para aquele período', async () => {
    const chamadas: PeriodoIpc[] = []
    mockarAureon(
      [
        { ano: 2026, mes: 1 },
        { ano: 2026, mes: 3 }
      ],
      async (periodo) => {
        chamadas.push(periodo)
        return periodo.mes === 1 ? { ...MENSAL_MARCO, periodo, resultadoLiquido: '999.00' } : { ...MENSAL_MARCO, periodo }
      }
    )
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-liquido')).toHaveTextContent('65,00'))
    await userEvent.click(screen.getByTestId('resultado-realizado-mes-anterior'))
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-liquido')).toHaveTextContent('999,00'))
    expect(chamadas).toEqual([
      { ano: 2026, mes: 3 },
      { ano: 2026, mes: 1 }
    ])
  })
})

describe('ResultadoRealizado — drill-down e distribuição por Tipo', () => {
  it('mostra Data, Ativo, Operação, Tipo, Corretora, Resultado e % Resultado de cada operação', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-operacao-1')).toBeInTheDocument())
    const linha = screen.getByTestId('resultado-realizado-operacao-1')
    expect(linha).toHaveTextContent('05/03/2026')
    expect(linha).toHaveTextContent('GANHO3')
    expect(linha).toHaveTextContent('Comprado')
    expect(linha).toHaveTextContent('Ações')
    expect(linha).toHaveTextContent('XP')
    expect(linha).toHaveTextContent('25,50%')
  })

  it('distribuição por Tipo nunca rotula os grupos como Categoria/Subcategoria — só menciona "categoria" na nota de negação explícita', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-distribuicao-tipo')).toBeInTheDocument())
    const bloco = screen.getByTestId('resultado-realizado-distribuicao-tipo')
    expect(bloco.textContent).toMatch(/nunca a categoria patrimonial/i) // nota de negação explícita, esperada
    expect(bloco.textContent).not.toMatch(/subcategoria/i)
    // Os próprios itens da lista (grupos por Tipo) nunca usam "Categoria" como rótulo do grupo.
    const itens = bloco.querySelectorAll('.distribuicao-categorias__cabecalho')
    for (const item of itens) {
      expect(item.textContent).not.toMatch(/categoria/i)
    }
    expect(bloco.textContent).toContain('Ações')
    expect(bloco.textContent).toContain('Opções')
  })
})

describe('ResultadoRealizado — nenhuma inferência de titularidade', () => {
  it('nunca renderiza seletor ou menção a titulares A e B/titular', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    const { container } = render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-resumo')).toBeInTheDocument())
    expect(container.textContent).not.toMatch(/eduardo|ines/i)
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(container.textContent).toMatch(/consolidado: a fonte não identifica o titular/i)
  })

  it('Com titular DECLARADO pela pessoa para o documento, mostra esse titular marcado como informado por você (nunca inferido)', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => ({ ...MENSAL_MARCO, titularDeclarado: 'Titular Ficticio' }))
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-titular')).toHaveTextContent('Titular: Titular Ficticio (informado por você).'))
  })
})

describe('ResultadoRealizado — privacidade global', () => {
  it('com valores ocultos, nenhum valor monetário aparece nas operações (resultado por linha)', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    try {
      mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
      render(<ResultadoRealizado />)
      await waitFor(() => expect(screen.getByTestId('resultado-realizado-operacao-1-resultado')).toBeInTheDocument())
      expect(screen.getByTestId('resultado-realizado-operacao-1-resultado').textContent).not.toMatch(/R\$/)
      expect(screen.getByTestId('resultado-realizado-operacao-2-resultado').textContent).not.toMatch(/R\$/)
    } finally {
      localStorage.removeItem('aureon:ocultarValores')
    }
  })
})

describe('ResultadoRealizado — Ver detalhes', () => {
  it('abre a tabela por tipo declarado na fonte com os números exatos do DTO (nunca categoria patrimonial)', async () => {
    mockarAureon([{ ano: 2026, mes: 3 }], async () => MENSAL_MARCO)
    render(<ResultadoRealizado />)
    await waitFor(() => expect(screen.getByTestId('resultado-realizado-resumo')).toBeInTheDocument())
    expect(screen.queryByTestId('resultado-realizado-detalhes-tabela')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    const tabela = screen.getByTestId('resultado-realizado-detalhes-tabela')
    expect(tabela).toHaveTextContent('Ações')
    expect(tabela).toHaveTextContent('100,00')
    expect(tabela).toHaveTextContent('Opções')
    expect(tabela).toHaveTextContent('35,00')
    expect(tabela.textContent).not.toMatch(/Subcategoria|Rentabilidade/i)
  })
})
