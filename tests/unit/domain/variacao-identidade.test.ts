import { describe, expect, it } from 'vitest'
import { ehExtensaoDaIdentidade, haNovaEvidencia, sugerirVariacoes, variacaoValidaParaDecisao, type ObservacaoContraparteNomeada } from '../../../app/domain/variacao-identidade.js'

const obs = (nome: string, extra: Partial<ObservacaoContraparteNomeada> = {}): ObservacaoContraparteNomeada => ({ nomeNormalizado: nome, direcao: 'enviado', origemTipo: 'lancamento-santander', mes: '2026-03', ...extra })
// nomes 100% sintéticos
const ID = 'maria das gracas'
const VARIACAO = 'maria das gracas souza lima p' // 25+ não é necessário; o corte do Santander é testado à parte
const VARIACAO_25 = 'maria das gracas souza lim'.slice(0, 25)

describe('variação de identidade — sugestão (nunca presume)', () => {
  it('nome mais completo que começa, em fronteira de palavra, pela identidade é SUGERIDO, com a evidência', () => {
    const r = sugerirVariacoes([obs(VARIACAO), obs(VARIACAO, { direcao: 'recebido', origemTipo: 'lancamento-banco-a', mes: '2026-04' }), obs(VARIACAO)], [ID], [])
    expect(r).toEqual([
      { nomeNormalizado: VARIACAO, identidadeRelacionada: ID, ocorrencias: 3, enviadas: 2, recebidas: 1, origens: ['lancamento-banco-a', 'lancamento-santander'], meses: ['2026-03', '2026-04'], possivelmenteCortado: false }
    ])
  })

  it('o nome cortado na largura do Santander (25) é marcado como possivelmente cortado', () => {
    expect(sugerirVariacoes([obs(VARIACAO_25)], [ID], [])[0]).toMatchObject({ nomeNormalizado: VARIACAO_25, possivelmenteCortado: true })
  })

  it.each([
    ['nome igual ao cadastrado (já reconhecido)', ID],
    ['só compartilha o primeiro nome', 'maria silva santos'],
    ['começa igual mas SEM fronteira de palavra', 'maria das gracasia souza'],
    ['terceiro de nome parecido', 'maria das dores souza'],
    ['contém dígitos (não é um nome)', 'maria das gracas souza 123'],
    ['extensão com palavras demais (texto, não nome)', 'maria das gracas a b c d e f g h']
  ])('NEGATIVO: %s não é sugerido', (_n, nome) => {
    expect(sugerirVariacoes([obs(nome)], [ID], [])).toEqual([])
  })

  it('identidade de uma palavra só ("maria") nunca gera sugestão: casaria com qualquer homônimo', () => {
    expect(sugerirVariacoes([obs('maria das gracas souza')], ['maria'], [])).toEqual([])
    expect(ehExtensaoDaIdentidade('maria das gracas souza', 'maria')).toBe(false)
  })

  it('já CONFIRMADA não volta como sugestão (já vale como identidade)', () => {
    expect(sugerirVariacoes([obs(VARIACAO)], [ID], [{ nomeNormalizado: VARIACAO, decisao: 'confirmada', ocorrenciasNaDecisao: 3 }])).toEqual([])
  })

  it('REJEITADA não volta com a mesma evidência; volta só com NOVA evidência (o dobro das ocorrências)', () => {
    const rejeitada = [{ nomeNormalizado: VARIACAO, decisao: 'rejeitada' as const, ocorrenciasNaDecisao: 3 }]
    expect(sugerirVariacoes([obs(VARIACAO), obs(VARIACAO), obs(VARIACAO)], [ID], rejeitada)).toEqual([])
    expect(sugerirVariacoes(Array.from({ length: 5 }, () => obs(VARIACAO)), [ID], rejeitada)).toEqual([])
    expect(sugerirVariacoes(Array.from({ length: 6 }, () => obs(VARIACAO)), [ID], rejeitada)).toHaveLength(1)
    expect(haNovaEvidencia(1, 1)).toBe(false)
    expect(haNovaEvidencia(2, 1)).toBe(true)
  })

  it('com duas identidades, relaciona à mais específica; ordena pelo que tem mais evidência', () => {
    const r = sugerirVariacoes([obs('maria das gracas souza'), obs('maria das gracas souza'), obs('maria das gracas souza lima'), obs('maria das gracas souza lima')], [ID, 'maria das gracas souza'], [])
    expect(r.map((s) => [s.nomeNormalizado, s.identidadeRelacionada])).toEqual([['maria das gracas souza lima', 'maria das gracas souza']])
  })

  it('só valida para decisão uma variação REAL de identidade cadastrada (nunca texto arbitrário da interface)', () => {
    expect(variacaoValidaParaDecisao('MARIA DAS GRACAS SOUZA', [ID])).toBe(true)
    expect(variacaoValidaParaDecisao('OUTRA PESSOA QUALQUER', [ID])).toBe(false)
    expect(variacaoValidaParaDecisao('maria das gracas', [ID])).toBe(false)
    expect(variacaoValidaParaDecisao('maria das gracas souza', [])).toBe(false)
  })
})
