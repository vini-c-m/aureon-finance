import { describe, expect, it } from 'vitest'
import {
  contemDadoHistorico,
  ehPalavraGenerica,
  formaGrafica,
  hashConteudoBase,
  montarBaseConhecimento,
  prefixosEstruturaisPublicos,
  removerDadoHistorico,
  serializarCanonico,
  validarConteudoBase,
  ConteudoBaseInvalidoError,
  type ConflitoBase,
  type FontesBaseConhecimento
} from '../../../app/domain/base-conhecimento.js'

/** Fontes 100% sintéticas: nenhum nome, loja ou categoria real. */
function fontes(sobrescrever: Partial<FontesBaseConhecimento['despesas']> = {}, patrimonio: Partial<FontesBaseConhecimento['patrimonio']> = {}): FontesBaseConhecimento {
  return {
    despesas: {
      planoDeContas: [
        { categoria: 'Casa', subcategoria: 'Manutenção' },
        { categoria: 'Casa', subcategoria: 'Manutenção' },
        { categoria: 'Receitas', subcategoria: 'Estornos' },
        { categoria: 'Lazer', subcategoria: 'Viagem' },
        { categoria: 'Fundos', subcategoria: 'Acordo Alfa' },
        { categoria: 'Impostos', subcategoria: 'Taxas' }
      ],
      tabRegras: [],
      historico: [],
      regrasComplementares: [],
      extensoesTaxonomia: [],
      mapeamentoCategoriaEmissor: [],
      ...sobrescrever
    },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [], ...patrimonio }
  }
}

const tipos = (cs: readonly ConflitoBase[]) => cs.map((c) => `${c.dominio}:${c.tipo}`)

