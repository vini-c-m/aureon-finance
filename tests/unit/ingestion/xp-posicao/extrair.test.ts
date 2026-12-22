import { describe, expect, it } from 'vitest'
import { extrairPosicaoXp } from '../../../../app/ingestion/xp-posicao/extrair.js'
import { construirXpPosicaoSintetico } from './fixtures.js'

/**
 * Saneamento pós-Fase 4: evidência real (titular B Fev-2026) mostrou um bloco de
 * classe ("Tesouro Direto") com layout de colunas diferente do de Fundos de
 * Investimentos (sem Rentabilidade Líquida/Bruta — colunas substituídas por
 * Total aplicado/Qtd./Disponível/Vencimento), fazendo `paraNumeroPercentual`
 * falhar contra "R$ 0,00" (um valor monetário genuíno de outra coluna, nunca
 * um percentual ausente/zero). Correção: cada bloco valida seu próprio
 * cabeçalho de colunas contra o schema conhecido antes de ser interpretado —
 * bloco com cabeçalho diferente é preservado em `blocosIgnorados`, nunca
 * forçado no schema de Fundos, nunca derruba o restante do documento.
 */
describe('extrairPosicaoXp — reconhecimento de bloco por cabeçalho de colunas', () => {
  it('bloco de Fundos de Investimentos (schema conhecido) extrai normalmente, blocosIgnorados vazio', async () => {
    const bytes = await construirXpPosicaoSintetico()
    const resultado = await extrairPosicaoXp(bytes)
    expect(resultado.registros).toHaveLength(1)
    expect(resultado.registros[0]).toMatchObject({ classeAtivo: 'Alternativos', percentualAlocacao: 100 })
    expect(resultado.blocosIgnorados).toEqual([])
  })

  it('bloco Tesouro Direto (layout próprio: Total aplicado/Qtd./Disponível/Vencimento) é extraído com posição e % de alocação; rentabilidade/valor líquido/custo ficam null, nunca zero', async () => {
    const bytes = await construirXpPosicaoSintetico({ incluirBlocoNaoSuportado: true })
    const resultado = await extrairPosicaoXp(bytes)

    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros[0]!.classeAtivo).toBe('Alternativos')
    expect(resultado.registros[1]).toMatchObject({
      classeAtivo: 'Pós-Fixado',
      nomeAtivo: 'LFT mar/2028',
      valorPosicao: 14400.42,
      percentualAlocacao: 22,
      rentabilidadeLiquida: null,
      rentabilidadeBruta: null,
      valorAplicado: null,
      valorLiquido: null
    })
    expect(resultado.blocosIgnorados).toEqual([])
  })

  it('documento só com bloco Tesouro: a posição do Tesouro é extraída sozinha', async () => {
    const bytes = await construirXpPosicaoSintetico({ omitirBlocoFundo: true, incluirBlocoNaoSuportado: true })
    const resultado = await extrairPosicaoXp(bytes)
    expect(resultado.registros.map((r) => r.nomeAtivo)).toEqual(['LFT mar/2028'])
    expect(resultado.blocosIgnorados).toEqual([])
  })

  it('bloco com cabeçalho de colunas DESCONHECIDO nunca quebra a extração nem é forçado em nenhum schema — vai para blocosIgnorados sem registros', async () => {
    const bytes = await construirXpPosicaoSintetico({ incluirBlocoDesconhecido: true })
    const resultado = await extrairPosicaoXp(bytes)
    expect(resultado.registros).toHaveLength(1)
    expect(resultado.registros.some((r) => r.nomeAtivo === 'ATIVO DESCONHECIDO')).toBe(false)
    expect(resultado.blocosIgnorados).toHaveLength(1)
    expect(resultado.blocosIgnorados[0]).toMatchObject({ classeAtivo: 'Classe Sintetica' })
    expect(resultado.blocosIgnorados[0]!.motivo).toContain('Coluna Estranha')
  })

  it('determinístico: duas execuções produzem exatamente o mesmo resultado', async () => {
    const bytes = await construirXpPosicaoSintetico({ incluirBlocoNaoSuportado: true, incluirBlocoDesconhecido: true })
    const a = await extrairPosicaoXp(bytes)
    const b = await extrairPosicaoXp(bytes)
    expect(a).toEqual(b)
  })
})
