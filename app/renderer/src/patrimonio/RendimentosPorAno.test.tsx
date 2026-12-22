// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RendimentosPorAno } from './RendimentosPorAno'
import type { MesProventosIpc, RendasAnuaisIpc, TipoRendaAnualIpc } from '../../../application/ipc-contract'

const COB = { estado: 'completa' as const, contasConhecidas: 1, contasComCoberturaCompleta: 1 }
const meses = (): MesProventosIpc[] =>
  Array.from({ length: 12 }, (_, i) => {
    const mes = i + 1
    if (mes === 5) return { mes, estado: 'com-renda', total: '30.35', quantidade: 3, porGrupo: [{ grupo: 'Dividendos', total: '30.30' }, { grupo: 'RendimentosFii', total: '0.05' }], cobertura: COB }
    if (mes === 6) return { mes, estado: 'zero-legitimo', total: '0.00', quantidade: 0, porGrupo: [], cobertura: COB }
    return { mes, estado: 'sem-cobertura', total: null, quantidade: 0, porGrupo: [], cobertura: { ...COB, estado: 'nenhuma', contasComCoberturaCompleta: 0 } }
  })
const tipos = (): TipoRendaAnualIpc[] => [
  { tipo: 'RendimentosFii', rotulo: 'Rendimentos FIIs', origem: 'Proventos recebidos (Conta Corrente BTG)', estado: 'parcial', total: '0.05', motivo: 'Soma dos créditos identificados: 2 de 12 meses.' },
  { tipo: 'Dividendos', rotulo: 'Dividendos (inclui JCP)', origem: 'Proventos recebidos (Conta Corrente BTG)', estado: 'parcial', total: '30.30', motivo: 'Soma dos créditos identificados: 2 de 12 meses.' },
  { tipo: 'AluguelAcoes', rotulo: 'Aluguel Ações', origem: null, estado: 'bloqueado', total: null, motivo: 'Método de atribuição dos descontos pendente (P3).' },
  { tipo: 'RendaOpcoes', rotulo: 'Renda com Opções', origem: 'Resultado de operações encerradas', estado: 'mapeamento-pendente', total: null, motivo: 'Mapeamento de Tipo pendente (P5).' },
  { tipo: 'RendaAcoesBrasil', rotulo: 'Renda com Ações Brasil', origem: 'Resultado de operações encerradas', estado: 'mapeamento-pendente', total: null, motivo: 'Mapeamento de Tipo pendente (P5).' },
  { tipo: 'RendaAcoesInternacionais', rotulo: 'Renda com Ações Internacionais', origem: null, estado: 'sem-fonte', total: null, motivo: 'Sem fonte de renda.' },
  { tipo: 'RendaCripto', rotulo: 'Renda com Cripto', origem: null, estado: 'sem-fonte', total: null, motivo: 'Sem documento de cripto.' }
]
const DADOS: RendasAnuaisIpc = {
  ano: 2026,
  anosDisponiveis: [2025, 2026],
  tipos: tipos(),
  proventos: {
    estado: 'disponivel',
    total: '30.35',
    quantidade: 3,
    anoCompleto: false,
    mesesComCoberturaCompleta: 2,
    processamentoDesatualizado: false,
    meses: meses(),
    porGrupo: [{ grupo: 'Dividendos', total: '30.30', quantidade: 2, porNatureza: [{ natureza: 'Dividendo', total: '10.10', quantidade: 1 }, { natureza: 'JurosSobreCapital', total: '20.20', quantidade: 1 }] }],
    porAtivo: [{ ativo: { tipo: 'ticker', ticker: 'TEST3' }, total: '30.30', quantidade: 2, porNatureza: [] }]
  },
  resultadoRealizado: {
    vigente: true,
    resultadoLiquido: '850.00',
    ganhosRealizados: '1250.00',
    perdasRealizadas: '400.00',
    quantidadeOperacoes: 3,
    meses: Array.from({ length: 12 }, (_, i) => ({ mes: i + 1, resultadoLiquido: i === 0 ? '600.00' : null, quantidade: i === 0 ? 2 : 0 })),
    porTipo: [{ tipo: 'Opções', quantidadeOperacoes: 2, resultadoLiquido: '600.00' }, { tipo: 'Ações', quantidadeOperacoes: 1, resultadoLiquido: '250.00' }]
  }
}
const instalar = (obter: (ano?: number | null) => Promise<RendasAnuaisIpc>) => {
  ;(window as unknown as { aureon: unknown }).aureon = { rendasAnuais: { obter } }
}

