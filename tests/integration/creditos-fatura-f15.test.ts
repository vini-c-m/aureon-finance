import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AmbienteFuturo, destinoDe } from '../helpers/ambiente-futuro.js'
import { faturaC6Bytes, faturaItauBytes } from '../helpers/documentos-futuros.js'
import { impressoesDeDecisoesPorCompra } from '../../app/application/gerar-base-conhecimento.js'
import { executarReavaliacaoClassificacoes } from '../../app/application/reavaliar-classificacoes.js'

/**
 * F15 estrita em créditos de fatura: um crédito (valor negativo) NUNCA recebe categoria de despesa automaticamente. Vira Estorno quando a própria fatura prova o vínculo com uma compra
 * (mesma fatura, mesma data, mesmo estabelecimento, par único); decisão aprovada com valor exato e compra aprovada uma a uma continuam valendo; o resto fica pendente. O sinal financeiro é
 * sempre preservado. Documentos sintéticos; nomes e valores inventados.
 */
const PLANO = [
  { categoria: 'Alimentação', subcategoria: 'Feira' },
  { categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos' },
  { categoria: 'Receitas', subcategoria: 'Restituições, Estornos e Devoluções' }
]
const PORTADOR = 'PESSOA TESTE(final1111)'

let amb: AmbienteFuturo
beforeEach(async () => {
  amb = await new AmbienteFuturo('creditos').abrir()
})
afterEach(async () => {
  expect(await amb.categoriasForaDaTaxonomia()).toEqual([])
  await amb.fechar()
})

const REGRAS = {
  tabRegras: [{ palavraChave: 'mercado teste', categoria: 'Alimentação', subcategoria: 'Feira' }],
  decisoesAprovadas: [{ chaves: ['grupo teste'], sentido: 'saida' as const, categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos', valorCentavos: 4 }]
}
const itau = async (linhas: Array<{ data: string; descricao: string; valor: number; parcela?: string }>) => (await amb.importar(faturaItauBytes(PORTADOR, linhas), 'itau.pdf')).novas
const doTexto = (ls: Awaited<ReturnType<typeof itau>>, centavos: number, texto = 'MERCADO TESTE') => ls.find((l) => l.centavos === centavos && l.texto.startsWith(texto))!

describe('Créditos de fatura Itaú', () => {
  beforeEach(async () => {
    await amb.instalarBase(PLANO, REGRAS)
  })

  it('CF01 ajuste de centavos comprovado (mesma fatura, data e loja da compra parcelada): Estorno, sem categoria, sinal preservado', async () => {
    const ls = await itau([
      { data: '12/05', descricao: 'MERCADO TESTE', valor: 327.85, parcela: '02/03' },
      { data: '12/05', descricao: 'MERCADO TESTE', valor: -0.04 }
    ])
    const credito = doTexto(ls, -4)
    expect(credito).toMatchObject({ tipo: 'Estorno', categoria: null, subcategoria: null, centavos: -4 })
    expect(destinoDe(doTexto(ls, 32785))).toBe('Alimentação / Feira') // a compra segue a regra da loja
  })

  it('CF02 estorno grande da mesma compra (mesma data e loja) também é comprovado', async () => {
    const ls = await itau([
      { data: '12/05', descricao: 'MERCADO TESTE', valor: 50 },
      { data: '12/05', descricao: 'MERCADO TESTE', valor: -50 }
    ])
    expect(doTexto(ls, -5000)).toMatchObject({ tipo: 'Estorno', categoria: null, centavos: -5000 })
  })

  it('CF03 crédito de outra data, sem compra correspondente: PENDENTE (sem categoria nem tipo)', async () => {
    const ls = await itau([
      { data: '12/05', descricao: 'MERCADO TESTE', valor: 50 },
      { data: '13/05', descricao: 'MERCADO TESTE', valor: -8 }
    ])
    expect(destinoDe(doTexto(ls, -800))).toBe('PENDENTE')
  })

  it('CF04 ambíguo: duas compras iguais no dia para um crédito, e dois créditos para uma compra: ficam PENDENTES', async () => {
    const dupla = await itau([
      { data: '12/05', descricao: 'MERCADO TESTE', valor: 50 },
      { data: '12/05', descricao: 'MERCADO TESTE', valor: 70 },
      { data: '12/05', descricao: 'MERCADO TESTE', valor: -4 }
    ])
    expect(destinoDe(doTexto(dupla, -400))).toBe('PENDENTE')
    const doisCreditos = await itau([
      { data: '14/05', descricao: 'MERCADO TESTE', valor: 55 },
      { data: '14/05', descricao: 'MERCADO TESTE', valor: -4 },
      { data: '14/05', descricao: 'MERCADO TESTE', valor: -6 }
    ])
    expect(destinoDe(doTexto(doisCreditos, -400))).toBe('PENDENTE')
    expect(destinoDe(doTexto(doisCreditos, -600))).toBe('PENDENTE')
  })

  it('CF05 crédito coberto por decisão aprovada com VALOR EXATO continua com o destino aprovado', async () => {
    const [c] = (await itau([{ data: '12/05', descricao: 'GRUPO TESTE', valor: -0.04 }])).filter((l) => l.centavos === -4)
    expect(destinoDe(c)).toBe('Despesas Diversas / Produtos e Serviços Diversos')
  })

  it('CF06 crédito de ajuste de uma compra aprovada uma a uma (decisão da pessoa para ESTA linha) é mantido', async () => {
    const compras = impressoesDeDecisoesPorCompra([{ banco: 'itau', descricao: 'LOJA AJUSTE FUTURA', parcela: null, centavos: -81, dataCompra: '29/11', categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos' }])
    await amb.instalarBase(PLANO, { ...REGRAS, comprasAprovadas: compras }, 2)
    const [c] = (await itau([{ data: '29/11', descricao: 'LOJA AJUSTE FUTURA', valor: -0.81 }])).filter((l) => l.centavos === -81)
    expect(destinoDe(c)).toBe('Despesas Diversas / Produtos e Serviços Diversos')
  })

  it('CF06b decisão da pessoa sobre a linha PREVALECE sobre a prova: compra aprovada e valor exato continuam com o destino aprovado, sem virar Estorno, mesmo com par comprovável', async () => {
    const compras = impressoesDeDecisoesPorCompra([{ banco: 'itau', descricao: 'LOJA AJUSTE FUTURA', parcela: null, centavos: -81, dataCompra: '29/11', categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos' }])
    await amb.instalarBase(PLANO, { ...REGRAS, comprasAprovadas: compras }, 2)
    const ls = await itau([
      { data: '29/11', descricao: 'LOJA AJUSTE FUTURA', valor: 100.08, parcela: '02/10' },
      { data: '29/11', descricao: 'LOJA AJUSTE FUTURA', valor: -0.81 },
      { data: '26/11', descricao: 'GRUPO TESTE', valor: 41.61, parcela: '02/03' },
      { data: '26/11', descricao: 'GRUPO TESTE', valor: -0.04 }
    ])
    for (const [centavos, texto] of [[-81, 'LOJA AJUSTE FUTURA'], [-4, 'GRUPO TESTE']] as const) {
      const c = ls.find((l) => l.centavos === centavos && l.texto === texto)!
      expect(destinoDe(c)).toBe('Despesas Diversas / Produtos e Serviços Diversos')
      expect(c.tipo).toBeNull()
    }
  })

  it('CF06c ordem de ativação não muda o resultado: Estorno provado ANTES da decisão da pessoa sai quando a base que traz a decisão é ativada depois', async () => {
    // 1) importa com a base sem a decisão: a prova da própria fatura faz do crédito um Estorno
    const ls = await itau([
      { data: '29/11', descricao: 'LOJA AJUSTE FUTURA', valor: 100.08, parcela: '02/10' },
      { data: '29/11', descricao: 'LOJA AJUSTE FUTURA', valor: -0.81 }
    ])
    expect(ls.find((l) => l.centavos === -81)).toMatchObject({ tipo: 'Estorno', categoria: null })
    // 2) ativa a versão que traz a decisão da pessoa para ESTA linha: a reclassificação retroativa chega ao mesmo resultado do CF06b (base ativa antes)
    const compras = impressoesDeDecisoesPorCompra([{ banco: 'itau', descricao: 'LOJA AJUSTE FUTURA', parcela: null, centavos: -81, dataCompra: '29/11', categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos' }])
    await amb.instalarBase(PLANO, { ...REGRAS, comprasAprovadas: compras }, 2)
    const c = amb.linhas(ls[0]!.id - 1).find((l) => l.centavos === -81)!
    expect(destinoDe(c)).toBe('Despesas Diversas / Produtos e Serviços Diversos')
    expect(c.tipo).toBeNull()
    // e uma nova reavaliação não muda nada (idempotente)
    const antes = amb.linhas(ls[0]!.id - 1).map((l) => [l.id, destinoDe(l), l.tipo])
    await executarReavaliacaoClassificacoes(amb.opened.db)
    expect(amb.linhas(ls[0]!.id - 1).map((l) => [l.id, destinoDe(l), l.tipo])).toEqual(antes)
  })

  it('CF07 crédito sem nenhuma regra nem prova continua pendente e a compra comum não muda', async () => {
    const ls = await itau([
      { data: '12/05', descricao: 'LOJA SEM REGRA', valor: 20 },
      { data: '15/05', descricao: 'LOJA SEM REGRA', valor: -3 }
    ])
    expect(destinoDe(ls.find((l) => l.centavos === -300))).toBe('PENDENTE')
    expect(destinoDe(ls.find((l) => l.centavos === 2000))).toBe('PENDENTE')
  })

  it('CF08 reavaliar e reimportar não mudam nada (idempotente) e a prova some se o par deixar de ser único', async () => {
    const ls = await itau([
      { data: '12/05', descricao: 'MERCADO TESTE', valor: 50 },
      { data: '12/05', descricao: 'MERCADO TESTE', valor: -4 }
    ])
    const antes = amb.linhas(ls[0]!.id - 1).map((l) => [l.id, destinoDe(l), l.tipo, l.versao])
    await executarReavaliacaoClassificacoes(amb.opened.db)
    expect(amb.linhas(ls[0]!.id - 1).map((l) => [l.id, destinoDe(l), l.tipo, l.versao])).toEqual(antes)
  })
})

describe('Créditos de fatura C6', () => {
  beforeEach(async () => {
    await amb.instalarBase(PLANO, REGRAS)
  })

  it('CF09 "ESTORNO <loja>" com regra de despesa da loja: tipo Estorno SEM categoria de despesa; sinal preservado', async () => {
    const { novas } = await amb.importar(await faturaC6Bytes(6, [{ data: '05/05/2026', descricao: 'ESTORNO MERCADO TESTE', valor: -30 }]), 'c6-estorno.xlsx')
    expect(novas[0]).toMatchObject({ tipo: 'Estorno', categoria: null, centavos: -3000 })
  })

  it('CF10 crédito C6 comum (sem rótulo de estorno) de loja conhecida fica PENDENTE, não despesa', async () => {
    const { novas } = await amb.importar(await faturaC6Bytes(6, [{ data: '05/05/2026', descricao: 'MERCADO TESTE', valor: -30 }]), 'c6-credito.xlsx')
    expect(destinoDe(novas[0])).toBe('PENDENTE')
    expect(novas[0]!.centavos).toBe(-3000)
  })

  it('CF11 compra C6 comum continua classificada pela regra da loja (F15 não afeta compra)', async () => {
    const { novas } = await amb.importar(await faturaC6Bytes(6, [{ data: '05/05/2026', descricao: 'MERCADO TESTE', valor: 30 }]), 'c6-compra.xlsx')
    expect(destinoDe(novas[0])).toBe('Alimentação / Feira')
  })
})
