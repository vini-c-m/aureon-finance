// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { EvolucaoPatrimonialIpc, PrimeiroUsoIpc } from '../../application/ipc-contract'
import { AssistentePrimeiroUso } from './primeiro-uso/AssistentePrimeiroUso'
import { EvolucaoPatrimonio } from './patrimonio/EvolucaoPatrimonio'
import { rotuloCompetencia } from './despesas/FaturasDespesas'

/**  (origem do mês), (passo cumprido) e (nome da série com titular). Os demais itens da H4 têm teste junto das suas telas. */
afterEach(() => cleanup())

describe('Origem do mês na lista de documentos', () => {
  const competencia = (base: 'declarada' | 'vencimento' | 'data-base' | 'movimentos') => ({ periodo: { ano: 2026, mes: 3 }, base, vencimento: base === 'vencimento' ? '2026-03-10' : null })
  it('mês declarado por você continua "informado por você"', () => {
    expect(rotuloCompetencia(competencia('declarada'))).toContain('informado por você')
    expect(rotuloCompetencia(competencia('declarada'), 'pessoa')).toContain('informado por você')
  })
  it('mês que o Aureon identificou pela posição XP nunca é apresentado como informado por você', () => {
    const r = rotuloCompetencia(competencia('declarada'), 'identificada-pelo-xp')
    expect(r).toContain('mês identificado pelo Aureon')
    expect(r).not.toContain('informado por você')
  })
  it('as demais bases não mudam', () => {
    expect(rotuloCompetencia(competencia('vencimento'), 'identificada-pelo-xp')).toBe('mar/2026 · venc. 10/03')
  })
})

describe('Passo cumprido no assistente', () => {
  function instalar(pinAtivo: boolean, baseAtiva: boolean) {
    const estado: PrimeiroUsoIpc = { boasVindasExibidas: true, boasVindasSempre: false, assistente: { concluido: false, dispensado: false, passo: 0 } }
    ;(window as unknown as { aureon: unknown }).aureon = {
      perfil: { primeiroUso: vi.fn(async () => estado), atualizarPrimeiroUso: vi.fn(async () => estado), listarAnteriores: vi.fn(async () => []) },
      baseConhecimento: { estado: vi.fn(async () => ({ situacao: baseAtiva ? 'instalada' : 'sem-pacote', versaoAtiva: baseAtiva ? 9 : null, versaoDisponivel: null, instaladaEm: null, podeReverter: false, conflitosAbertos: 0 })) },
      privacidade: { estado: vi.fn(async () => ({ bloqueado: false, esperaMs: 0, indisponivel: false, pinAtivo })) }
    }
  }
  it('classificações ativas: o card diz que o passo está concluído e destaca "Próximo"', async () => {
    instalar(true, true)
    render(<AssistentePrimeiroUso onNavigate={() => undefined} />)
    expect(await screen.findByTestId('assistente-passo-cumprido')).toHaveTextContent('já está concluído')
    expect(screen.getByTestId('assistente-proximo')).toHaveClass('botao-primario')
  })
  it('classificações não disponíveis: sem afirmar nada, "Próximo" segue secundário (o PIN deixou de fazer parte do passo)', async () => {
    instalar(true, false)
    render(<AssistentePrimeiroUso onNavigate={() => undefined} />)
    expect(await screen.findByTestId('assistente-base-inativa')).toBeInTheDocument()
    expect(screen.queryByTestId('assistente-passo-cumprido')).toBeNull()
    expect(screen.getByTestId('assistente-proximo')).toHaveClass('botao-secundario')
  })
})

describe('Nome da série dos Ativos com titular', () => {
  const dados: EvolucaoPatrimonialIpc = {
    resumoAnual: [],
    semCompetencia: [],
    series: [{ fonte: 'Ativos', pontos: [{ ano: 2026, mes: 3, estado: 'ok', total: '1000.00', quantidadePosicoes: 1, documentos: 1, titulares: [], composicaoPorCategoria: [], variacao: null, semVariacao: { motivo: 'primeiro-ponto', mensagem: 'Primeiro mês.' } }] }]
  }
  const instalar = () => {
    ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { evolucao: vi.fn(async () => dados) } }
  }
  it('consolidado: "Ativos (consolidado informado)"', async () => {
    instalar()
    render(<EvolucaoPatrimonio titular={null} />)
    await screen.findByTestId('evolucao-recorte')
    expect(document.body.textContent).toContain('Ativos (consolidado informado)')
  })
  it('titular selecionado: a série é dele e não se chama "consolidado"', async () => {
    instalar()
    render(<EvolucaoPatrimonio titular="Titular Ficticio" />)
    await screen.findByTestId('evolucao-recorte')
    expect(document.body.textContent).toContain('Ativos (informado)')
    expect(document.body.textContent).not.toContain('consolidado informado')
  })
})
