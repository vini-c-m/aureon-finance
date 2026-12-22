import { describe, expect, it } from 'vitest'
import type { MinhaRentabilidadeIpc, ResultadoRealizadoMensalIpc } from '../../../application/ipc-contract'
import { selecionarInsightsPatrimonio } from './selecionar-patrimonio'
import { evolucaoAtivos, resumoCarteira } from './insights-fixture'

const ids = (s: { itens: Array<{ id: string }> }) => s.itens.map((i) => i.id)
const semMascara = (t: string) => t
const P = { ano: 2026, mes: 10 }

describe('Insights de Patrimônio', () => {
  const base = { periodo: P, titular: null as string | null, resumo: resumoCarteira(), evolucao: null, rentabilidade: null, rendas: null, realizado: null, mascarar: semMascara }

  it('composição da fonte Ativos: maior classe (identificada), maior posição, sem classe; percentuais "dentro da fonte"', () => {
    const s = selecionarInsightsPatrimonio(base)
    expect(ids(s)).toEqual(['patrimonio-maior-classe', 'patrimonio-maior-ativo', 'patrimonio-sem-classe'])
    expect(s.itens[0]!.numero?.texto).toBe('60,0%')
    expect(s.itens[0]!.frase).toContain('Renda Fixa')
    expect(s.itens[0]!.ressalva).toBe('Percentual dentro da fonte Ativos.')
    expect(s.itens[1]!.frase).toContain('Ação Teste')
    expect(s.itens[2]!).toMatchObject({ tom: 'atencao', numero: { texto: '3' }, destino: { tela: 'patrimonio', gaveta: 'semclass' } })
  })

  it('posição vendida (percentual negativo) nunca é a "maior"; classe pequena diante de muito sem classe vem com a ressalva', () => {
    const r = resumoCarteira()
    r.fontes[0] = {
      ...r.fontes[0]!,
      composicaoPorCategoria: [
        { categoria: 'Opções', subcategoria: null, valor: '-500.00', quantidade: 1, percentualDentroDaFonte: -0.5 },
        { categoria: 'Renda Fixa', subcategoria: null, valor: '5000.00', quantidade: 2, percentualDentroDaFonte: 5 },
        { categoria: null, subcategoria: null, valor: '95000.00', quantidade: 20, percentualDentroDaFonte: 95 }
      ],
      composicaoPorAtivo: [{ id: 1, ativo: 'Vendida', codigoAtivo: null, categoria: null, subcategoria: null, valor: '-500.00', percentualDentroDaFonte: -0.5 }]
    }
    const s = selecionarInsightsPatrimonio({ ...base, resumo: r })
    const c = s.itens.find((i) => i.id === 'patrimonio-maior-classe')!
    expect(c.rotulo).toBe('Maior classe identificada')
    expect(c.frase).toContain('Renda Fixa')
    expect(c.ressalva).toMatch(/A maior parte ainda não tem classe identificada/)
    expect(ids(s)).not.toContain('patrimonio-maior-ativo') // só havia posição negativa
  })

  it('fonte com ambiguidade temporal, snapshot repetido ou sobreposição: nenhuma composição; total indisponível → suspensão declarada', () => {
    const r = resumoCarteira()
    r.fontes[0] = { ...r.fontes[0]!, ambiguidadeTemporal: true }
    const s = selecionarInsightsPatrimonio({ ...base, resumo: { ...r, patrimonioTotal: { disponivel: false, motivo: 'multiplos_snapshots_ativos_sem_data' } } })
    expect(s.itens).toEqual([])
    expect(s.suspenso).toMatch(/mais de um documento Ativos sem data/)
  })

  it('crescimento ≠ rentabilidade: crescimento do ano é do SALDO e a ressalva diz isso; sem dezembro anterior → indisponível', () => {
    const anos = [{ ano: 2025, encerramento: 'fechado' as const, patrimonioEncerramento: '900.00', ultimoMesComPosicao: 12, mesesComPosicao: 12, crescimento: { valor: '90.00', percentual: 11.1 }, semCrescimento: null }]
    const ev = evolucaoAtivos([], [{ fonte: 'Ativos', anos }])
    const s = selecionarInsightsPatrimonio({ ...base, resumo: null, evolucao: ev })
    const c = s.itens.find((i) => i.id === 'patrimonio-crescimento-ano')!
    expect(c.rotulo).toBe('Crescimento em 2025')
    expect(c.ressalva).toMatch(/não rentabilidade/)
    const sem = selecionarInsightsPatrimonio({ ...base, resumo: null, evolucao: evolucaoAtivos([], []) })
    expect(sem.indisponiveis.join(' ')).toMatch(/sem dezembro anterior fechado/)
  })

  const rentabilidade = (mes: Record<string, unknown>, parcial = false): MinhaRentabilidadeIpc =>
    ({ estado: 'disponivel', escopo: 'fundos-btg', foraDoEscopo: [], contas: [{ origemId: 'o1', contaMascarada: '••1234', meses: [mes] }], ...(parcial ? { coberturaBtg: { estado: 'parcial', contasSuspensas: ['x'] } } : {}) }) as unknown as MinhaRentabilidadeIpc

  it('rentabilidade só dos Fundos BTG calculada com prova; indisponível mostra o motivo pronto; BTG parcial é declarado', () => {
    const calc = { competencia: '2026-10', estado: 'calculada', percentual: 0.88, saldoInicial: null, saldoFinal: null, ganho: null, fundos: [], motivos: [], acumuladoNoAno: { desde: 'set/26', ate: 'out/26', meses: 2, percentual: 1.66, inicioEmJaneiro: false } }
    const s = selecionarInsightsPatrimonio({ ...base, resumo: null, rentabilidade: rentabilidade(calc, true) })
    const c = s.itens.find((i) => i.id === 'patrimonio-rentabilidade-1')!
    expect(c.numero?.texto).toBe('+0,88%')
    expect(c.frase).toContain('Acumulado desde set/26: 1,66%')
    expect(c.ressalva).toMatch(/Só Fundos BTG/)
    expect(c.ressalva).toMatch(/não começa em janeiro/)
    expect(c.ressalva).toMatch(/Cobertura BTG parcial/)
    const indisp = { competencia: '2026-10', estado: 'indisponivel', percentual: null, saldoInicial: null, saldoFinal: null, ganho: null, fundos: [], motivos: [{ motivo: 'aporte', quantidade: 1, mensagem: 'Houve aporte no mês: sem prova, a rentabilidade não é calculada.' }], acumuladoNoAno: null }
    const i = selecionarInsightsPatrimonio({ ...base, resumo: null, rentabilidade: rentabilidade(indisp) })
    expect(ids(i)).toEqual([])
    expect(i.indisponiveis.join(' ')).toMatch(/Houve aporte/)
  })

  it('visão por titular: só a composição daquela visão; BTG (proventos, rentabilidade, resultado) fica de fora com o motivo', () => {
    const s = selecionarInsightsPatrimonio({ ...base, titular: 'Titular A', rentabilidade: rentabilidade({ competencia: '2026-10', estado: 'calculada', percentual: 1, motivos: [], fundos: [], acumuladoNoAno: null }) })
    expect(ids(s).every((id) => id.startsWith('patrimonio-maior') || id === 'patrimonio-sem-classe')).toBe(true)
    expect(s.indisponiveis.join(' ')).toMatch(/BTG não comprova titular/)
  })

  it('resultado realizado: separado dos proventos; sem operações no mês é indisponível; sem planilha vigente nem aparece', () => {
    const real = (n: number): ResultadoRealizadoMensalIpc => ({ vigente: true, periodo: P, resultadoLiquido: '640.00', ganhosRealizados: '900.00', perdasRealizadas: '260.00', quantidadeOperacoesGanho: 2, quantidadeOperacoesPerda: 1, quantidadeOperacoesZero: 0, quantidadeTotalOperacoes: n, distribuicaoPorTipo: [], operacoes: [] })
    const c = selecionarInsightsPatrimonio({ ...base, resumo: null, realizado: real(3) }).itens[0]!
    expect(c.numero?.texto).toBe('+ R$ 640,00')
    expect(c.ressalva).toMatch(/nunca somado aos proventos/)
    expect(selecionarInsightsPatrimonio({ ...base, resumo: null, realizado: real(0) }).indisponiveis.join(' ')).toMatch(/nenhuma operação encerrada/)
    expect(selecionarInsightsPatrimonio({ ...base, resumo: null, realizado: { vigente: false } })).toEqual({ itens: [], indisponiveis: expect.any(Array), suspenso: null })
  })

  it('sem dado nenhum: nada (a faixa some, sem zeros)', () => {
    expect(selecionarInsightsPatrimonio({ ...base, resumo: null }).itens).toEqual([])
  })
})
