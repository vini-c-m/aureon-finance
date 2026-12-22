import { describe, expect, it } from 'vitest'
import {
  calcularImpactoFluxo,
  estaResolvida,
  montarGrupos,
  resumirMeta,
  sugestoesPorTexto,
  validarAlvoLote,
  chaveSugestao,
  type LinhaParaGrupo
} from '../../../app/domain/revisao-lote-classificacao.js'

let seq = 0
const linha = (p: Partial<LinhaParaGrupo> & { texto: string }): LinhaParaGrupo => ({
  id: ++seq,
  origemTipo: 'lancamento-santander',
  dataBruta: '2026-03-01',
  centavos: -1000,
  categoria: null,
  subcategoria: null,
  tipoEconomico: null,
  origemClassificacao: null,
  versaoClassificacao: 0,
  ...p
})

const TAXONOMIA = [
  { categoria: 'Casa', subcategoria: 'Reforma' },
  { categoria: 'Receitas', subcategoria: 'Outras' }
]

describe('revisão em lote — agrupamento só por equivalência comprovada', () => {
  it('PIX com contrapartes diferentes NUNCA caem no mesmo grupo (a descrição exibida igual não basta)', () => {
    const g = montarGrupos([
      linha({ texto: 'PIX ENVIADO PESSOA A' }),
      linha({ texto: 'PIX ENVIADO PESSOA A' }),
      linha({ texto: 'PIX ENVIADO PESSOA B' })
    ])
    expect(g.map((x) => x.membros.length)).toEqual([2, 1])
    expect(new Set(g.map((x) => x.ref)).size).toBe(2)
  })

  it('normaliza só caixa e espaços; texto parecido, mas diferente, é outro grupo', () => {
    const g = montarGrupos([linha({ texto: 'Loja  Xyz' }), linha({ texto: 'LOJA XYZ' }), linha({ texto: 'LOJA XYZ 2' })])
    expect(g.map((x) => x.membros.length)).toEqual([2, 1])
  })

  it('origens e sentidos diferentes não se misturam, mesmo com texto idêntico', () => {
    const g = montarGrupos([
      linha({ texto: 'LOJA XYZ', origemTipo: 'lancamento-santander' }),
      linha({ texto: 'LOJA XYZ', origemTipo: 'lancamento-c6' }),
      linha({ texto: 'LOJA XYZ', origemTipo: 'lancamento-santander', centavos: 1000 })
    ])
    expect(g).toHaveLength(3)
  })

  it('valor NUNCA é critério: valores diferentes do mesmo texto agrupam; valores iguais de textos diferentes não', () => {
    const g = montarGrupos([linha({ texto: 'A', centavos: -100 }), linha({ texto: 'A', centavos: -999 }), linha({ texto: 'B', centavos: -100 })])
    expect(g.map((x) => x.membros.length)).toEqual([2, 1])
  })

  it('já resolvidos (categoria ou natureza que dispensa categoria) e decisões humanas ficam FORA de qualquer grupo', () => {
    const g = montarGrupos([
      linha({ texto: 'X', categoria: 'Casa', subcategoria: 'Reforma' }),
      linha({ texto: 'X', tipoEconomico: 'PagamentoFatura' }),
      linha({ texto: 'X', origemClassificacao: 'manual', tipoEconomico: 'Despesa' }),
      linha({ texto: 'X' })
    ])
    expect(g).toHaveLength(1)
    expect(g[0]!.membros).toHaveLength(1)
  })

  it('prioridade: o grupo que resolve mais movimentos vem primeiro; ref e impressão são estáveis e mudam quando a versão muda', () => {
    const base = [linha({ texto: 'P' }), linha({ texto: 'G' }), linha({ texto: 'G' }), linha({ texto: 'G' })]
    const a = montarGrupos(base)
    const b = montarGrupos([...base].reverse())
    expect(a[0]!.membros).toHaveLength(3)
    expect(a.map((x) => x.ref)).toEqual(b.map((x) => x.ref))
    expect(a.map((x) => x.impressao)).toEqual(b.map((x) => x.impressao))
    const alterada = base.map((l, i) => (i === 1 ? { ...l, versaoClassificacao: 1 } : l))
    expect(montarGrupos(alterada)[0]!.impressao).not.toBe(a[0]!.impressao)
  })

  it('nome do Santander com 25+ caracteres de contraparte é sinalizado como possivelmente cortado', () => {
    const [curto] = montarGrupos([linha({ texto: 'PIX ENVIADO FULANO TESTE' })])
    const [longo] = montarGrupos([linha({ texto: 'PIX ENVIADO ' + 'N'.repeat(25) })])
    expect(curto!.possivelmenteTruncado).toBe(false)
    expect(longo!.possivelmenteTruncado).toBe(true)
    expect(curto!.seguroParaLote).toBe(true)
    expect(longo!.seguroParaLote).toBe(false)
  })

  it('valor financeiro nunca prioriza: com a mesma quantidade, o grupo seguro vem antes mesmo com valor muito menor', () => {
    const grandes = [linha({ texto: 'PIX ENVIADO ' + 'N'.repeat(25), centavos: -9000000 }), linha({ texto: 'PIX ENVIADO ' + 'N'.repeat(25), centavos: -9000000 })]
    const pequenos = [linha({ texto: 'LOJA TESTE', centavos: -100 }), linha({ texto: 'LOJA TESTE', centavos: -100 })]
    const g = montarGrupos([...grandes, ...pequenos])
    expect(g[0]!.membros).toHaveLength(2)
    expect(g[0]!.seguroParaLote).toBe(true)
    expect(g[1]!.seguroParaLote).toBe(false)
  })
})

