// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { CoberturaBtgDocumentoIpc } from '../../../application/ipc-contract'
import { CoberturaBtg } from './CoberturaBtg'

const DOC: CoberturaBtgDocumentoIpc = {
  documentoFisicoId: 'd1',
  dataFim: '2026-03-31',
  itens: [
    { mercado: 'Renda Variável', declarado: '1000.00', lido: '990.00', diferenca: '10.00', situacao: 'lido-parcial' },
    { mercado: 'Previdência', declarado: '500.00', lido: null, diferenca: null, situacao: 'nao-lido' },
    { mercado: 'Derivativos', declarado: '-200.00', lido: null, diferenca: null, situacao: 'nao-lido' }
  ],
  totalDeclarado: '1300.00',
  totalLido: '990.00',
  percentualLido: 76.15,
  consolidavel: false
}

describe('CoberturaBtg', () => {
  it('declara mercado não lido como "—"/"não lido" (nunca zero), mostra o que falta e diz que o total está indisponível', () => {
    render(<CoberturaBtg cobertura={[DOC]} mascarar={(t) => t} />)
    expect(screen.getByTestId('cobertura-btg-doc-0-percentual')).toHaveTextContent('76,2% do declarado lido')
    const prev = screen.getByTestId('cobertura-btg-doc-0-Previdência')
    expect(prev).toHaveTextContent('—')
    expect(prev).toHaveTextContent('não lido')
    expect(prev).not.toHaveTextContent('R$ 0,00')
    expect(screen.getByTestId('cobertura-btg-doc-0-Renda Variável')).toHaveTextContent('lido em parte')
    expect(screen.getByTestId('cobertura-btg-doc-0-total')).toHaveTextContent('total indisponível')
  })

  it('A diferença de alguns reais entre posições e Sumário vem explicada na tela (resultado acumulado do aluguel, não é posição; Ativos não é afetado)', () => {
    render(<CoberturaBtg cobertura={[DOC]} mascarar={(t) => t} />)
    const nota = screen.getByTestId('cobertura-btg-doc-0-nota-aluguel')
    expect(nota).toHaveTextContent('resultado acumulado do aluguel de ações, que não é posição')
    expect(nota).toHaveTextContent('fonte Ativos e não é afetado')
  })

  it('Com Previdência no Sumário, explica que ela é só conferência e que o patrimônio vem da fonte Ativos', () => {
    render(<CoberturaBtg cobertura={[DOC]} mascarar={(t) => t} />)
    expect(screen.getByTestId('cobertura-btg-doc-0-nota-previdencia')).toHaveTextContent('lida para conferência')
    expect(screen.getByTestId('cobertura-btg-doc-0-nota-previdencia')).toHaveTextContent('fonte Ativos')
  })

  it('sem cobertura não renderiza nada', () => {
    const { container } = render(<CoberturaBtg cobertura={undefined} mascarar={(t) => t} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('Diz o que cada linha É (posição, fluxo a liquidar, saldo), separa o resultado acumulado do aluguel e explica a coluna do mês anterior', () => {
    const doc: CoberturaBtgDocumentoIpc = {
      documentoFisicoId: 'd2',
      dataFim: '2026-03-31',
      itens: [
        {
          mercado: 'Renda Variável',
          declarado: '1000.00',
          lido: '1000.00',
          diferenca: '0.00',
          situacao: 'lido-completo',
          natureza: 'posicao',
          componentes: [
            { rotulo: 'Posições (ações, BDR, ETF e fundos listados)', natureza: 'posicao', valor: '998.87' },
            { rotulo: 'Aluguel de ações: resultado acumulado líquido', natureza: 'resultado-acumulado', valor: '1.13' }
          ]
        },
        { mercado: 'Valores em Trânsito', declarado: '15.00', lido: '15.00', diferenca: '0.00', situacao: 'lido-completo', natureza: 'fluxo-a-liquidar' },
        { mercado: 'Conta Corrente', declarado: '0.65', lido: '0.65', diferenca: '0.00', situacao: 'lido-completo', natureza: 'saldo' }
      ],
      totalDeclarado: '1015.65',
      totalLido: '1015.65',
      percentualLido: 100,
      consolidavel: true,
      colunaAnterior: { data: '2026-02-28', totalBruto: '900.00', itens: [], situacao: 'sem-documento-anterior' }
    }
    render(<CoberturaBtg cobertura={[doc]} mascarar={(t) => t} />)
    expect(screen.getByTestId('cobertura-btg-doc-0-Valores em Trânsito-natureza')).toHaveTextContent('fluxo a liquidar')
    expect(screen.getByTestId('cobertura-btg-doc-0-Conta Corrente-natureza')).toHaveTextContent('saldo da conta')
    const comp = screen.getByTestId('cobertura-btg-doc-0-Renda Variável-componentes')
    expect(comp).toHaveTextContent('Posições (ações, BDR, ETF e fundos listados) (posição)')
    expect(comp).toHaveTextContent('resultado acumulado líquido (resultado acumulado)')
    expect(screen.getByTestId('cobertura-btg-doc-0-coluna-anterior')).toHaveTextContent('mês só pelo Sumário')
    expect(screen.getByTestId('cobertura-btg-nota')).toHaveTextContent('nada entra no patrimônio')
  })
})

describe('CoberturaBtg — barra de leitura', () => {
  it('a barra usa o percentual lido do contrato; sem percentual calculável não há barra', () => {
    const { container, unmount } = render(<CoberturaBtg cobertura={[DOC]} mascarar={(t) => t} />)
    expect((container.querySelector('.pat-cobertura-btg__barra > span') as HTMLElement).style.width).toBe('76.15%')
    unmount()
    const { container: c2 } = render(<CoberturaBtg cobertura={[{ ...DOC, percentualLido: null }]} mascarar={(t) => t} />)
    expect(c2.querySelector('.pat-cobertura-btg__barra')).toBeNull()
    expect(screen.getByTestId('cobertura-btg-doc-0-percentual')).toHaveTextContent('cobertura não calculável')
  })
})
