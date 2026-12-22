import { describe, expect, it } from 'vitest'
import {
  bloqueiaPorConflitoComprovado,
  chaveCasaNoTexto,
  encontrarCorrespondenciaSeletiva,
  motivosDeRevisaoPersistida,
  type RegraCandidata,
  type RegraEmRevisaoCandidata
} from '../../../app/domain/correspondencia-seletiva.js'

const ativa = (id: number, chave: string, categoria: string, subcategoria: string, sentido?: 'entrada' | 'saida'): RegraCandidata => ({ id, chaveNormalizada: chave, categoria, subcategoria, versao: 1, sentido })
const revisao = (id: number, chave: string, categoria: string, subcategoria: string, motivos: RegraEmRevisaoCandidata['motivos'], sentido?: 'entrada' | 'saida'): RegraEmRevisaoCandidata => ({ id, chaveNormalizada: chave, categoria, subcategoria, motivos, sentido })

describe('chave curta só casa como palavra inteira', () => {
  it('até 4 caracteres exige fronteira; mais que isso é substring', () => {
    expect(chaveCasaNoTexto('uber* trip help', 'uber')).toBe(true)
    expect(chaveCasaNoTexto('compra uber', 'uber')).toBe(true)
    expect(chaveCasaNoTexto('posto uberaba centro', 'uber')).toBe(false)
    expect(chaveCasaNoTexto('mp*lucaspark', 'park')).toBe(false)
    expect(chaveCasaNoTexto('estacionamento park sul', 'park')).toBe(true)
    expect(chaveCasaNoTexto('loja zeta centro', 'zeta')).toBe(true)
    expect(chaveCasaNoTexto('lojazetacentro', 'zeta')).toBe(false)
    expect(chaveCasaNoTexto('farmaciaso saude', 'farmacia')).toBe(true)
    expect(chaveCasaNoTexto('qualquer', '')).toBe(false)
  })

  it('caracteres especiais da chave curta não quebram a expressão', () => {
    expect(chaveCasaNoTexto('a.b loja', 'a.b')).toBe(true)
    expect(chaveCasaNoTexto('axb loja', 'a.b')).toBe(false)
    expect(chaveCasaNoTexto('x (y) z', '(y)')).toBe(true)
  })
})

