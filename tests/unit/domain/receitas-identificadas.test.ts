import { describe, expect, it } from 'vitest'
import {
  comporReceitasIdentificadas,
  receitasIndisponiveisPorFalha,
  situacaoDoProvento,
  situacaoDoSalario,
  TIPOS_NAO_CONTEMPLADOS,
  type EntradaProventos,
  type EntradaSalario
} from '../../../app/domain/receitas-identificadas.js'

/** Domínio puro: situação de cada grupo e soma PARCIAL. Grupo indisponível nunca vira zero. */
const disponivel = (
  coberturaCompleta: boolean,
  porGrupo: [('Dividendos' | 'RendimentosFii' | 'RendimentosAcoes'), number, number][],
  processamentoDesatualizado = false
): EntradaProventos => ({
  estado: 'disponivel',
  coberturaCompleta,
  processamentoDesatualizado,
  porGrupo: new Map(porGrupo.map(([g, totalCentavos, quantidade]) => [g, { totalCentavos, quantidade }]))
})

describe('situacaoDoProvento', () => {
  it('identidade bloqueada e leitura que falhou: sem valor, nunca zero', () => {
    expect(situacaoDoProvento('Dividendos', { estado: 'identidade-bloqueada' })).toMatchObject({ situacao: 'identidade-bloqueada', totalCentavos: null })
    expect(situacaoDoProvento('Dividendos', { estado: 'leitura-falhou' })).toMatchObject({ situacao: 'ausencia-nao-confirmada', motivo: 'leitura-falhou', totalCentavos: null })
  })

  it('ausente (sem extrato vigente / fora da cobertura / cobertura parcial sem renda): ausência NÃO confirmada, nunca zero', () => {
    for (const motivo of ['sem-extrato-vigente', 'periodo-fora-da-cobertura', 'sem-renda-com-cobertura-parcial'] as const) {
      expect(situacaoDoProvento('RendimentosFii', { estado: 'ausente', motivo })).toMatchObject({ situacao: 'ausencia-nao-confirmada', motivo, totalCentavos: null })
    }
  })

  it('zero legítimo SÓ com cobertura completa; grupo sem crédito com cobertura parcial é ausência não confirmada', () => {
    expect(situacaoDoProvento('RendimentosFii', disponivel(true, [['Dividendos', 3030, 2]]))).toMatchObject({ situacao: 'disponivel', totalCentavos: 0, quantidade: 0 })
    expect(situacaoDoProvento('RendimentosFii', disponivel(false, [['Dividendos', 3030, 2]]))).toMatchObject({ situacao: 'ausencia-nao-confirmada', totalCentavos: null })
  })

  it('com valor: disponível, cobertura parcial ou processamento desatualizado (valor preservado)', () => {
    expect(situacaoDoProvento('Dividendos', disponivel(true, [['Dividendos', 3030, 2]]))).toMatchObject({ situacao: 'disponivel', totalCentavos: 3030, quantidade: 2 })
    expect(situacaoDoProvento('Dividendos', disponivel(false, [['Dividendos', 3030, 2]]))).toMatchObject({ situacao: 'cobertura-parcial', motivo: 'cobertura-parcial-do-mes', totalCentavos: 3030 })
    expect(situacaoDoProvento('Dividendos', disponivel(true, [['Dividendos', 3030, 2]], true))).toMatchObject({ situacao: 'processamento-desatualizado', totalCentavos: 3030, processamentoDesatualizado: true })
  })
})

const salario = (p: Partial<EntradaSalario>): EntradaSalario => ({
  temTransacoesNoMes: true,
  quantidade: 1,
  centavos: 1_787_045,
  santanderIncerto: false,
  santanderExcluidoDosTotais: true,
  movimentacoesNosTotais: 5,
  processamentoIncompleto: false,
  ...p
})

