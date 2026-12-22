import { describe, expect, it } from 'vitest'
import { avaliarFinalidadeNaoIdentificada, ehPixTedMaterial, LIMIAR_MATERIALIDADE_CENTAVOS, resumirPixTedMateriais, VERSAO_POLITICA_FINALIDADE } from '../../../app/domain/finalidade-nao-identificada.js'
import { ALVO_NATUREZA_SEM_DESTINO, alertaNatureza, alertaValor, lerPropriedadesDeAlertas } from '../../../app/domain/decisoes-aprovadas.js'
import { montarBaseConhecimento } from '../../../app/domain/base-conhecimento.js'
import { montarGrupos, resumirMeta, type LinhaParaGrupo } from '../../../app/domain/revisao-lote-classificacao.js'
import { destinoNaDistribuicao } from '../../../app/domain/fluxo-financeiro.js'
import { encontrarCorrespondenciaSeletiva, type RegraCandidata } from '../../../app/domain/correspondencia-seletiva.js'

/** Estado "Finalidade não identificada": política de materialidade, precedência, agrupamento e distribuição. Dados 100% sintéticos. */

const base = {
  origemTipo: 'lancamento-banco-a',
  centavos: -15000,
  texto: 'PIX ENVIADO PESSOA SINTETICA',
  categoria: null as string | null,
  tipoEconomico: null as string | null,
  origemClassificacao: null as 'manual' | 'regra' | null,
  soPeloTipo: false
}

describe('avaliarFinalidadeNaoIdentificada', () => {
  it('política v1: R$ 5.000,00 é o limiar — igual ou acima segue como pendência obrigatória, abaixo é sem finalidade', () => {
    expect(LIMIAR_MATERIALIDADE_CENTAVOS).toBe(500_000)
    expect(VERSAO_POLITICA_FINALIDADE).toBe(1)
    expect(avaliarFinalidadeNaoIdentificada({ ...base, centavos: -499_999 })).toEqual({ estado: 'sem-finalidade', direcao: 'saida', valorCentavos: 499_999 })
    expect(avaliarFinalidadeNaoIdentificada({ ...base, centavos: -500_000 })).toEqual({ estado: 'pendencia-obrigatoria', direcao: 'saida', valorCentavos: 500_000 })
    expect(avaliarFinalidadeNaoIdentificada({ ...base, centavos: 500_000, texto: 'PIX RECEBIDO PESSOA SINTETICA' })).toMatchObject({ estado: 'pendencia-obrigatoria', direcao: 'entrada' })
    expect(avaliarFinalidadeNaoIdentificada({ ...base, centavos: 123_45, texto: 'TED RECEBIDA PESSOA SINTETICA' })).toMatchObject({ estado: 'sem-finalidade', direcao: 'entrada' })
  })

  it('a categoria de apresentação do tipo de movimentação não é finalidade; categoria legítima, natureza e decisão manual têm precedência', () => {
    expect(avaliarFinalidadeNaoIdentificada({ ...base, categoria: 'Pagamentos e Transferências', soPeloTipo: true })).toMatchObject({ estado: 'sem-finalidade' })
    expect(avaliarFinalidadeNaoIdentificada({ ...base, categoria: 'Presentes', origemClassificacao: 'regra' })).toEqual({ estado: 'nao-aplicavel' })
    for (const natureza of ['TransferenciaInterna', 'Estorno', 'PagamentoFatura', 'AporteInvestimento', 'ResgateInvestimento']) {
      expect(avaliarFinalidadeNaoIdentificada({ ...base, tipoEconomico: natureza })).toEqual({ estado: 'nao-aplicavel' })
    }
    expect(avaliarFinalidadeNaoIdentificada({ ...base, origemClassificacao: 'manual' })).toEqual({ estado: 'nao-aplicavel' })
  })

  it('só PIX/TED com direção conhecida; compra de cartão, boleto e crédito de conta-salário ficam de fora', () => {
    expect(avaliarFinalidadeNaoIdentificada({ ...base, texto: 'COMPRA CARTAO LANCHE' })).toEqual({ estado: 'nao-aplicavel' })
    expect(avaliarFinalidadeNaoIdentificada({ ...base, texto: 'PAGAMENTO DE BOLETO ALGUEM' })).toEqual({ estado: 'nao-aplicavel' })
    expect(avaliarFinalidadeNaoIdentificada({ ...base, texto: 'TED CONTA SALARIO EMPRESA', centavos: 500_00 })).toEqual({ estado: 'nao-aplicavel' })
    expect(avaliarFinalidadeNaoIdentificada({ ...base, centavos: 0 })).toEqual({ estado: 'nao-aplicavel' })
  })
})