describe('correspondência seletiva — sentido da regra (estorno × compra parcelada)', () => {
  const estorno = ativa(1, 'loja sintetica', 'Receitas', 'Restituições', 'entrada')
  const compra = ativa(2, 'loja sintetica', 'Casa', 'Manutenção', 'saida')

  it('cada sentido recebe a regra do seu sentido, sem conflito', () => {
    expect(encontrarCorrespondenciaSeletiva('LOJA SINTETICA', 'saida', [estorno, compra])).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Casa', regraId: 2 })
    expect(encontrarCorrespondenciaSeletiva('LOJA SINTETICA', 'entrada', [estorno, compra])).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Receitas', regraId: 1 })
  })

  it('só a regra de estorno existe: não vale numa saída', () => {
    expect(encontrarCorrespondenciaSeletiva('LOJA SINTETICA', 'saida', [estorno])).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('regra sem sentido vale nos dois; sentido desconhecido da transação aceita qualquer regra', () => {
    const geral = ativa(3, 'loja sintetica', 'Casa', 'Manutenção')
    expect(encontrarCorrespondenciaSeletiva('LOJA SINTETICA', 'entrada', [geral]).tipo).toBe('correspondencia_unica')
    expect(encontrarCorrespondenciaSeletiva('LOJA SINTETICA', 'saida', [geral]).tipo).toBe('correspondencia_unica')
    expect(encontrarCorrespondenciaSeletiva('LOJA SINTETICA', null, [estorno]).tipo).toBe('correspondencia_unica')
  })
})

describe('correspondência seletiva — específica prevalece sobre genérica', () => {
  const uber = ativa(1, 'uber', 'Transporte', 'Táxi')
  const eats = ativa(2, 'uber eats', 'Alimentação', 'Restaurante')

  it('chave mais longa que CONTÉM a outra vence', () => {
    expect(encontrarCorrespondenciaSeletiva('UBER EATS SP', 'saida', [uber, eats])).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Alimentação', regraId: 2 })
    expect(encontrarCorrespondenciaSeletiva('UBER* TRIP', 'saida', [uber, eats])).toMatchObject({ categoria: 'Transporte', regraId: 1 })
  })

  it('em texto de TRANSFERÊNCIA a mais longa NÃO prevalece (mesma pessoa, finalidades diferentes): continua conflito', () => {
    const nome = ativa(1, 'nome sintetico', 'Pagamento de Cartões', 'Pagamento de Cartões')
    const completo = ativa(2, 'pix recebido nome sintetico', 'Receitas', 'Cotas')
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO NOME SINTETICO', 'entrada', [nome, completo], [], { especificaPrevalece: false })).toMatchObject({ tipo: 'conflito', motivo: 'ativas_divergentes' })
    // o padrão (merchant) segue valendo: a mais específica vence
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO NOME SINTETICO', 'entrada', [nome, completo])).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Receitas', regraId: 2 })
    // regras do MESMO alvo continuam únicas mesmo sem a regra de especificidade
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO NOME SINTETICO', 'entrada', [nome, ativa(3, 'pix recebido nome sintetico', 'Pagamento de Cartões', 'Pagamento de Cartões')], [], { especificaPrevalece: false }).tipo).toBe('correspondencia_unica')
  })

  it('chaves que não se contêm e têm alvos diferentes continuam sendo conflito', () => {
    const r = encontrarCorrespondenciaSeletiva('LOJA ALFA E LOJA BETA', 'saida', [ativa(1, 'loja alfa', 'A', 'a'), ativa(2, 'loja beta', 'B', 'b')])
    expect(r).toMatchObject({ tipo: 'conflito', motivo: 'ativas_divergentes' })
    if (r.tipo === 'conflito') expect(r.candidatos.map((c) => c.regraId).sort()).toEqual([1, 2])
  })

  it('a mais longa não contém uma das outras → conflito (nunca decide por tamanho sozinho)', () => {
    const r = encontrarCorrespondenciaSeletiva('ALFA BETA GAMA', 'saida', [ativa(1, 'alfa beta', 'A', 'a'), ativa(2, 'beta gama', 'B', 'b'), ativa(3, 'alfa', 'A', 'a')])
    expect(r.tipo).toBe('conflito')
  })

  it('várias regras do MESMO alvo: única, registrando a mais específica', () => {
    const r = encontrarCorrespondenciaSeletiva('IFOOD UBER EATS', 'saida', [ativa(1, 'ifood', 'Alimentação', 'Restaurante'), eats])
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Alimentação', regraId: 2 })
  })
})