describe('base de conhecimento — estorno × compra parcelada (sentido + sufixo de parcela)', () => {
  it('"LOJA X 02/06" (saída) e "LOJA X" (entrada) viram DUAS regras da mesma chave, sem conflito', () => {
    const { conteudo, resumo } = montarBaseConhecimento(
      fontes({
        historico: [
          { palavraChave: 'LOJA SINTETICA 02/06', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' },
          { palavraChave: 'LOJA SINTETICA', categoria: 'Receitas', subcategoria: 'Estornos', sentido: 'entrada' }
        ]
      })
    )
    const regras = conteudo.despesas.regras.filter((r) => r.chave === 'loja sintetica')
    // cada lado tem UMA linha de histórico: as duas regras existem (decisão do usuário preservada) mas aguardam mais evidência independente
    expect(regras.map((r) => [r.sentido, r.alvo.subcategoria, r.estado, r.motivos])).toEqual([
      ['entrada', 'Estornos', 'necessita_revisao', ['suporte_insuficiente']],
      ['saida', 'Manutenção', 'necessita_revisao', ['suporte_insuficiente']]
    ])
    expect(regras.find((r) => r.sentido === 'saida')!.alertas).toContain('sufixo_parcela_removido')
    expect(resumo.despesas.sufixoParcelaRemovido).toBe(1)
    expect(tipos(conteudo.conflitos)).not.toContain('despesas:alvos_divergentes')
  })

  it('mesma chave, MESMO sentido, alvos diferentes → as duas em revisão e um conflito (nunca por maioria)', () => {
    const { conteudo } = montarBaseConhecimento(
      fontes({
        historico: [
          { palavraChave: 'LOJA SINTETICA', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' },
          { palavraChave: 'LOJA SINTETICA', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' },
          { palavraChave: 'LOJA SINTETICA', categoria: 'Lazer', subcategoria: 'Viagem', sentido: 'saida' }
        ]
      })
    )
    const regras = conteudo.despesas.regras.filter((r) => r.chave === 'loja sintetica')
    expect(regras).toHaveLength(2)
    expect(regras.every((r) => r.estado === 'necessita_revisao' && r.motivos.includes('alvos_divergentes'))).toBe(true)
    expect(conteudo.conflitos.filter((c) => c.tipo === 'alvos_divergentes')).toHaveLength(1)
  })

  it('regra SEM sentido (TabRegras) diverge de qualquer sentido do histórico', () => {
    const { conteudo } = montarBaseConhecimento(
      fontes({
        tabRegras: [{ palavraChave: 'loja sintetica', categoria: 'Lazer', subcategoria: 'Viagem' }],
        historico: [{ palavraChave: 'LOJA SINTETICA', categoria: 'Receitas', subcategoria: 'Estornos', sentido: 'entrada' }]
      })
    )
    expect(conteudo.despesas.regras.every((r) => r.estado === 'necessita_revisao')).toBe(true)
  })

  it('evidência fora da taxonomia também conta como divergência (caso "boleto" com vários destinos)', () => {
    const { conteudo } = montarBaseConhecimento(
      fontes({
        historico: [
          { palavraChave: 'Loja Beta', categoria: 'Lazer', subcategoria: 'Viagem', sentido: 'saida' },
          { palavraChave: 'Loja Beta', categoria: 'Categoria Inexistente', subcategoria: 'Sub', sentido: 'saida' }
        ]
      })
    )
    const ativa = conteudo.despesas.regras.find((r) => r.alvo.categoria === 'Lazer')!
    expect(ativa.estado).toBe('necessita_revisao')
    expect(ativa.motivos).toEqual(['alvos_divergentes', 'suporte_insuficiente'])
  })
})

describe('base de conhecimento — revisão sem resolver ambiguidade', () => {
  it('placeholder "Analisar" fica em revisão e não conta como alvo DIVERGENTE (a classificação da mesma chave vai para revisão como placeholder concorrente)', () => {
    const { conteudo } = montarBaseConhecimento(
      fontes({
        tabRegras: [
          { palavraChave: 'obra gama', categoria: 'Fundos', subcategoria: 'Analisar' },
          { palavraChave: 'obra gama', categoria: 'Casa', subcategoria: 'Manutenção' }
        ]
      })
    )
    const porAlvo = Object.fromEntries(conteudo.despesas.regras.map((r) => [r.alvo.subcategoria, r]))
    expect(porAlvo['Analisar']!.motivos).toEqual(['placeholder'])
    expect(porAlvo['Manutenção']!.motivos).toEqual(['placeholder_concorrente'])
    expect(conteudo.conflitos.some((c) => c.tipo === 'placeholder')).toBe(true)
    expect(conteudo.conflitos.some((c) => c.tipo === 'alvos_divergentes')).toBe(false)
  })

  it('"Analisar" numa chave e classificação no histórico para a mesma loja (ou chave que a contém) → as duas decisões ficam em revisão', () => {
    const { conteudo } = montarBaseConhecimento(
      fontes({
        tabRegras: [{ palavraChave: 'obra gama', categoria: 'Fundos', subcategoria: 'Analisar' }],
        historico: [
          { palavraChave: 'OBRA GAMA 02/06', categoria: 'Fundos', subcategoria: 'Acordo Alfa', sentido: 'saida' },
          { palavraChave: 'OBRA GAMA MATERIAIS', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' },
          { palavraChave: 'OUTRA LOJA', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida', ancora: 'compra-a' },
          { palavraChave: 'OUTRA LOJA', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida', ancora: 'compra-b' }
        ]
      })
    )
    const porChave = Object.fromEntries(conteudo.despesas.regras.filter((r) => r.alvo.subcategoria !== 'Analisar').map((r) => [r.chave, r]))
    expect(porChave['obra gama']!.motivos).toEqual(['placeholder_concorrente', 'suporte_insuficiente'])
    expect(porChave['obra gama materiais']!.motivos).toEqual(['placeholder_concorrente', 'suporte_insuficiente'])
    expect(porChave['outra loja']!.estado).toBe('ativa')
    expect(conteudo.conflitos.filter((c) => c.tipo === 'placeholder_com_classificacao').map((c) => (c as { chave: string }).chave).sort()).toEqual(['obra gama', 'obra gama materiais'])
  })

  it('revisão comprovada: a regra do usuário é PRESERVADA no pacote, mas fica em revisão com a evidência', () => {
    const { conteudo } = montarBaseConhecimento(fontes({ tabRegras: [{ palavraChave: 'zeta', categoria: 'Lazer', subcategoria: 'Viagem' }] }), {
      revisoesComprovadas: [{ chave: 'Zeta', evidencia: 'casou com estabelecimento de outro ramo' }]
    })
    expect(conteudo.despesas.regras).toHaveLength(1)
    expect(conteudo.despesas.regras[0]).toMatchObject({ chave: 'zeta', estado: 'necessita_revisao', motivos: ['revisao_comprovada'] })
    expect(conteudo.conflitos).toContainEqual({ dominio: 'despesas', tipo: 'revisao_comprovada', chave: 'zeta', evidencia: 'casou com estabelecimento de outro ramo' })
  })

  it('palavra genérica de operação bancária → revisão (nunca casa sozinha)', () => {
    expect(ehPalavraGenerica('pagamento de boleto')).toBe(true)
    expect(ehPalavraGenerica('boleto')).toBe(true)
    expect(ehPalavraGenerica('99')).toBe(true)
    expect(ehPalavraGenerica('ab')).toBe(true)
    expect(ehPalavraGenerica('pagamento de boleto escola delta')).toBe(false)
    expect(ehPalavraGenerica('tarifa')).toBe(false)
    const { conteudo } = montarBaseConhecimento(fontes({ tabRegras: [{ palavraChave: 'Pagamento de Boleto', categoria: 'Casa', subcategoria: 'Manutenção' }] }))
    expect(conteudo.despesas.regras[0]!.motivos).toEqual(['palavra_generica'])
    expect(conteudo.conflitos).toContainEqual({ dominio: 'despesas', tipo: 'palavra_generica', chave: 'pagamento de boleto' })
  })

  it('chave curta e sobreposição com a camada pública geram só ALERTA (a regra continua ativa)', () => {
    const prefixo = prefixosEstruturaisPublicos()[0]!
    const { conteudo } = montarBaseConhecimento(
      fontes({
        tabRegras: [
          { palavraChave: 'zeta', categoria: 'Lazer', subcategoria: 'Viagem' },
          { palavraChave: `${prefixo} complemento`, categoria: 'Impostos', subcategoria: 'Taxas' }
        ]
      })
    )
    const porChave = Object.fromEntries(conteudo.despesas.regras.map((r) => [r.chave, r]))
    expect(porChave['zeta']).toMatchObject({ estado: 'ativa', alertas: ['chave_curta'] })
    expect(porChave[`${prefixo} complemento`]).toMatchObject({ estado: 'ativa', alertas: ['sobreposicao_estrutural'] })
  })
})

describe('base de conhecimento — equivalência explícita de grafia (sem renomear nada)', () => {
  it('plural/acento/caixa com UM candidato → alvo canônico + equivalência; o par original fica registrado', () => {
    const { conteudo } = montarBaseConhecimento(fontes({ tabRegras: [{ palavraChave: 'acordo alfa', categoria: 'fundo', subcategoria: 'ACORDO ALFA' }] }))
    const r = conteudo.despesas.regras[0]!
    expect(r.estado).toBe('ativa')
    expect(r.alvo).toEqual({ categoria: 'Fundos', subcategoria: 'Acordo Alfa' })
    expect(r.alvosOriginais).toEqual([{ categoria: 'fundo', subcategoria: 'ACORDO ALFA' }])
    expect(conteudo.equivalencias).toEqual([{ dominio: 'despesas', de: { categoria: 'fundo', subcategoria: 'ACORDO ALFA' }, para: { categoria: 'Fundos', subcategoria: 'Acordo Alfa' }, criterio: 'grafia' }])
    // a taxonomia do usuário não é alterada
    expect(conteudo.despesas.taxonomia).not.toContainEqual({ categoria: 'fundo', subcategoria: 'ACORDO ALFA' })
  })

  it('dois candidatos → equivalência ambígua em revisão (nunca escolhe)', () => {
    const base = fontes({ tabRegras: [{ palavraChave: 'loja omega', categoria: 'Pos fixada', subcategoria: 'Geral' }] })
    base.despesas.planoDeContas = [...base.despesas.planoDeContas, { categoria: 'Pós-Fixada', subcategoria: 'Geral' }, { categoria: 'Pós-fixada', subcategoria: 'Geral' }]
    const { conteudo } = montarBaseConhecimento(base)
    const r = conteudo.despesas.regras.find((x) => x.chave === 'loja omega')!
    expect(r.motivos).toEqual(['equivalencia_ambigua'])
    expect(tipos(conteudo.conflitos)).toEqual(expect.arrayContaining(['despesas:equivalencia_ambigua', 'despesas:grafia_divergente']))
  })

  it('nomes realmente diferentes (sem relação de grafia) → fora da taxonomia, em revisão', () => {
    const { conteudo } = montarBaseConhecimento(fontes({ tabRegras: [{ palavraChave: 'loja omega', categoria: 'Pagamentos Diversos', subcategoria: 'Geral' }] }))
    expect(conteudo.despesas.regras[0]!.motivos).toEqual(['alvo_fora_da_taxonomia'])
    expect(conteudo.conflitos).toContainEqual({ dominio: 'despesas', tipo: 'alvo_fora_da_taxonomia', alvo: { categoria: 'Pagamentos Diversos', subcategoria: 'Geral' }, regras: 1 })
  })

  it('forma gráfica: acento, caixa, hífen e plural simples', () => {
    expect(formaGrafica('Pós-Fixadas')).toBe(formaGrafica('pos fixada'))
    expect(formaGrafica('Fundos')).toBe('fundo')
    expect(formaGrafica('Gás')).toBe('gas')
  })
})

describe('base de conhecimento — patrimônio', () => {
  it('variantes de grafia e subcategoria em duas categorias viram conflito; catálogo divergente vai para revisão', () => {
    const { conteudo, resumo } = montarBaseConhecimento(
      fontes(
        {},
        {
          taxonomia: [
            { categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' },
            { categoria: 'Renda Fixa', subcategoria: 'Pós-fixada' },
            { categoria: 'Renda Fixa', subcategoria: 'Previdência' },
            { categoria: 'Renda Variável', subcategoria: 'Previdência' },
            { categoria: 'Renda Variável', subcategoria: 'Ações' }
          ],
          mapeamentoAtivos: [
            { palavraChave: 'ATIV3', categoria: 'Renda Variável', subcategoria: 'Ações' },
            { palavraChave: 'ATIV3', categoria: 'Renda Variável', subcategoria: 'Ações' },
            { palavraChave: 'Fundo Sintetico Prev', categoria: 'Renda Fixa', subcategoria: 'Previdência' },
            { palavraChave: 'Fundo Sintetico Prev', categoria: 'Renda Variável', subcategoria: 'Previdência' },
            { palavraChave: 'Titulo Sintetico 15/05/2030', categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }
          ]
        }
      )
    )
    expect(tipos(conteudo.conflitos)).toEqual(expect.arrayContaining(['patrimonio:grafia_divergente', 'patrimonio:subcategoria_em_mais_de_uma_categoria', 'patrimonio:alvos_divergentes']))
    const ativ = conteudo.patrimonio.catalogo.find((m) => m.chave === 'ativ3')!
    expect(ativ.estado).toBe('ativa')
    expect(conteudo.patrimonio.catalogo.filter((m) => m.chave === 'fundo sintetico prev').every((m) => m.estado === 'necessita_revisao')).toBe(true)
    // vencimento no nome do título é identidade do ativo, não lançamento passado: permanece no catálogo
    expect(conteudo.patrimonio.catalogo.some((m) => m.chave === 'titulo sintetico 15/05/2030')).toBe(true)
    expect(resumo.patrimonio).toEqual({ taxonomia: 5, catalogoAtivo: 2, catalogoEmRevisao: 2, estruturais: 1 })
  })
})

describe('base de conhecimento — minimização (nada de histórico financeiro)', () => {
  it('chave de despesa com data ou valor de um lançamento passado: só o fragmento é removido; o que sobrar sem padrão é excluído', () => {
    for (const t of ['01/12 app sintetico 29,97', 'app sintetico 10,76', '08 set app sintetico', 'periodo: 01/0', 'compra 2026-03-01', 'loja r$ 1.234,56']) expect(contemDadoHistorico(t)).toBe(true)
    for (const t of ['loja 228 centro', 'pagamento tributos internet', 'mercado 24h']) expect(contemDadoHistorico(t)).toBe(false)
    expect(removerDadoHistorico('01/12 APP SINTETICO 29,97')).toBe('app sintetico')
    expect(removerDadoHistorico('08 set APP* TRIP 10,76')).toBe('app* trip')
    expect(removerDadoHistorico('PIX RECEBIDO PESSOA SINTETICA 1.234,56')).toBe('pix recebido pessoa sintetica')
    expect(removerDadoHistorico('IOF ADICIONAL - PERIODO: 01/02')).toBe('iof adicional periodo:')
    const { conteudo, resumo } = montarBaseConhecimento(
      fontes({
        historico: [
          { palavraChave: '01/12 APP SINTETICO 29,97', categoria: 'Lazer', subcategoria: 'Viagem', sentido: 'saida' },
          { palavraChave: 'APP SINTETICO', categoria: 'Lazer', subcategoria: 'Viagem', sentido: 'saida' },
          { palavraChave: '10,00', categoria: 'Lazer', subcategoria: 'Viagem', sentido: 'saida' }
        ]
      })
    )
    expect(conteudo.despesas.regras.map((r) => r.chave)).toEqual(['app sintetico'])
    expect(resumo.despesas.chavesSanitizadas).toBe(2)
    expect(resumo.despesas.excluidasPorDadoHistorico).toBe(1)
  })

  it('a chave sanitizada continua sendo EVIDÊNCIA de divergência (não some com a data)', () => {
    const { conteudo } = montarBaseConhecimento(
      fontes({
        tabRegras: [{ palavraChave: 'app sintetico', categoria: 'Lazer', subcategoria: 'Viagem' }],
        historico: [{ palavraChave: '01/12 APP SINTETICO 29,97', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' }]
      })
    )
    expect(conteudo.despesas.regras.every((r) => r.estado === 'necessita_revisao' && r.motivos.includes('alvos_divergentes'))).toBe(true)
  })

  it('o conteúdo não tem campos de valor, data, conta, carteira ou contagem de ocorrências', () => {
    const { conteudo } = montarBaseConhecimento(fontes({ historico: [{ palavraChave: 'APP SINTETICO', categoria: 'Lazer', subcategoria: 'Viagem', sentido: 'saida' }] }))
    const texto = serializarCanonico(conteudo)
    for (const campo of ['"valor"', '"data"', '"conta"', '"carteira"', '"ocorrencias"', '"quantidade"', '"titular"']) expect(texto).not.toContain(campo)
  })

  it('a guarda recusa conteúdo adulterado com campo proibido ou chave com dado histórico', () => {
    const { conteudo } = montarBaseConhecimento(fontes({ historico: [{ palavraChave: 'APP SINTETICO', categoria: 'Lazer', subcategoria: 'Viagem', sentido: 'saida' }] }))
    const comCampo = JSON.parse(JSON.stringify(conteudo))
    comCampo.despesas.regras[0].valor = 10
    expect(() => validarConteudoBase(comCampo)).toThrow(ConteudoBaseInvalidoError)
    const comData = JSON.parse(JSON.stringify(conteudo))
    comData.despesas.regras[0].chave = 'app 01/02 sintetico'
    expect(() => validarConteudoBase(comData)).toThrow(/dado-historico/)
    const outroEsquema = { ...conteudo, esquema: 99 } as unknown as typeof conteudo
    expect(() => validarConteudoBase(outroEsquema)).toThrow(/esquema/)
  })
})

describe('base de conhecimento — determinismo do conteúdo lógico', () => {
  it('mesma entrada em qualquer ordem → mesmo conteúdo canônico e mesmo hash', () => {
    const a = fontes({
      tabRegras: [
        { palavraChave: 'zeta', categoria: 'Lazer', subcategoria: 'Viagem' },
        { palavraChave: 'Pagamento de Boleto', categoria: 'Casa', subcategoria: 'Manutenção' }
      ],
      historico: [
        { palavraChave: 'LOJA SINTETICA 02/06', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' },
        { palavraChave: 'LOJA SINTETICA', categoria: 'Receitas', subcategoria: 'Estornos', sentido: 'entrada' },
        { palavraChave: 'Loja Beta', categoria: 'Categoria Inexistente', subcategoria: 'Sub', sentido: 'saida' }
      ]
    })
    const b: FontesBaseConhecimento = {
      despesas: {
        ...a.despesas,
        planoDeContas: [...a.despesas.planoDeContas].reverse(),
        tabRegras: [...a.despesas.tabRegras].reverse(),
        historico: [...a.despesas.historico].reverse()
      },
      patrimonio: a.patrimonio
    }
    const ra = montarBaseConhecimento(a)
    const rb = montarBaseConhecimento(b)
    expect(serializarCanonico(ra.conteudo)).toBe(serializarCanonico(rb.conteudo))
    expect(hashConteudoBase(ra.conteudo)).toBe(hashConteudoBase(rb.conteudo))
    expect(hashConteudoBase(ra.conteudo)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('serialização canônica ordena as chaves de objeto e ignora undefined', () => {
    expect(serializarCanonico({ b: 1, a: { d: [2, 1], c: undefined } })).toBe('{"a":{"d":[2,1]},"b":1}')
  })
})

describe('base de conhecimento — evidência independente (uma decisão isolada não é padrão)', () => {
  const linha = (palavraChave: string, ancora: string | null | undefined, extra: { categoria?: string; subcategoria?: string } = {}) =>
    ({ palavraChave, categoria: extra.categoria ?? 'Casa', subcategoria: extra.subcategoria ?? 'Manutenção', sentido: 'saida' as const, ...(ancora === undefined ? {} : { ancora }) })
  const regraDe = (historico: ReturnType<typeof linha>[], chave = 'loja sintetica', tab: Array<{ palavraChave: string; categoria: string; subcategoria: string }> = [], compl: Array<{ palavraChave: string; categoria: string; subcategoria: string }> = []) =>
    montarBaseConhecimento(fontes({ historico, tabRegras: tab, regrasComplementares: compl })).conteudo.despesas.regras.find((r) => r.chave === chave)!

  it('UMA compra isolada fica no pacote (decisão preservada) mas EM REVISÃO por suporte insuficiente — não é conflito', () => {
    const { conteudo } = montarBaseConhecimento(fontes({ historico: [linha('LOJA SINTETICA', 'compra-1')] }))
    const r = conteudo.despesas.regras.find((x) => x.chave === 'loja sintetica')!
    expect(r.estado).toBe('necessita_revisao')
    expect(r.motivos).toEqual(['suporte_insuficiente'])
    expect(r.alvo).toEqual({ categoria: 'Casa', subcategoria: 'Manutenção' })
    expect(conteudo.conflitos.filter((c) => c.dominio === 'despesas' && 'chave' in c && c.chave === 'loja sintetica')).toEqual([]) // revisão, não conflito
  })

  it('as PARCELAS de uma compra (mesma âncora) são uma decisão só: continua insuficiente', () => {
    const r = regraDe([linha('27/09 LOJA SINTETICA 01/03 183,18', 'compra-1'), linha('27/09 LOJA SINTETICA 02/03 183,17', 'compra-1'), linha('27/09 LOJA SINTETICA 03/03 183,17', 'compra-1')])
    expect(r.estado).toBe('necessita_revisao')
    expect(r.motivos).toEqual(['suporte_insuficiente'])
  })

  it('duas compras INDEPENDENTES com o mesmo alvo ativam a regra', () => {
    const r = regraDe([linha('LOJA SINTETICA', 'compra-1'), linha('LOJA SINTETICA', 'compra-2')])
    expect(r.estado).toBe('ativa')
    expect(r.motivos).toEqual([])
  })

  it('sem âncora (fonte antiga), cada linha conta como observação própria — comportamento anterior preservado', () => {
    expect(regraDe([linha('LOJA SINTETICA', undefined), linha('LOJA SINTETICA', null)]).estado).toBe('ativa')
    expect(regraDe([linha('LOJA SINTETICA', undefined)]).estado).toBe('necessita_revisao')
  })

  it('TabRegras e regra complementar são REGRAS EXPLÍCITAS do usuário: não exigem suporte; histórico + TabRegras no mesmo alvo também é explícita', () => {
    expect(regraDe([], 'loja sintetica', [{ palavraChave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]).estado).toBe('ativa')
    expect(regraDe([], 'loja sintetica', [], [{ palavraChave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]).estado).toBe('ativa')
    expect(regraDe([linha('LOJA SINTETICA', 'compra-1')], 'loja sintetica', [{ palavraChave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]).estado).toBe('ativa')
  })

  it('a âncora NUNCA entra no pacote (nem o texto "ancora" nem a impressão)', () => {
    const { conteudo } = montarBaseConhecimento(fontes({ historico: [linha('LOJA SINTETICA', 'impressao-secreta-123'), linha('LOJA SINTETICA', 'impressao-secreta-456')] }))
    const texto = JSON.stringify(conteudo)
    expect(texto).not.toContain('impressao-secreta')
    expect(texto.toLowerCase()).not.toContain('ancora')
  })
})