describe('situacaoDoSalario', () => {
  it('sem transações no mês, ou nenhum crédito classificado como Salário: ausência não confirmada, nunca zero', () => {
    expect(situacaoDoSalario(salario({ temTransacoesNoMes: false, quantidade: 0, centavos: 0 }))).toMatchObject({ situacao: 'ausencia-nao-confirmada', motivo: 'sem-movimentacoes-no-mes', totalCentavos: null })
    expect(situacaoDoSalario(salario({ quantidade: 0, centavos: 0 }))).toMatchObject({ situacao: 'ausencia-nao-confirmada', motivo: 'nenhum-credito-classificado-como-salario', totalCentavos: null })
  })

  it('Santander incerto: com salário de outra fonte lido com segurança é parcial identificado; sem ele é indisponível — nunca o valor duvidoso', () => {
    expect(situacaoDoSalario(salario({ santanderIncerto: true }))).toMatchObject({ situacao: 'cobertura-parcial', motivo: 'vigencia-santander-nao-confirmada', totalCentavos: 1_787_045 })
    // Filtro DESLIGADO: o valor pode conter duplicidade Santander — nunca exibido.
    expect(situacaoDoSalario(salario({ santanderIncerto: true, santanderExcluidoDosTotais: false }))).toMatchObject({ situacao: 'ausencia-nao-confirmada', totalCentavos: null })
    expect(situacaoDoSalario(salario({ santanderIncerto: true, movimentacoesNosTotais: 0 }))).toMatchObject({ situacao: 'ausencia-nao-confirmada', totalCentavos: null })
    expect(situacaoDoSalario(salario({ santanderIncerto: true, quantidade: 0, centavos: 0 }))).toMatchObject({ situacao: 'ausencia-nao-confirmada', totalCentavos: null })
  })

  it('processamento incompleto: parcial; caso normal: disponível', () => {
    expect(situacaoDoSalario(salario({ processamentoIncompleto: true }))).toMatchObject({ situacao: 'cobertura-parcial', motivo: 'processamento-pendente' })
    expect(situacaoDoSalario(salario({}))).toMatchObject({ situacao: 'disponivel', motivo: null, totalCentavos: 1_787_045 })
  })
})

describe('comporReceitasIdentificadas', () => {
  it('soma só os grupos COM valor (centavos inteiros), conta os indisponíveis e declara os tipos não contemplados', () => {
    const r = comporReceitasIdentificadas([
      situacaoDoSalario(salario({ centavos: 1_000_005 })),
      situacaoDoProvento('Dividendos', disponivel(true, [['Dividendos', 3030, 2]])),
      situacaoDoProvento('RendimentosFii', { estado: 'identidade-bloqueada' })
    ])
    expect(r.totalParcialCentavos).toBe(1_003_035)
    expect(r.gruposComValor).toBe(2)
    expect(r.gruposIndisponiveis).toBe(1)
    expect(r.grupos.map((g) => g.grupo)).toEqual(['Salario', 'Dividendos', 'RendimentosFii'])
    expect(r.tiposNaoContemplados).toEqual(TIPOS_NAO_CONTEMPLADOS)
    expect(r.tiposNaoContemplados).toEqual(expect.arrayContaining(['aluguel-acoes', 'renda-opcoes', 'renda-acoes-brasil', 'renda-acoes-internacionais', 'renda-cripto']))
    expect(r.tiposNaoContemplados).not.toContain('receitas-manuais') // agora contempladas (só as elegíveis)
  })

  it('nenhum grupo com valor: total parcial nulo (nunca 0)', () => {
    const r = receitasIndisponiveisPorFalha()
    expect(r.totalParcialCentavos).toBeNull()
    expect(r.gruposComValor).toBe(0)
    expect(r.gruposIndisponiveis).toBe(4)
    expect(r.grupos.every((g) => g.totalCentavos === null)).toBe(true)
  })

  it('um zero legítimo de proventos conta como grupo COM valor (0) — diferente de indisponível', () => {
    const r = comporReceitasIdentificadas([
      situacaoDoSalario(salario({ temTransacoesNoMes: false, quantidade: 0, centavos: 0 })),
      situacaoDoProvento('Dividendos', disponivel(true, [])),
      situacaoDoProvento('RendimentosFii', disponivel(true, []))
    ])
    expect(r.totalParcialCentavos).toBe(0)
    expect(r.gruposComValor).toBe(2)
    expect(r.gruposIndisponiveis).toBe(1)
  })
})
