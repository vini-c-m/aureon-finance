import { describe, expect, it } from 'vitest'
import { evidenciaDeRecorrencia, selecionarInsightsDespesas } from './selecionar-despesas'
import { MASCARA_TESTE, resumoFinanceiro } from './insights-fixture'

const ids = (s: { itens: Array<{ id: string }> }) => s.itens.map((i) => i.id)
const semMascara = (t: string) => t
const P = { ano: 2026, mes: 10 }

describe('Insights de Despesas', () => {
  it('mês completo: comparativo, concentração (com as 3 maiores), estabelecimento, maior despesa, sem finalidade', () => {
    const r = resumoFinanceiro({ saidasSemFinalidade: { quantidade: 3, valor: '960.00' } })
    const s = selecionarInsightsDespesas({ resumo: r, recorrencia: null, mascarar: semMascara })
    expect(ids(s)).toEqual(['despesas-alta', 'despesas-queda', 'despesas-concentracao', 'despesas-estabelecimento', 'despesas-maior', 'despesas-sem-finalidade'])
    expect(s.suspenso).toBeNull()
    const alta = s.itens[0]!
    expect(alta.numero?.texto).toBe('+ R$ 412,40')
    expect(alta.frase).toContain('+17%') // (2817,40 − 2405,00) / 2405,00
    const queda = s.itens[1]!
    expect(queda.numero?.texto).toBe('- R$ 370,00')
    const conc = s.itens[2]!
    expect(conc.numero?.texto).toBe('42%')
    expect(conc.frase).toContain('as 3 maiores categorias somam 88%') // (4250 + 2817,40 + 1240) = 8307,40 / 9457,40
    expect(conc.destino).toMatchObject({ tela: 'financeiro', categoriaFixada: 'Moradia' })
    expect(s.itens[4]!.destino).toEqual({ tela: 'movimentacoes', periodo: P, busca: 'ALUGUEL IMOBILIARIA LAR' })
    expect(s.itens[5]!.destino).toEqual({ tela: 'movimentacoes', periodo: P, sub: 'sem-finalidade' })
    // nenhum julgamento de valor
    expect(JSON.stringify(s)).not.toMatch(/melhor|pior|ruim|bom\b|anomalia|lucro|economia/i)
  })

  it('totais parciais (insights vazio): suspende o que depende do total e declara o motivo; fatos independentes continuam', () => {
    const r = resumoFinanceiro({
      insights: [],
      integridadePromocao: { estado: 'incompleta', itensProntosNaoPromovidos: 2, abrangencia: 'global' },
      saidasSemFinalidade: { quantidade: 1, valor: '10.00' }
    })
    const s = selecionarInsightsDespesas({ resumo: r, recorrencia: null, mascarar: semMascara })
    expect(s.suspenso).toMatch(/suspensos.*inclusão nos totais incompleta/)
    expect(ids(s)).toEqual(['despesas-sem-finalidade'])
  })

  it('mês sem cobertura: nenhum destaque (ausência não vira zero)', () => {
    const s = selecionarInsightsDespesas({ resumo: resumoFinanceiro({ temCobertura: false, insights: [] }), recorrencia: null, mascarar: semMascara })
    expect(s).toEqual({ itens: [], indisponiveis: [], suspenso: null })
  })

  it('comparativo indisponível: sem alta/queda e o motivo vai para a lista de indisponíveis', () => {
    const s = selecionarInsightsDespesas({ resumo: resumoFinanceiro({ comparativo: { disponivel: false, motivo: 'periodo_anterior_sem_cobertura', periodoAnterior: { ano: 2026, mes: 9 } } }), recorrencia: null, mascarar: semMascara })
    expect(ids(s)).not.toContain('despesas-alta')
    expect(s.indisponiveis.join(' ')).toMatch(/comparação/)
  })

  it('comparação parcial (Santander sem versão definida) é declarada no cartão', () => {
    const base = resumoFinanceiro()
    const r = resumoFinanceiro({ comparativo: { ...(base.comparativo as Extract<typeof base.comparativo, { disponivel: true }>), parcial: { motivos: ['vigencia-santander-nao-confirmada'] } } })
    const s = selecionarInsightsDespesas({ resumo: r, recorrencia: null, mascarar: semMascara })
    expect(s.itens[0]!.ressalva).toMatch(/parcial/i)
  })

  it('"Ocultar valores": nenhum valor monetário aparece em texto nenhum, e nada anima', () => {
    const r = resumoFinanceiro({ saidasSemFinalidade: { quantidade: 3, valor: '960.00' } })
    const s = selecionarInsightsDespesas({ resumo: r, recorrencia: { nomes: ['Escola Saber'], meses: [{ ano: 2026, mes: 8 }, { ano: 2026, mes: 9 }, P] }, mascarar: MASCARA_TESTE })
    const texto = JSON.stringify(s.itens.map((i) => [i.numero?.texto, i.frase, i.ressalva]))
    expect(texto).not.toContain('R$')
    expect(texto).not.toMatch(/\d{1,3}\.\d{3},\d{2}|\d+,\d{2}/)
    for (const i of s.itens) if (i.numero?.tipo === 'moeda' || i.numero?.tipo === 'delta') expect(i.numero.mascarado).toBe(true)
  })

  describe('recorrência: só evidência em meses distintos, sem inferir contrato', () => {
    const mes = (m: number, nomes: string[], extra: Parameters<typeof resumoFinanceiro>[0] = {}) => ({
      periodo: { ano: 2026, mes: m },
      resumo: resumoFinanceiro({ periodo: { ano: 2026, mes: m }, gastosPorEstabelecimento: { itens: nomes.map((nome) => ({ nome, quantidade: 1, valor: '10.00' })), outros: null }, ...extra })
    })

    it('exige o mesmo estabelecimento em TODOS os meses lidos', () => {
      const e = evidenciaDeRecorrencia([mes(8, ['A', 'B', 'C']), mes(9, ['A', 'C']), mes(10, ['C', 'A', 'D'])])
      expect(e?.nomes).toEqual(['C', 'A']) // ordem do mês atual
      expect(e?.meses.map((m) => m.mes)).toEqual([8, 9, 10])
    })

    it('menos de 3 meses, mês sem cobertura integral ou nenhum nome comum: sem evidência', () => {
      expect(evidenciaDeRecorrencia([mes(9, ['A']), mes(10, ['A'])])).toBeNull()
      expect(evidenciaDeRecorrencia([mes(8, ['A']), mes(9, ['A'], { insights: [] }), mes(10, ['A'])])).toBeNull()
      expect(evidenciaDeRecorrencia([mes(8, ['A']), mes(9, ['B']), mes(10, ['C'])])).toBeNull()
      expect(evidenciaDeRecorrencia([mes(8, ['Sem nome legível']), mes(9, ['Sem nome legível']), mes(10, ['Sem nome legível'])])).toBeNull()
    })

    it('o cartão não afirma contrato, assinatura nem valor fixo', () => {
      const s = selecionarInsightsDespesas({ resumo: resumoFinanceiro(), recorrencia: { nomes: ['Escola Saber'], meses: [{ ano: 2026, mes: 8 }, { ano: 2026, mes: 9 }, P] }, mascarar: semMascara })
      const c = s.itens.find((i) => i.id === 'despesas-recorrentes')!
      expect(c.frase).toContain('3 meses distintos (ago, set e out)')
      expect(c.ressalva).toMatch(/não indica contrato, assinatura nem valor fixo/)
    })
  })
})

