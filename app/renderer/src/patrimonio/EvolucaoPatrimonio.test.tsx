// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EvolucaoPatrimonio } from './EvolucaoPatrimonio'
import type { EvolucaoPatrimonialIpc, PontoEvolucaoIpc } from '../../../application/ipc-contract'

const ponto = (p: Partial<PontoEvolucaoIpc> & { ano: number; mes: number }): PontoEvolucaoIpc => ({
  estado: 'ok',
  total: '1000.00',
  quantidadePosicoes: 3,
  documentos: 1,
  titulares: [],
  composicaoPorCategoria: [{ categoria: 'Renda Fixa', subcategoria: null, valor: '1000.00' }],
  variacao: null,
  semVariacao: { motivo: 'primeiro-ponto', mensagem: 'Primeiro mês da série: não há mês anterior para comparar.' },
  ...p
})
const instalar = (evolucao: () => Promise<EvolucaoPatrimonialIpc>) => {
  ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { evolucao } }
}
const DADOS: EvolucaoPatrimonialIpc = {
  resumoAnual: [],
  series: [
    {
      fonte: 'Ativos',
      pontos: [
        ponto({ ano: 2026, mes: 1, total: '1000.00' }),
        ponto({ ano: 2026, mes: 2, total: '1100.00', variacao: { valor: '100.00', percentual: 10 }, semVariacao: null }),
        ponto({ ano: 2026, mes: 5, total: '1300.00', semVariacao: { motivo: 'mes-anterior-ausente', mensagem: 'Não há posição confirmada no mês anterior.' } })
      ]
    },
    { fonte: 'XP', pontos: [ponto({ ano: 2025, mes: 12, total: '500.00' })] }
  ],
  semCompetencia: [{ fonte: 'BTG', quantidadePosicoes: 4 }]
}