describe('correspondência seletiva — bloqueio seletivo por conflito comprovado', () => {
  const escolhida = ativa(1, 'nome sintetico', 'Despesas das Meninas', 'Mesada')
  const maisEspecificaDivergente = revisao(9, 'pix enviado nome sintetico', 'Despesas das Meninas', 'Roupas', ['alvos_divergentes'])

  it('revisão por divergência, igualmente específica ou mais, com alvo na taxonomia → BLOQUEIA', () => {
    const r = encontrarCorrespondenciaSeletiva('PIX ENVIADO NOME SINTETICO', 'saida', [escolhida], [maisEspecificaDivergente])
    expect(r).toMatchObject({ tipo: 'conflito', motivo: 'revisao_bloqueia' })
    if (r.tipo === 'conflito') expect(r.candidatos.map((c) => c.regraId)).toEqual([1, 9])
  })

  it('"Analisar" (placeholder) do usuário BLOQUEIA, inclusive com a mesma chave', () => {
    const r = encontrarCorrespondenciaSeletiva('OBRA SINTETICA', 'saida', [ativa(1, 'obra sintetica', 'Casa', 'Manutenção')], [revisao(8, 'obra sintetica', 'Investimento', 'Analisar', ['placeholder'])])
    expect(r).toMatchObject({ tipo: 'conflito', motivo: 'revisao_bloqueia' })
    const concorrente = encontrarCorrespondenciaSeletiva('OBRA SINTETICA LTDA', 'saida', [ativa(1, 'obra sintetica ltda', 'Casa', 'Manutenção')], [revisao(8, 'obra sintetica', 'Investimento', 'Analisar', ['placeholder_concorrente'])])
    expect(concorrente.tipo).toBe('correspondencia_unica') // a revisão é MENOS específica (contida na escolhida)
  })

  it('NÃO bloqueia: palavra genérica, revisão comprovada, alvo fora da taxonomia, equivalência ambígua, mesmo alvo, menos específica, outro sentido', () => {
    const texto = 'PIX ENVIADO NOME SINTETICO'
    const naoBloqueiam: RegraEmRevisaoCandidata[] = [
      revisao(2, 'pix enviado nome sintetico', 'X', 'x', ['alvos_divergentes', 'palavra_generica']),
      revisao(3, 'pix enviado nome sintetico', 'X', 'x', ['alvos_divergentes', 'revisao_comprovada']),
      revisao(4, 'pix enviado nome sintetico', 'X', 'x', ['alvos_divergentes', 'alvo_fora_da_taxonomia']),
      revisao(5, 'pix enviado nome sintetico', 'X', 'x', ['equivalencia_ambigua']),
      revisao(6, 'pix enviado nome sintetico', 'Despesas das Meninas', 'Mesada', ['alvos_divergentes']),
      revisao(7, 'nome', 'X', 'x', ['alvos_divergentes']),
      revisao(8, 'pix enviado nome sintetico', 'X', 'x', ['alvos_divergentes'], 'entrada')
    ]
    for (const r of naoBloqueiam) expect(encontrarCorrespondenciaSeletiva(texto, 'saida', [escolhida], [r]).tipo, `revisão #${r.id}`).toBe('correspondencia_unica')
    expect(bloqueiaPorConflitoComprovado(naoBloqueiam[0]!, escolhida)).toBe(false)
  })

  it('SUPORTE INSUFICIENTE (uma compra isolada do histórico) não bloqueia nem substitui a regra explícita mais geral do mesmo comerciante', () => {
    const geral = ativa(1, 'comerciante', 'Despesas das Meninas', 'Roupas')
    const isolada = revisao(9, 'comerciante *vendedor x', 'Investimento', 'Cotas', ['suporte_insuficiente'])
    const r = encontrarCorrespondenciaSeletiva('COMERCIANTE *VENDEDOR X 01/04', 'saida', [geral], [isolada])
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Despesas das Meninas', subcategoria: 'Roupas', regraId: 1 })
    expect(bloqueiaPorConflitoComprovado(isolada, geral)).toBe(false)
    // sozinha (sem regra geral) ela não decide: fica sem correspondência (pendente para decisão)
    expect(encontrarCorrespondenciaSeletiva('COMERCIANTE *VENDEDOR X 01/04', 'saida', [], [isolada]).tipo).toBe('sem_correspondencia')
    // mas uma divergência COMPROVADA continua bloqueando mesmo que a revisão também tenha pouco suporte
    expect(bloqueiaPorConflitoComprovado(revisao(10, 'comerciante', 'Casa', 'Obra', ['alvos_divergentes', 'suporte_insuficiente']), geral)).toBe(true)
  })

  it('revisão que não casa com o texto nunca bloqueia', () => {
    expect(encontrarCorrespondenciaSeletiva('NOME SINTETICO', 'saida', [escolhida], [revisao(9, 'outra loja', 'X', 'x', ['alvos_divergentes'])]).tipo).toBe('correspondencia_unica')
  })
})