describe('grupos e metas', () => {
  const linha = (id: number, o: Partial<LinhaParaGrupo> = {}): LinhaParaGrupo => ({
    id,
    origemTipo: 'lancamento-banco-a',
    dataBruta: `2026-03-0${id}`,
    centavos: -10000,
    texto: 'PIX ENVIADO PESSOA SINTETICA',
    categoria: null,
    subcategoria: null,
    tipoEconomico: null,
    origemClassificacao: null,
    versaoClassificacao: 0,
    ...o
  })

  it('o mesmo nome em escopos distintos gera grupos e refs distintos; sem finalidade não entra nas pendências obrigatórias', () => {
    const linhas = [linha(1, { semFinalidade: true }), linha(2, { semFinalidade: true }), linha(3, { centavos: -600_000 })]
    const obrigatorias = montarGrupos(linhas)
    const semFinalidade = montarGrupos(linhas, 'sem-finalidade')
    expect(obrigatorias).toHaveLength(1)
    expect(obrigatorias[0]!.membros.map((m) => m.id)).toEqual([3])
    expect(semFinalidade).toHaveLength(1)
    expect(semFinalidade[0]!.membros.map((m) => m.id)).toEqual([1, 2])
    expect(semFinalidade[0]!.escopo).toBe('sem-finalidade')
    expect(semFinalidade[0]!.ref).not.toBe(obrigatorias[0]!.ref)
  })

  it('o resumo separa as obrigatórias dos sem finalidade, que nunca contam como resolvidas', () => {
    const linhas = [linha(1, { semFinalidade: true }), linha(2, { semFinalidade: true }), linha(3, { centavos: -600_000 }), linha(4, { categoria: 'Comida', subcategoria: 'Lanche', texto: 'COMPRA LANCHE' })]
    const r = resumirMeta(linhas, montarGrupos(linhas))
    expect(r).toMatchObject({ total: 4, resolvidas: 1, semFinalidade: 2, pendentes: 1, foraDeGrupo: 0 })
  })
})

describe('distribuição de despesas', () => {
  it('PIX/TED sem finalidade nunca é despesa de consumo (a categoria de apresentação não entra), mas excluído do fluxo continua "outras"', () => {
    const saida = { tipo: 'saida' } as const
    expect(destinoNaDistribuicao(saida, null, 'Pagamentos e Transferências')).toEqual({ grupo: 'categoria', categoria: 'Pagamentos e Transferências' })
    expect(destinoNaDistribuicao(saida, null, 'Pagamentos e Transferências', true)).toEqual({ grupo: 'nenhum' })
    expect(destinoNaDistribuicao({ tipo: 'excluido', motivo: 'TransferenciaInterna' }, 'TransferenciaInterna', null, true)).toEqual({ grupo: 'outras', tipoEconomico: 'TransferenciaInterna' })
  })
})