describe('revisão em lote — meta e estimativa de decisões', () => {
  it('conta cobertura total, só com categoria e quantas decisões faltam para 80%, sem declarar a meta atingida', () => {
    const linhas = [
      ...Array.from({ length: 4 }, () => linha({ texto: 'R', categoria: 'Casa', subcategoria: 'Reforma' })),
      linha({ texto: 'N', tipoEconomico: 'TransferenciaInterna' }),
      ...Array.from({ length: 3 }, () => linha({ texto: 'G1' })),
      ...Array.from({ length: 2 }, () => linha({ texto: 'G2' }))
    ]
    const r = resumirMeta(linhas, montarGrupos(linhas))
    expect(r).toMatchObject({ total: 10, comCategoria: 4, resolvidas: 5, pendentes: 5, metaResolvidas: 8, faltam: 3, decisoesEstimadas: 1, foraDeGrupo: 0 })
  })

  it('meta inalcançável só com grupos: decisoesEstimadas = null (nunca um número inventado)', () => {
    const linhas = [linha({ texto: 'a' }), linha({ texto: 'b' }), linha({ texto: 'c', origemClassificacao: 'manual', tipoEconomico: 'Despesa' })]
    const r = resumirMeta(linhas, montarGrupos(linhas))
    expect(r.decisoesEstimadas).toBeNull()
    expect(r.foraDeGrupo).toBe(1)
  })

  it('estaResolvida: Despesa/Receita sem categoria NÃO resolvem; as cinco naturezas resolvem', () => {
    expect(estaResolvida({ categoria: null, tipoEconomico: 'Despesa' })).toBe(false)
    expect(estaResolvida({ categoria: null, tipoEconomico: 'Receita' })).toBe(false)
    for (const t of ['PagamentoFatura', 'Estorno', 'TransferenciaInterna', 'AporteInvestimento', 'ResgateInvestimento']) expect(estaResolvida({ categoria: null, tipoEconomico: t })).toBe(true)
  })
})

describe('revisão em lote — validação da decisão e impacto', () => {
  it('categoria só da taxonomia, completa e sem natureza estrutural junto', () => {
    expect(validarAlvoLote({ categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: null }, 'saida', TAXONOMIA)).toMatchObject({ valido: true })
    expect(validarAlvoLote({ categoria: 'Inventada', subcategoria: 'X', tipoEconomico: null }, 'saida', TAXONOMIA)).toEqual({ valido: false, motivo: 'fora-da-taxonomia' })
    expect(validarAlvoLote({ categoria: 'Casa', subcategoria: null, tipoEconomico: null }, 'saida', TAXONOMIA)).toEqual({ valido: false, motivo: 'categoria-incompleta' })
    expect(validarAlvoLote({ categoria: null, subcategoria: null, tipoEconomico: null }, 'saida', TAXONOMIA)).toEqual({ valido: false, motivo: 'vazio' })
    expect(validarAlvoLote({ categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: 'TransferenciaInterna' }, 'saida', TAXONOMIA)).toEqual({ valido: false, motivo: 'natureza-com-categoria' })
    expect(validarAlvoLote({ categoria: null, subcategoria: null, tipoEconomico: 'Inexistente' }, 'saida', TAXONOMIA)).toEqual({ valido: false, motivo: 'tipo-invalido' })
  })

  it('natureza deve combinar com o sentido: pagamento/aporte só saída, resgate só entrada, despesa só saída, receita só entrada', () => {
    expect(validarAlvoLote({ categoria: null, subcategoria: null, tipoEconomico: 'PagamentoFatura' }, 'entrada', TAXONOMIA)).toEqual({ valido: false, motivo: 'sentido-incompativel' })
    expect(validarAlvoLote({ categoria: null, subcategoria: null, tipoEconomico: 'AporteInvestimento' }, 'entrada', TAXONOMIA)).toEqual({ valido: false, motivo: 'sentido-incompativel' })
    expect(validarAlvoLote({ categoria: null, subcategoria: null, tipoEconomico: 'ResgateInvestimento' }, 'saida', TAXONOMIA)).toEqual({ valido: false, motivo: 'sentido-incompativel' })
    expect(validarAlvoLote({ categoria: null, subcategoria: null, tipoEconomico: 'TransferenciaInterna' }, 'indefinido', TAXONOMIA)).toMatchObject({ valido: true })
    expect(validarAlvoLote({ categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: 'Despesa' }, 'entrada', TAXONOMIA)).toEqual({ valido: false, motivo: 'sentido-incompativel' })
    expect(validarAlvoLote({ categoria: 'Receitas', subcategoria: 'Outras', tipoEconomico: 'Receita' }, 'saida', TAXONOMIA)).toEqual({ valido: false, motivo: 'sentido-incompativel' })
  })

  it('categoria sozinha nunca muda Entradas/Saídas; natureza que exclui, muda', () => {
    const m = [{ origemTipo: 'lancamento-santander', centavos: -5000, tipoEconomico: null }, { origemTipo: 'lancamento-santander', centavos: -2500, tipoEconomico: null }]
    expect(calcularImpactoFluxo(m, null)).toMatchObject({ mudaFluxo: false, saidasAntesCentavos: 7500, saidasDepoisCentavos: 7500 })
    expect(calcularImpactoFluxo(m, 'TransferenciaInterna')).toMatchObject({ mudaFluxo: true, saidasAntesCentavos: 7500, saidasDepoisCentavos: 0 })
  })
})