describe('RendimentosPorAno', () => {
  it('avisa sobre conta temporariamente suspensa junto dos valores anuais disponíveis', async () => {
    instalar(async () => ({ ...DADOS, coberturaBtg: { estado: 'parcial', contasSuspensas: ['Conta BTG 1'] } }))
    render(<RendimentosPorAno />)
    expect(await screen.findByTestId('btg-cobertura-parcial')).toBeVisible()
    expect(screen.getByTestId('btg-cobertura-parcial')).toHaveTextContent('não são uma consolidação completa')
    expect(screen.getByTestId('rendimentos-ano')).toContainElement(screen.getByTestId('btg-cobertura-parcial'))
    expect(screen.getByTestId('rendimentos-ano-tipo-Dividendos-total')).toHaveTextContent('R$ 30,30')
  })
  it('lista os sete tipos, cada um com situação e motivo; sem valor onde a regra/fonte não existe', async () => {
    instalar(async () => DADOS)
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    expect(screen.getAllByTestId(/^rendimentos-ano-tipo-[A-Za-z]+$/)).toHaveLength(7)
    expect(screen.getByTestId('rendimentos-ano-tipo-Dividendos-total')).toHaveTextContent('R$ 30,30')
    expect(screen.getByTestId('rendimentos-ano-tipo-Dividendos-estado')).toHaveTextContent('Parcial')
    for (const t of ['AluguelAcoes', 'RendaOpcoes', 'RendaAcoesBrasil', 'RendaAcoesInternacionais', 'RendaCripto']) {
      expect(screen.getByTestId(`rendimentos-ano-tipo-${t}-total`)).toHaveTextContent('—')
      expect(screen.getByTestId(`rendimentos-ano-tipo-${t}-motivo`)).toBeInTheDocument()
    }
    expect(screen.getByTestId('rendimentos-ano-tipo-AluguelAcoes-estado')).toHaveTextContent('Bloqueado')
    expect(screen.getByTestId('rendimentos-ano-tipo-AluguelAcoes-motivo')).toHaveTextContent('P3')
    expect(screen.getByTestId('rendimentos-ano-tipo-RendaOpcoes-estado')).toHaveTextContent('Mapeamento pendente')
    expect(screen.getByTestId('rendimentos-ano-nota')).toHaveTextContent('não se somam')
  })

  it('estados de motivo fixo mostram frase curta visível; o texto completo do backend fica no expansível, fechado', async () => {
    instalar(async () => DADOS)
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    expect(screen.getByTestId('rendimentos-ano-tipo-AluguelAcoes-resumo')).toHaveTextContent('Cálculo ainda não liberado.')
    expect(screen.getByTestId('rendimentos-ano-tipo-RendaOpcoes-resumo')).toHaveTextContent('Falta definir quais operações entram.')
    const det = screen.getByTestId('rendimentos-ano-explicacao')
    expect(det).not.toHaveAttribute('open')
    expect(det).toContainElement(screen.getByTestId('rendimentos-ano-tipo-AluguelAcoes-motivo'))
    // estado indisponível/parcial: o motivo do backend continua visível na tabela, fora do expansível
    expect(screen.getByTestId('rendimentos-ano-tipo-Dividendos-estado')).toHaveTextContent('Parcial')
    expect(screen.getByTestId('rendimentos-ano-tipo-Dividendos-total')).toHaveTextContent('R$ 30,30')
  })

  it('o Resultado Realizado não aparece como valor de nenhum dos sete tipos', async () => {
    instalar(async () => DADOS)
    render(<RendimentosPorAno />)
    const tabela = await screen.findByTestId('rendimentos-ano-tipos')
    expect(tabela).not.toHaveTextContent('850,00')
    expect(tabela).not.toHaveTextContent('600,00')
  })

  it('detalhes: mês a mês distingue crédito, zero legítimo e sem cobertura (nunca zero); declara ano incompleto', async () => {
    instalar(async () => DADOS)
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByTestId('rendimentos-ano-cobertura')).toHaveTextContent('2 de 12 meses')
    expect(screen.getByTestId('rendimentos-ano-cobertura')).toHaveTextContent('não o total do ano')
    const maio = screen.getByTestId('rendimentos-ano-mes-5')
    expect(maio).toHaveTextContent('R$ 30,30')
    expect(maio).toHaveTextContent('R$ 0,05')
    expect(screen.getByTestId('rendimentos-ano-mes-6')).toHaveTextContent('sem crédito (mês coberto)')
    const janeiro = screen.getByTestId('rendimentos-ano-mes-1')
    expect(janeiro).toHaveTextContent('sem extrato que cubra o mês')
    expect(janeiro).not.toHaveTextContent('R$ 0,00')
    expect(within(screen.getByTestId('rendimentos-ano-ativos')).getByText('TEST3')).toBeInTheDocument()
  })

  it('resultado de operações encerradas: separado, por tipo verbatim, sem mapeamento e sem somar com proventos', async () => {
    instalar(async () => DADOS)
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByTestId('rendimentos-ano-resultado-nota')).toHaveTextContent('ainda sem mapeamento')
    expect(screen.getByTestId('rendimentos-ano-resultado-nota')).toHaveTextContent('Não soma com proventos')
    expect(screen.getByTestId('rendimentos-ano-resultado-liquido')).toHaveTextContent('R$ 850,00')
    expect(within(screen.getByTestId('rendimentos-ano-resultado-tipos')).getByText('Opções')).toBeInTheDocument()
    expect(screen.getByTestId('rendimentos-ano-resultado-meses')).toHaveTextContent('sem operações')
    expect(document.body.textContent).not.toContain('881,15') // 30,35 + 850,00: soma que o produto não autoriza
  })

  it('trocar o ano consulta o backend para aquele ano', async () => {
    const obter = vi.fn(async (ano?: number | null) => ({ ...DADOS, ano: ano ?? 2026 }))
    instalar(obter)
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByTestId('rendimentos-ano-2025'))
    await screen.findByTestId('rendimentos-ano-tipos')
    expect(obter).toHaveBeenLastCalledWith(2025)
  })

  it('QA-COB-01: cobertura insuficiente entre contas não diz "nenhum extrato cobre o ano"', async () => {
    instalar(async () => ({ ...DADOS, proventos: { estado: 'ausente', coberturaInsuficiente: { contasConhecidas: 3, mesesComAlgumaCobertura: 12 } }, resultadoRealizado: { vigente: false } }))
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    const t = screen.getByTestId('rendimentos-ano-proventos-ausente').textContent ?? ''
    expect(t).toContain('todas as 3 contas conhecidas')
    expect(t).toContain('não significa que não houve proventos')
    expect(t).not.toContain('Nenhum extrato em uso')
  })

  it('estados: sem ano, identidade bloqueada, proventos ausentes e resultado sem vigente; falha nunca vira zero', async () => {
    instalar(async () => ({ ano: null, anosDisponiveis: [], tipos: tipos().map((t) => ({ ...t, estado: 'indisponivel', total: null })), proventos: { estado: 'ausente' }, resultadoRealizado: { vigente: false } }))
    const a = render(<RendimentosPorAno />)
    expect(await screen.findByTestId('rendimentos-ano-sem-ano')).toBeInTheDocument()
    a.unmount()

    instalar(async () => ({ ...DADOS, proventos: { estado: 'identidade-bloqueada', motivo: 'bloqueado' as never }, resultadoRealizado: { vigente: false } }))
    const b = render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByTestId('rendimentos-ano-proventos-bloqueado')).toBeInTheDocument()
    expect(screen.getByTestId('rendimentos-ano-resultado-ausente')).toBeInTheDocument()
    b.unmount()

    instalar(() => Promise.reject(new Error('x')))
    render(<RendimentosPorAno />)
    expect(await screen.findByTestId('rendimentos-ano-erro')).toHaveTextContent('não significa que não tenha havido rendimentos')
  })

  // Ano com Rendimentos de ações — oitavo tipo, coluna própria e rótulo próprio.
  const comAcoes = (): RendasAnuaisIpc => {
    const base = structuredClone(DADOS)
    base.tipos.splice(2, 0, { tipo: 'RendimentosAcoes', rotulo: 'Rendimentos de ações', origem: 'Proventos recebidos (Conta Corrente BTG)', estado: 'parcial', total: '7.00', motivo: 'Soma dos créditos identificados.' })
    if (base.proventos.estado !== 'disponivel') throw new Error('fixture')
    base.proventos.total = '37.35'
    base.proventos.quantidade = 5
    base.proventos.porGrupo.push(
      { grupo: 'RendimentosFii', total: '0.05', quantidade: 1, porNatureza: [{ natureza: 'RendimentoFii', total: '0.05', quantidade: 1 }] },
      { grupo: 'RendimentosAcoes', total: '7.00', quantidade: 2, porNatureza: [{ natureza: 'RendimentoAcao', total: '7.00', quantidade: 2 }] }
    )
    base.proventos.meses[4]!.total = '36.35'
    base.proventos.meses[4]!.porGrupo.push({ grupo: 'RendimentosAcoes', total: '6.00' })
    base.proventos.meses[6] = { ...base.proventos.meses[4]!, mes: 7, total: '1.00', quantidade: 1, porGrupo: [{ grupo: 'RendimentosAcoes', total: '1.00' }] }
    return base
  }
  const centavos = (t: string | null | undefined) => (t && /\d/.test(t) ? Math.round(Number(t.replace(/[^\d,]/g, '').replace(',', '.')) * 100) : 0)

  it('Rendimento de ação tem o próprio rótulo, nunca o de FII', async () => {
    instalar(async () => comAcoes())
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByTestId('rendimentos-ano-natureza-RendimentosAcoes')).toHaveTextContent('Rendimentos de ações: Rendimento de ação R$ 7,00')
    expect(screen.getByTestId('rendimentos-ano-natureza-RendimentosAcoes')).not.toHaveTextContent('FII')
    expect(screen.getByTestId('rendimentos-ano-natureza-RendimentosFii')).toHaveTextContent('Rendimento de FII R$ 0,05')
    expect(screen.getByTestId('rendimentos-ano-natureza-Dividendos')).toHaveTextContent('JCP')
  })

  it('A tabela mensal tem a coluna de ações e reconcilia com o total do ano e com a tabela de tipos', async () => {
    instalar(async () => comAcoes())
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    const tabela = screen.getByTestId('rendimentos-ano-meses')
    expect(within(tabela).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Mês', 'Dividendos (inclui JCP)', 'Rendimentos FIIs', 'Rendimentos de ações', 'Total', 'Situação'])
    const soma = (grupo: string) => within(tabela).getAllByTestId(new RegExp(`^rendimentos-ano-mes-[0-9]+-${grupo}$`)).reduce((s, c) => s + centavos(c.textContent), 0)
    expect(soma('Dividendos') + soma('RendimentosFii') + soma('RendimentosAcoes')).toBe(3735)
    expect(soma('total')).toBe(3735)
    for (const g of ['Dividendos', 'RendimentosFii', 'RendimentosAcoes']) {
      expect(soma(g)).toBe(centavos(screen.getByTestId(`rendimentos-ano-meses-total-${g}`).textContent))
      expect(screen.getByTestId(`rendimentos-ano-meses-total-${g}`).textContent).toBe(screen.getByTestId(`rendimentos-ano-tipo-${g}-total`).textContent)
    }
    expect(screen.getByTestId('rendimentos-ano-meses-total')).toHaveTextContent('R$ 37,35')
    expect(screen.getByTestId('rendimentos-ano-meses-total-rotulo')).toHaveTextContent('Soma identificada') // ano incompleto: nunca "Total do ano"
    expect(screen.getByTestId('rendimentos-ano-mes-1-RendimentosAcoes')).toHaveTextContent('—') // sem cobertura nunca é zero
    expect(screen.getByTestId('rendimentos-ano-mes-1-total')).toHaveTextContent('—')
  })

  it('Sem rendimento de ações no ano, nenhuma coluna a mais; ano completo diz "Total do ano"', async () => {
    const completo = structuredClone(DADOS)
    if (completo.proventos.estado !== 'disponivel') throw new Error('fixture')
    completo.proventos.anoCompleto = true
    instalar(async () => completo)
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByTestId('rendimentos-ano-meses')).not.toHaveTextContent('ações')
    expect(screen.getByTestId('rendimentos-ano-meses-total-rotulo')).toHaveTextContent('Total do ano')
    expect(screen.getByTestId('rendimentos-ano-meses-total')).toHaveTextContent('R$ 30,35')
  })

  it('A legenda diz quantos tipos estão na tabela (7 ou 8)', async () => {
    instalar(async () => comAcoes())
    const { unmount } = render(<RendimentosPorAno />)
    expect(await screen.findByText('Os 8 tipos de renda em 2026')).toBeInTheDocument()
    unmount()
    instalar(async () => DADOS)
    render(<RendimentosPorAno />)
    expect(await screen.findByText('Os 7 tipos de renda em 2026')).toBeInTheDocument()
  })

  it('privacidade: com valores ocultos nenhum número entra no DOM', async () => {
    localStorage.setItem('aureon:ocultarValores', 'true')
    instalar(async () => DADOS)
    const { container } = render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-tipos')
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(container.textContent).not.toMatch(/30,30|30,35|0,05|850,00|1\.250,00|600,00/)
    localStorage.clear()
  })

  describe('recarga após declarar a competência (regressão: só reagia ao ano)', () => {
    it('ao mudar `recarga`, relê no mesmo ano e mostra os dados novos sem voltar a "carregando"', async () => {
      const antigo: RendasAnuaisIpc = { ...DADOS, proventos: { estado: 'ausente' } as unknown as RendasAnuaisIpc['proventos'] }
      const obter = vi.fn().mockResolvedValueOnce(antigo).mockResolvedValue(DADOS)
      instalar(obter)
      const { rerender } = render(<RendimentosPorAno recarga={0} />)
      await screen.findByTestId('rendimentos-ano-tipos')
      expect(screen.queryByTestId('rendimentos-ano-meses')).toBeNull()
      rerender(<RendimentosPorAno recarga={1} />)
      expect(screen.queryByTestId('rendimentos-ano-carregando')).toBeNull()
      await screen.findByTestId('rendimentos-ano-tipo-Dividendos-total')
      expect(screen.getByTestId('rendimentos-ano-tipo-Dividendos-total')).toHaveTextContent('R$ 30,30')
      expect(obter).toHaveBeenCalledTimes(2)
    })

    it('a mesma `recarga` não relê', async () => {
      const obter = vi.fn().mockResolvedValue(DADOS)
      instalar(obter)
      const { rerender } = render(<RendimentosPorAno recarga={3} />)
      await screen.findByTestId('rendimentos-ano-tipos')
      rerender(<RendimentosPorAno recarga={3} />)
      expect(obter).toHaveBeenCalledTimes(1)
    })
  })
})

describe('RendimentosPorAno — régua dos 12 meses', () => {
  it('pinta cada mês com a cobertura que o contrato traz', async () => {
    instalar(async () => DADOS)
    render(<RendimentosPorAno />)
    const regua = await screen.findByTestId('rendimentos-ano-regua')
    const meses = regua.querySelectorAll('li')
    expect(meses).toHaveLength(12)
    const completos = [...meses].map((m, i) => (m.className.includes('--completa') ? i + 1 : null)).filter(Boolean)
    expect(completos).toEqual([5, 6])
    expect(regua).toHaveTextContent('2 de 12')
  })

  it('não desenha a régua quando a contagem de meses completos não bate com os meses (nunca preenche mês por suposição)', async () => {
    instalar(async () => ({ ...DADOS, proventos: { ...DADOS.proventos, mesesComCoberturaCompleta: 3 } as RendasAnuaisIpc['proventos'] }))
    render(<RendimentosPorAno />)
    await screen.findByTestId('rendimentos-ano-nota')
    expect(screen.queryByTestId('rendimentos-ano-regua')).toBeNull()
  })
})