describe('motivos de revisão persistidos (vocabulário da base de conhecimento)', () => {
  const nenhuma = new Set<string>()
  it('mapeia o motivo gravado por reconciliarRegras', () => {
    expect(motivosDeRevisaoPersistida('placeholder', 'obra x', nenhuma)).toEqual(['placeholder'])
    expect(motivosDeRevisaoPersistida('categoria_fora_do_plano', 'loja x', nenhuma)).toEqual(['alvo_fora_da_taxonomia'])
    expect(motivosDeRevisaoPersistida('subcategoria_fora_do_plano', 'loja x', nenhuma)).toEqual(['alvo_fora_da_taxonomia'])
    expect(motivosDeRevisaoPersistida('keyword_conflitante', 'loja x', nenhuma)).toEqual(['alvos_divergentes'])
    expect(motivosDeRevisaoPersistida('contraparte_divergente', 'loja x', nenhuma)).toEqual(['alvos_divergentes'])
    expect(motivosDeRevisaoPersistida(null, 'loja x', nenhuma)).toEqual([])
  })

  it('acrescenta palavra genérica e revisão comprovada, também para regras ativas', () => {
    expect(motivosDeRevisaoPersistida(null, 'pagamento de boleto', nenhuma)).toEqual(['palavra_generica'])
    expect(motivosDeRevisaoPersistida(null, '99', nenhuma)).toEqual(['palavra_generica'])
    expect(motivosDeRevisaoPersistida('keyword_conflitante', 'boleto', nenhuma)).toEqual(['alvos_divergentes', 'palavra_generica'])
    expect(motivosDeRevisaoPersistida(null, 'azul', new Set(['azul']))).toEqual(['revisao_comprovada'])
  })
})

describe('correspondência seletiva — conflito não é encoberto pela apresentação genérica; intermediário não veta regra explícita', () => {
  const escolhida = ativa(1, 'nome sintetico', 'Despesas Diversas', 'Doação')
  const bloqueadora = revisao(9, 'nome sintetico', 'Investimento', 'Outro', ['alvos_divergentes'])
  const apresentacaoEnviados: RegraCandidata = { ...ativa(50, 'apresentacao pix e ted enviados', 'Pagamentos e Transferências', 'PIX e TED Enviados', 'saida'), apresentacaoPixTed: true }

  it('PIX em conflito comprovado continua conflito: a categoria de apresentação NÃO o substitui (nem rebaixa a classificação anterior)', () => {
    const r = encontrarCorrespondenciaSeletiva('PIX ENVIADO NOME SINTETICO', 'saida', [escolhida, apresentacaoEnviados], [bloqueadora], { especificaPrevalece: false })
    expect(r).toMatchObject({ tipo: 'conflito', motivo: 'revisao_bloqueia' })
  })

  it('PIX sem nenhuma regra do usuário continua recebendo a apresentação (último recurso preservado)', () => {
    const r = encontrarCorrespondenciaSeletiva('PIX ENVIADO OUTRA PESSOA', 'saida', [escolhida, apresentacaoEnviados], [bloqueadora], { especificaPrevalece: false })
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Pagamentos e Transferências', subcategoria: 'PIX e TED Enviados' })
  })

  it('histórico de INTERMEDIÁRIO em revisão não bloqueia a regra explícita, mas divergência comprovada sem intermediário continua bloqueando', () => {
    const explicita = ativa(1, 'plataforma sintetica', 'Despesas das Meninas', 'Roupas')
    expect(bloqueiaPorConflitoComprovado(revisao(10, 'plataforma sintetica', 'Alimentação', 'Lanche', ['alvos_divergentes', 'intermediario']), explicita)).toBe(false)
    expect(bloqueiaPorConflitoComprovado(revisao(11, 'plataforma sintetica', 'Alimentação', 'Lanche', ['alvos_divergentes']), explicita)).toBe(true)
  })
})