describe('revisão em lote — sugestão a partir do que já foi classificado', () => {
  it('sugere só quando todos os classificados com o mesmo texto e sentido concordam; divergência = sem sugestão', () => {
    const a = sugestoesPorTexto([
      linha({ texto: 'Loja Alfa', categoria: 'Casa', subcategoria: 'Reforma' }),
      linha({ texto: 'LOJA ALFA', categoria: 'Casa', subcategoria: 'Reforma', origemTipo: 'lancamento-c6' })
    ])
    expect(a.get(chaveSugestao('saida', 'loja alfa'))).toEqual({ categoria: 'Casa', subcategoria: 'Reforma', baseadaEm: 2 })
    const b = sugestoesPorTexto([linha({ texto: 'Loja Beta', categoria: 'Casa', subcategoria: 'Reforma' }), linha({ texto: 'Loja Beta', categoria: 'Receitas', subcategoria: 'Outras' })])
    expect(b.get(chaveSugestao('saida', 'Loja Beta'))).toBeNull()
  })

  it('sentido diferente não herda sugestão', () => {
    const a = sugestoesPorTexto([linha({ texto: 'Loja Gama', categoria: 'Casa', subcategoria: 'Reforma' })])
    expect(a.get(chaveSugestao('entrada', 'Loja Gama'))).toBeUndefined()
  })
})

describe('classificado só pelo tipo de movimentação (apresentação de PIX/TED/boleto) não é finalidade resolvida', () => {
  const apresentacao = (texto: string, extra: Partial<LinhaParaGrupo> = {}) => linha({ texto, categoria: 'Pagamentos e Transferências', subcategoria: 'PIX e TED Enviados', origemClassificacao: 'regra', soPeloTipo: true, ...extra })

  it('a categoria continua visível, mas a linha não conta como resolvida e entra em grupo para a pessoa decidir a finalidade', () => {
    const l = apresentacao('PIX ENVIADO PESSOA A')
    expect(estaResolvida(l)).toBe(false)
    expect(montarGrupos([l, apresentacao('PIX ENVIADO PESSOA A')]).map((g) => g.membros.length)).toEqual([2])
  })

  it('o resumo separa: com finalidade, só pelo tipo e pendentes; transferência própria comprovada e natureza seguem resolvidas sem categoria', () => {
    const linhas = [
      linha({ texto: 'LOJA A', categoria: 'Casa', subcategoria: 'Mercado' }),
      apresentacao('PIX ENVIADO PESSOA A'),
      apresentacao('PIX ENVIADO PESSOA B'),
      linha({ texto: 'PIX ENVIADO PROPRIO', tipoEconomico: 'TransferenciaInterna' }),
      linha({ texto: 'BOLETO FATURA', tipoEconomico: 'PagamentoFatura' }),
      linha({ texto: 'SEM NADA' })
    ]
    const meta = resumirMeta(linhas, montarGrupos(linhas))
    expect(meta).toMatchObject({ total: 6, comCategoria: 1, soPeloTipo: 2, resolvidas: 3, pendentes: 3 })
    expect(montarGrupos(linhas).flatMap((g) => g.membros).some((m) => m.tipoEconomico === 'TransferenciaInterna')).toBe(false) // nenhuma pendência artificial
  })

  it('uma decisão humana direta sobre a linha a torna resolvida (a apresentação nunca sobrescreve nem esconde a decisão)', () => {
    expect(estaResolvida(apresentacao('PIX ENVIADO PESSOA A', { soPeloTipo: false, origemClassificacao: 'manual', categoria: 'Casa', subcategoria: 'Mercado' }))).toBe(true)
  })

  it('a categoria de apresentação nunca vira sugestão para outros movimentos do mesmo texto', () => {
    const mapa = sugestoesPorTexto([apresentacao('PIX ENVIADO PESSOA A')])
    expect(mapa.size).toBe(0)
  })
})
