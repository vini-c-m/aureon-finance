// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { DocumentoEmFila } from './adicionar-documentos/importacao-store'
import { ProgressoLote } from './adicionar-documentos/ProgressoImportacao'
import { CartaoSemDetalhe } from './financeiro/OndeGastei'
import { CartaoRetrospectiva } from './retrospectiva/Retrospectiva'
import { resumoFinanceiro } from './insights/insights-fixture'

/**
 *  (linha residual de "não importados"), (motivo do "Cartão sem detalhe") e (texto da Retrospectiva com documento recusado).
 *  (Categorias do recorte × filtro de cartão) é testado junto da tela em Movimentacoes.test.tsx. Valores sintéticos.
 */
afterEach(() => cleanup())

vi.mock('./home/useDecisoesPendentes', () => ({
  useDecisoesPendentes: () => ({ estado: 'pronto', total: 0, paraConferir: 0, incompleto: false, decisoes: [] })
}))

const recusado = (chave: string, extra: Partial<DocumentoEmFila> = {}): DocumentoEmFila => ({ chave, nomeArquivo: `${chave}.xlsx`, estado: 'nao_processado', resultado: { reconhecido: false, mensagem: 'x' }, ...extra })
const concluido = (chave: string): DocumentoEmFila => ({ chave, nomeArquivo: `${chave}.xlsx`, estado: 'concluido', resultado: { reconhecido: false, mensagem: '' } as never })

describe('Resumo do lote', () => {
  it('recusa já resolvida (mesmo conteúdo importado depois) não conta como "não importado"', () => {
    render(<ProgressoLote documentos={[concluido('a'), recusado('b', { resolvidoDepois: true }), recusado('c', { resolvidoDepois: true })]} />)
    expect(screen.queryByTestId('lote-ressalvas')).toBeNull()
  })
  it('recusa ainda aberta continua contando', () => {
    render(<ProgressoLote documentos={[concluido('a'), recusado('b', { resolvidoDepois: true }), recusado('c')]} />)
    expect(screen.getByTestId('lote-ressalvas')).toHaveTextContent('1 arquivo não foi importado')
  })
})

describe('Cartão sem detalhe', () => {
  const dados = (motivo: 'declarada' | 'sem-fatura-correspondente' | undefined) => ({ quantidade: 1, valor: '750.00', itens: [{ data: '2026-04-01', instituicao: 'C6', valor: '750.00', ...(motivo ? { motivo } : {}) }] })
  const nota = () => screen.getByTestId('financeiro-cartao-sem-detalhe').querySelector('.modulo__nota')!.textContent!

  it('sem fatura correspondente: NÃO afirma que a fatura não foi importada; diz o que o Aureon sabe', () => {
    render(<CartaoSemDetalhe dados={dados('sem-fatura-correspondente')} mascarar={(t) => t} />)
    expect(nota()).toContain('não encontrou fatura importada que cubra este pagamento')
    expect(nota()).toContain('outro ciclo ou cartão')
    expect(nota()).not.toContain('a fatura não foi importada, então')
  })
  it('a pessoa declarou que a fatura não foi importada: a frase direta é verdadeira e continua', () => {
    render(<CartaoSemDetalhe dados={dados('declarada')} mascarar={(t) => t} />)
    expect(nota()).toContain('a fatura não foi importada, então o Aureon não sabe em que foi gasto')
  })
  it('leitor antigo (sem motivo): usa a frase neutra', () => {
    render(<CartaoSemDetalhe dados={dados(undefined)} mascarar={(t) => t} />)
    expect(nota()).toContain('não encontrou fatura importada')
  })
})

describe('Retrospectiva com documento aguardando atenção', () => {
  const FONTES = { noMes: ['Banco do Brasil (conta)'], naBase: ['Banco do Brasil (conta)'], ausentesNoMes: [] as string[] }
  const PASSADO = { ano: 2020, mes: 3 }
  beforeEach(() => {
    localStorage.clear()
  })

  it('sem alerta geral: mantém a frase "Todas as fontes esperadas cobrem o mês"', () => {
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={resumoFinanceiro({ periodo: PASSADO, fontesDoMes: FONTES })} navegar={() => undefined} />)
    expect(screen.getByTestId('retrospectiva-estado').textContent).toBe('Mês completo')
    expect(document.body.textContent).toContain('Todas as fontes esperadas cobrem o mês')
  })

  it('com documento recusado em aberto (alerta geral): continua "Mês completo" pela decisão D3, mas a frase não promete TODAS as fontes', () => {
    const resumo = resumoFinanceiro({ periodo: PASSADO, fontesDoMes: FONTES, documentosRecusados: 5 })
    render(<CartaoRetrospectiva periodo={PASSADO} resumo={resumo} navegar={() => undefined} />)
    expect(screen.getByTestId('retrospectiva-estado').textContent).toBe('Mês completo')
    expect(document.body.textContent).not.toContain('Todas as fontes esperadas cobrem o mês')
    expect(document.body.textContent).toContain('As fontes já importadas cobrem o mês, mas há documentos aguardando atenção')
    expect(screen.getByTestId('retrospectiva-alerta-geral')).toHaveTextContent('5 documentos recusados aguardam atenção')
    fireEvent.click(screen.getByTestId('retrospectiva-mes-acao'))
  })
})
