// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MeusProventos } from './MeusProventos'
import { ResultadoRealizado } from './ResultadoRealizado'

/**
 * Dentro do grupo Patrimônio o mês vem da barra de abas. Com `periodoControlado`, Meus Proventos e Resultado Realizado consultam o backend
 * para ESSE mês, não mostram seletor próprio e, sem dados no mês, dizem "sem dados" (nunca zero). Fixtures sintéticas.
 */
const ABRIL = { ano: 2026, mes: 4 }
const MAIO = { ano: 2026, mes: 5 }

describe('Meus Proventos com mês controlado', () => {
  it('consulta o mês do grupo, esconde o seletor próprio e não inventa zero quando o mês está fora da cobertura', async () => {
    const mensal = vi.fn().mockResolvedValue({ estado: 'ausente', periodo: MAIO, motivo: 'periodo-fora-da-cobertura' })
    ;(window as unknown as { aureon: unknown }).aureon = {
      rendasRecebidas: { periodosDisponiveis: vi.fn().mockResolvedValue({ estado: 'disponivel', periodos: [ABRIL], processamentoDesatualizado: false }), mensal }
    }
    render(<MeusProventos periodoControlado={MAIO} />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-ausente-mes')).toBeInTheDocument())
    expect(mensal).toHaveBeenCalledWith(MAIO)
    expect(screen.queryByTestId('meus-proventos-seletor-periodo')).toBeNull()
    expect(screen.getByTestId('meus-proventos-ausente-motivo')).toHaveTextContent(/não cobrem/i)
    expect(screen.queryByTestId('meus-proventos-total')).toBeNull()
  })
})

describe('Resultado Realizado com mês controlado', () => {
  it('consulta o mês do grupo e não renderiza a navegação própria de mês', async () => {
    const mensal = vi.fn().mockResolvedValue({
      vigente: true,
      periodo: ABRIL,
      quantidadeTotalOperacoes: 0,
      operacoes: [],
      totais: null
    })
    ;(window as unknown as { aureon: unknown }).aureon = {
      resultadoRealizado: { periodosDisponiveis: vi.fn().mockResolvedValue({ vigente: true, periodos: [ABRIL, MAIO] }), mensal }
    }
    render(<ResultadoRealizado periodoControlado={ABRIL} />)
    await waitFor(() => expect(mensal).toHaveBeenCalledWith(ABRIL))
    expect(screen.queryByTestId('patrimonio-mes-atual')).toBeNull()
    expect(screen.queryByTestId('resultado-realizado-seletor-mes')).toBeNull()
  })
})