describe('EvolucaoPatrimonio', () => {
  it('sem pontos: "Evolução indisponível" explicando que a posição atual não vira histórico, sem gráfico nem zeros', async () => {
    instalar(async () => ({ series: [], resumoAnual: [], semCompetencia: [] }))
    render(<EvolucaoPatrimonio />)
    expect(await screen.findByTestId('evolucao-indisponivel')).toHaveTextContent('não é usada para inventar histórico')
    expect(screen.queryByTestId('evolucao-grafico')).toBeNull()
    expect(document.body.textContent).not.toMatch(/R\$ ?0,00/)
  })

  it('falha de leitura nunca vira "sem evolução"', async () => {
    instalar(() => Promise.reject(new Error('x')))
    render(<EvolucaoPatrimonio />)
    expect(await screen.findByTestId('evolucao-erro')).toBeInTheDocument()
    expect(screen.queryByTestId('evolucao-indisponivel')).toBeNull()
  })

  it('API ausente também vira erro explícito (nada de tela quebrada)', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: {} }
    render(<EvolucaoPatrimonio />)
    expect(await screen.findByTestId('evolucao-erro')).toBeInTheDocument()
  })

  it('desenha uma série por fonte, lista períodos disponíveis e avisa que variação de saldo não é rentabilidade nem soma de fontes', async () => {
    instalar(async () => DADOS)
    render(<EvolucaoPatrimonio />)
    await screen.findByTestId('evolucao-grafico')
    expect(document.querySelector('.serie__area--Ativos')).not.toBeNull()
    expect(document.querySelector('.serie__area--XP')).not.toBeNull()
    expect(screen.getByTestId('evolucao-periodos')).toHaveTextContent('dez/2025 · jan/2026 · fev/2026 · mai/2026')
    expect(screen.getByTestId('evolucao-nota')).toHaveTextContent('não são somadas')
    expect(screen.getByTestId('evolucao-nota')).toHaveTextContent('não é rentabilidade')
    expect(screen.getByTestId('evolucao-sem-competencia')).toHaveTextContent('4 posições de BTG sem mês')
  })

  it('lacuna: a linha liga só meses adjacentes (jan–fev) e não cruza o buraco até maio', async () => {
    instalar(async () => DADOS)
    render(<EvolucaoPatrimonio />)
    await screen.findByTestId('evolucao-grafico')
    // a curva da série é um caminho com um subtraço por trecho contínuo: [jan–fev] e [mai] isolado — nunca um traço jan→mai
    const curva = document.querySelector('.serie__area--Ativos .recharts-area-curve')!
    expect(curva.getAttribute('d')!.match(/M/g)).toHaveLength(2)
    expect(document.querySelectorAll('[data-testid^="evolucao-ponto-Ativos-"]')).toHaveLength(3)
    // o mês sem posição (mar/abr) existe no eixo como lacuna: nenhum marcador, nenhum valor zero
    expect(screen.queryByTestId('evolucao-ponto-Ativos-2026-3')).toBeNull()
    expect(screen.getByTestId('evolucao-ponto-Ativos-2026-5')).toHaveAttribute('aria-label', expect.stringContaining('mai/2026: R$ 1.300,00'))
  })

  it('detalhes: variação do saldo quando existe; motivo pronto do backend quando não existe', async () => {
    instalar(async () => DADOS)
    render(<EvolucaoPatrimonio />)
    await screen.findByTestId('evolucao-grafico')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    const tabela = screen.getByTestId('evolucao-tabela-Ativos')
    expect(within(tabela).getByText(/R\$ 100,00/)).toBeInTheDocument()
    expect(tabela).toHaveTextContent('10,00%')
    expect(tabela).toHaveTextContent('Primeiro mês da série')
    expect(tabela).toHaveTextContent('Não há posição confirmada no mês anterior')
  })

  it('composição por categoria do mês escolhido', async () => {
    instalar(async () => DADOS)
    render(<EvolucaoPatrimonio />)
    await screen.findByTestId('evolucao-grafico')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    await userEvent.selectOptions(screen.getByTestId('evolucao-categoria-seletor'), 'Ativos:' + (2026 * 12 + 1))
    expect(screen.getByTestId('evolucao-categoria-tabela')).toHaveTextContent('Renda Fixa')
  })

  it('mês ambíguo não ganha ponto nem total no gráfico e aparece como "Ambíguo" no detalhe', async () => {
    instalar(async () => ({
      resumoAnual: [],
      series: [{ fonte: 'Ativos', pontos: [ponto({ ano: 2026, mes: 1 }), ponto({ ano: 2026, mes: 2, estado: 'ambiguo', total: null, composicaoPorCategoria: [] })] }],
      semCompetencia: []
    }))
    render(<EvolucaoPatrimonio />)
    await screen.findByTestId('evolucao-grafico')
    expect(document.querySelectorAll('[data-testid^="evolucao-ponto-Ativos-"]')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByTestId('evolucao-tabela-Ativos')).toHaveTextContent('Ambíguo')
  })

  it('filtra por fonte e por ano sem recalcular nada', async () => {
    instalar(async () => DADOS)
    render(<EvolucaoPatrimonio />)
    await screen.findByTestId('evolucao-grafico')
    await userEvent.click(screen.getByTestId('evolucao-fonte-XP'))
    expect(document.querySelector('.serie__area--XP')).toBeNull()
    await userEvent.click(screen.getByTestId('evolucao-ano-2026'))
    expect(screen.getByTestId('evolucao-periodos')).toHaveTextContent('jan/2026 · fev/2026 · mai/2026')
  })

  it('privacidade: com valores ocultos nenhum número entra no DOM (rótulo do eixo, tooltip, aria-label, tabela)', async () => {
    vi.resetModules()
    instalar(async () => DADOS)
    localStorage.setItem('aureon:ocultarValores', 'true')
    const { container } = render(<EvolucaoPatrimonio />)
    await screen.findByTestId('evolucao-grafico')
    expect(container.textContent).not.toMatch(/1\.000,00|1\.100,00|1\.300,00/)
    expect(container.innerHTML).not.toMatch(/1\.000,00|1\.100,00/)
    localStorage.clear()
  })

  describe('recarga após declarar a competência (regressão: a série ficava presa nos dados da montagem)', () => {
    const SEM_COMPETENCIA: EvolucaoPatrimonialIpc = { resumoAnual: [], series: [{ fonte: 'Ativos', pontos: [ponto({ ano: 2026, mes: 3, total: '1000.00' })] }], semCompetencia: [{ fonte: 'Ativos', quantidadePosicoes: 2 }] }
    const COM_COMPETENCIA: EvolucaoPatrimonialIpc = {
      resumoAnual: [],
      series: [{ fonte: 'Ativos', pontos: [ponto({ ano: 2026, mes: 3, total: '1000.00' }), ponto({ ano: 2026, mes: 4, total: '1200.00', variacao: { valor: '200.00', percentual: 20 }, semVariacao: null })] }],
      semCompetencia: []
    }

    it('ao mudar `recarga`, relê e mostra o novo mês e some o aviso de "sem competência", sem trocar de tela nem voltar a "carregando"', async () => {
      const evolucao = vi.fn().mockResolvedValueOnce(SEM_COMPETENCIA).mockResolvedValue(COM_COMPETENCIA)
      instalar(evolucao)
      const { rerender } = render(<EvolucaoPatrimonio recarga={0} />)
      expect(await screen.findByTestId('evolucao-sem-competencia')).toBeInTheDocument()
      expect(screen.getByTestId('evolucao-periodos')).not.toHaveTextContent('abr/2026')
      rerender(<EvolucaoPatrimonio recarga={1} />)
      await screen.findByTestId('evolucao-ponto-Ativos-2026-4')
      expect(screen.queryByTestId('evolucao-sem-competencia')).toBeNull()
      expect(screen.getByTestId('evolucao-periodos')).toHaveTextContent('abr/2026')
      expect(screen.queryByTestId('evolucao-carregando')).toBeNull()
      expect(evolucao).toHaveBeenCalledTimes(2)
    })

    it('a mesma `recarga` não relê (nenhuma leitura extra a cada renderização)', async () => {
      const evolucao = vi.fn().mockResolvedValue(COM_COMPETENCIA)
      instalar(evolucao)
      const { rerender } = render(<EvolucaoPatrimonio recarga={2} />)
      await screen.findByTestId('evolucao-grafico')
      rerender(<EvolucaoPatrimonio recarga={2} />)
      expect(evolucao).toHaveBeenCalledTimes(1)
    })

    it('competência declarada sem posição que gere mês: a releitura mostra "indisponível", nunca zero nem a série antiga', async () => {
      const evolucao = vi.fn().mockResolvedValueOnce(COM_COMPETENCIA).mockResolvedValue({ series: [], resumoAnual: [], semCompetencia: [] })
      instalar(evolucao)
      const { rerender } = render(<EvolucaoPatrimonio recarga={0} />)
      await screen.findByTestId('evolucao-grafico')
      rerender(<EvolucaoPatrimonio recarga={1} />)
      expect(await screen.findByTestId('evolucao-indisponivel')).toBeInTheDocument()
      expect(screen.queryByTestId('evolucao-grafico')).toBeNull()
      expect(document.body.textContent).not.toMatch(/R\$ ?0,00/)
    })

    it('falha na releitura vira erro explícito: a série antiga não permanece como se fosse atual', async () => {
      const evolucao = vi.fn().mockResolvedValueOnce(COM_COMPETENCIA).mockRejectedValue(new Error('x'))
      instalar(evolucao)
      const { rerender } = render(<EvolucaoPatrimonio recarga={0} />)
      await screen.findByTestId('evolucao-grafico')
      rerender(<EvolucaoPatrimonio recarga={1} />)
      expect(await screen.findByTestId('evolucao-erro')).toBeInTheDocument()
      expect(screen.queryByTestId('evolucao-grafico')).toBeNull()
    })
  })

  describe('resumo anual', () => {
    const COM_RESUMO: EvolucaoPatrimonialIpc = {
      ...DADOS,
      resumoAnual: [
        {
          fonte: 'Ativos',
          anos: [
            { ano: 2025, encerramento: 'fechado', patrimonioEncerramento: '1000.00', ultimoMesComPosicao: 12, mesesComPosicao: 2, crescimento: null, semCrescimento: { motivo: 'ano-anterior-sem-encerramento', mensagem: 'Sem base de comparação.' } },
            { ano: 2026, encerramento: 'sem-dezembro', patrimonioEncerramento: null, ultimoMesComPosicao: 8, mesesComPosicao: 3, crescimento: null, semCrescimento: { motivo: 'encerramento-indisponivel', mensagem: 'Não há posição de dezembro.' } }
          ]
        },
        { fonte: 'BTG', anos: [{ ano: 2025, encerramento: 'fechado', patrimonioEncerramento: '1100.00', ultimoMesComPosicao: 12, mesesComPosicao: 12, crescimento: { valor: '100.00', percentual: 10 }, semCrescimento: null }] }
      ]
    }

    it('mostra encerramento, crescimento R$/% e cobertura; ano sem dezembro não vira zero e é declarado parcial; deixa claro que não é rentabilidade', async () => {
      instalar(async () => COM_RESUMO)
      render(<EvolucaoPatrimonio />)
      expect(await screen.findByTestId('resumo-anual-nota')).toHaveTextContent('não é rentabilidade')
      expect(screen.getByTestId('resumo-anual-BTG-2025')).toHaveTextContent('10,00%')
      expect(screen.getByTestId('resumo-anual-BTG-2025')).toHaveTextContent('12 de 12 meses')
      const semDez = screen.getByTestId('resumo-anual-Ativos-2026')
      expect(semDez).toHaveTextContent('Sem dezembro')
      expect(semDez).toHaveTextContent('(parcial)')
      expect(semDez.textContent).not.toMatch(/R\$ ?0,00/)
      expect(screen.getByTestId('resumo-anual-Ativos-2025')).toHaveTextContent('Sem base de comparação.')
    })

    it('sem anos no resumo, a seção não aparece', async () => {
      instalar(async () => DADOS)
      render(<EvolucaoPatrimonio />)
      await screen.findByTestId('evolucao-grafico')
      expect(screen.queryByTestId('resumo-anual')).toBeNull()
    })
  })
})