describe('transferência entre contas próprias aprovada', () => {
  const taxonomia = [{ categoria: 'Comida', subcategoria: 'Lanche' }]
  const fontes = (decisoes: NonNullable<Parameters<typeof montarBaseConhecimento>[0]['despesas']['decisoesAprovadas']>) =>
    montarBaseConhecimento({
      despesas: { planoDeContas: taxonomia, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], decisoesAprovadas: decisoes },
      patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
    }).conteudo.despesas.regras

  it('exige direção E valor exatos: sem um deles a decisão é descartada, nunca vale para "tudo deste nome"', () => {
    const destino = { categoria: ALVO_NATUREZA_SEM_DESTINO.categoria, subcategoria: ALVO_NATUREZA_SEM_DESTINO.subcategoria, natureza: 'TransferenciaInterna' as const }
    expect(fontes([{ chaves: ['titular sintetico'], ...destino, valorCentavos: 5000 }])).toHaveLength(0) // sem direção
    expect(fontes([{ chaves: ['titular sintetico'], ...destino, sentido: 'entrada' }])).toHaveLength(0) // sem valor
    expect(fontes([{ chaves: ['titular sintetico'], ...destino, sentido: 'entrada', valorCentavos: 0 }])).toHaveLength(0)
    const regras = fontes([{ chaves: ['titular sintetico'], ...destino, sentido: 'entrada', valorCentavos: 5000 }])
    expect(regras).toHaveLength(1)
    expect(regras[0]).toMatchObject({ chave: 'titular sintetico', sentido: 'entrada', estado: 'ativa' })
    expect(lerPropriedadesDeAlertas(regras[0]!.alertas)).toEqual({ natureza: 'TransferenciaInterna', valorExatoCentavos: 5000, origens: null })
    expect(regras[0]!.alertas).toEqual(expect.arrayContaining([alertaNatureza('TransferenciaInterna'), alertaValor(5000)]))
  })

  it('o casador devolve a natureza só para a direção e o valor aprovados, sem barrar por categoria', () => {
    const regra: RegraCandidata = {
      id: 1,
      chaveNormalizada: 'titular sintetico',
      categoria: ALVO_NATUREZA_SEM_DESTINO.categoria,
      subcategoria: ALVO_NATUREZA_SEM_DESTINO.subcategoria,
      versao: 1,
      sentido: 'entrada',
      decisaoAprovada: true,
      natureza: 'TransferenciaInterna',
      valorExatoCentavos: 5000
    }
    const opcoes = { especificaPrevalece: false, valorCentavosAbs: 5000, categoriaPermitida: () => false }
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO TITULAR SINTETICO', 'entrada', [regra], [], opcoes)).toMatchObject({ tipo: 'correspondencia_unica', natureza: 'TransferenciaInterna' })
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO TITULAR SINTETICO', 'entrada', [regra], [], { ...opcoes, valorCentavosAbs: 7500 })).toEqual({ tipo: 'sem_correspondencia' })
    expect(encontrarCorrespondenciaSeletiva('PIX ENVIADO TITULAR SINTETICO', 'saida', [regra], [], opcoes)).toEqual({ tipo: 'sem_correspondencia' })
  })
})

describe('PIX/TED materiais sem finalidade: contagem para "precisa de você"', () => {
  it('conta só os pendentes de valor igual ou acima do limiar, nas duas direções; abaixo, resolvidos e decisões manuais ficam fora', () => {
    const linhas = [
      { ...base, centavos: -500_000 },
      { ...base, centavos: 1_234_567, texto: 'PIX RECEBIDO PESSOA SINTETICA' },
      { ...base, centavos: -499_999 },
      { ...base, centavos: -900_000, categoria: 'Presentes', origemClassificacao: 'regra' as const },
      { ...base, centavos: -900_000, origemClassificacao: 'manual' as const },
      { ...base, centavos: -900_000, texto: 'COMPRA LOJA SINTETICA' }
    ]
    expect(resumirPixTedMateriais(linhas)).toEqual({ quantidade: 2, centavos: 1_734_567 })
    expect(ehPixTedMaterial(linhas[0]!)).toBe(true)
    expect(ehPixTedMaterial(linhas[2]!)).toBe(false)
  })

  it('sem nenhum: zero (nunca ausência confundida com erro)', () => {
    expect(resumirPixTedMateriais([])).toEqual({ quantidade: 0, centavos: 0 })
  })
})
