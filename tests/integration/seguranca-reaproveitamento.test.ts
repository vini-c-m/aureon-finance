import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AmbienteFuturo, destinoDe } from '../helpers/ambiente-futuro.js'
import { extratoC6Bytes, extratoSantanderBytes, faturaC6Bytes, faturaItauBytes, faturaSantanderBytes } from '../helpers/documentos-futuros.js'
import { cartoesNovosSantanderIpc, decidirCartaoNovoSantanderIpc } from '../../app/application/cartao-novo-santander.js'
import { obterRevisaoLote } from '../../app/application/revisao-lote-classificacao.js'

/**
 * Segurança do reaproveitamento futuro. Documentos sintéticos; nomes e valores inventados.
 * Crédito de fatura sem prova nunca herda uma regra declarada para SAÍDA (nem de Investimento, família que a trava F6 aceita em crédito).
 */
const PLANO = [
  { categoria: 'Alimentação', subcategoria: 'Feira' },
  { categoria: 'Investimento', subcategoria: 'Obra Teste' },
  { categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos' },
  { categoria: 'Receitas', subcategoria: 'Restituições, Estornos e Devoluções' }
]
const PORTADOR = 'PESSOA TESTE(final1111)'

let amb: AmbienteFuturo
beforeEach(async () => {
  amb = await new AmbienteFuturo('caso58').abrir()
})
afterEach(async () => {
  expect(await amb.categoriasForaDaTaxonomia()).toEqual([])
  await amb.fechar()
})

describe('Crédito de fatura × regra de saída', () => {
  const REGRAS = {
    decisoesAprovadas: [
      { chaves: ['construtora teste'], sentido: 'saida' as const, categoria: 'Investimento', subcategoria: 'Obra Teste' },
      { chaves: ['grupo teste'], sentido: 'saida' as const, categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos', valorCentavos: 4 },
      { chaves: ['loja devolve'], categoria: 'Receitas', subcategoria: 'Restituições, Estornos e Devoluções' }
    ]
  }
  beforeEach(async () => {
    await amb.instalarBase(PLANO, REGRAS)
  })

  it('R1a Itaú: crédito sem compra correspondente numa loja com regra de SAÍDA de Investimento fica PENDENTE; a compra segue a regra', async () => {
    const { novas } = await amb.importar(faturaItauBytes(PORTADOR, [
      { data: '10/05', descricao: 'CONSTRUTORA TESTE', valor: 500 },
      { data: '14/05', descricao: 'CONSTRUTORA TESTE', valor: -1.45 }
    ]), 'itau.pdf')
    expect(destinoDe(novas.find((l) => l.centavos === -145))).toBe('PENDENTE')
    expect(destinoDe(novas.find((l) => l.centavos === 50000))).toBe('Investimento / Obra Teste')
  })

  it('R1b C6: crédito comum de loja com regra de SAÍDA de Investimento fica PENDENTE', async () => {
    const { novas } = await amb.importar(await faturaC6Bytes(6, [{ data: '05/05/2026', descricao: 'CONSTRUTORA TESTE', valor: -12 }]), 'c6.xlsx')
    expect(destinoDe(novas[0])).toBe('PENDENTE')
    expect(novas[0]!.centavos).toBe(-1200)
  })

  it('R1c decisão aprovada de VALOR EXATO para o crédito continua valendo (decisão da pessoa, não inferência)', async () => {
    const { novas } = await amb.importar(faturaItauBytes(PORTADOR, [{ data: '12/05', descricao: 'GRUPO TESTE', valor: -0.04 }]), 'itau.pdf')
    expect(destinoDe(novas.find((l) => l.centavos === -4))).toBe('Despesas Diversas / Produtos e Serviços Diversos')
  })

  it('R1e decisão aprovada SEM sentido mas de APORTE (natureza AporteInvestimento) não vale num crédito de fatura sem prova; a compra continua aporte', async () => {
    await amb.instalarBase(PLANO, { decisoesAprovadas: [...REGRAS.decisoesAprovadas, { chaves: ['loja aporte'], categoria: 'Investimento', subcategoria: 'Obra Teste', natureza: 'AporteInvestimento' as const }] }, 2)
    const { novas } = await amb.importar(faturaItauBytes(PORTADOR, [
      { data: '10/05', descricao: 'LOJA APORTE', valor: 300 },
      { data: '18/05', descricao: 'LOJA APORTE', valor: -1.43 }
    ]), 'itau.pdf')
    expect(destinoDe(novas.find((l) => l.centavos === -143))).toBe('PENDENTE')
    expect(destinoDe(novas.find((l) => l.centavos === 30000))).toBe('Investimento / Obra Teste')
  })

  it('R1d regra SEM sentido de família de crédito (Receitas) continua valendo no crédito de fatura', async () => {
    const { novas } = await amb.importar(faturaItauBytes(PORTADOR, [{ data: '12/05', descricao: 'LOJA DEVOLVE', valor: -20 }]), 'itau.pdf')
    expect(destinoDe(novas.find((l) => l.centavos === -2000))).toBe('Receitas / Restituições, Estornos e Devoluções')
  })
})

describe('Homônimos de contraparte aprovada', () => {
  const PLANO_PIX = [...PLANO, { categoria: 'Despesas Diversas', subcategoria: 'Doação' }]
  const CORTADO = 'BELTRANA EXEMPLAR DE SANT' // 25: largura do corte do extrato Santander
  const INTEIRO = 'BELTRANA EXEMPLAR DE SANTOS'
  const santander = async (complemento: string, valor = -40) => (await amb.importar(extratoSantanderBytes(5, [{ dia: 5, descricao: 'PIX ENVIADO', complemento, valor }]), 'extrato.pdf')).novas[0]
  const c6 = async (nome: string, valor = -40) => (await amb.importar(await extratoC6Bytes([{ data: '05/05/2026', titulo: `Pix enviado para ${nome}`, descricao: 'TRANSF ENVIADA PIX', valor }]), 'c6.xlsx')).novas[0]

  it('R3a aprovação de nome CORTADO: o mesmo nome cortado no Santander casa; um nome INTEIRO mais longo no C6 (possível homônimo) NÃO casa', async () => {
    await amb.instalarBase(PLANO_PIX, { contrapartesAprovadas: [{ nomes: [CORTADO.toLowerCase()], sentido: 'saida', categoria: 'Despesas Diversas', subcategoria: 'Doação' }] })
    expect(destinoDe(await santander(CORTADO))).toBe('Despesas Diversas / Doação')
    expect(destinoDe(await c6(INTEIRO))).not.toBe('Despesas Diversas / Doação')
    expect(destinoDe(await c6(`${INTEIRO} XAVIER`))).not.toBe('Despesas Diversas / Doação')
  })

  it('R3b aprovação de nome INTEIRO: o Santander que cortou o nome em 25 casa (o documento cortou); C6 só com o nome igual', async () => {
    await amb.instalarBase(PLANO_PIX, { contrapartesAprovadas: [{ nomes: [INTEIRO.toLowerCase()], sentido: 'saida', categoria: 'Despesas Diversas', subcategoria: 'Doação' }] })
    expect(destinoDe(await santander(CORTADO))).toBe('Despesas Diversas / Doação')
    expect(destinoDe(await c6(INTEIRO))).toBe('Despesas Diversas / Doação')
    expect(destinoDe(await c6(`${INTEIRO} XAVIER`))).not.toBe('Despesas Diversas / Doação')
  })

  it('R3c nome curto (<25) segue exigindo igualdade em qualquer origem', async () => {
    await amb.instalarBase(PLANO_PIX, { contrapartesAprovadas: [{ nomes: ['fulana exemplo'], sentido: 'saida', categoria: 'Despesas Diversas', subcategoria: 'Doação' }] })
    expect(destinoDe(await santander('FULANA EXEMPLO'))).toBe('Despesas Diversas / Doação')
    expect(destinoDe(await santander('FULANA EXEMPLO SOUZA'))).not.toBe('Despesas Diversas / Doação')
  })
})

describe('Cartão novo na fatura Santander (D1: nunca presumir substituição)', () => {
  const PLANO_CARTAO = [...PLANO, { categoria: 'Investimento', subcategoria: 'Cotas Gouveias' }]
  const REGRAS = { tabRegras: [{ palavraChave: 'mercado teste', categoria: 'Alimentação', subcategoria: 'Feira' }] }
  const TITULAR = 'PESSOA TESTE A'
  const fatura = async (mes: number, cartoes: Array<{ cartao: string; despesas: Array<{ data: string; descricao: string; valor: number }> }>, produto = 'BLACK MASTERCARD') =>
    (await amb.importar(faturaSantanderBytes({ produto, vencimento: `15/${String(mes + 1).padStart(2, '0')}/2026`, periodo: `01/${String(mes).padStart(2, '0')}/2026 a 28/${String(mes).padStart(2, '0')}/2026`, cartoes: cartoes.map((c) => ({ titular: TITULAR, cartao: `5228 XXXX XXXX ${c.cartao}`, despesas: c.despesas })) }), `santander-${mes}.pdf`)).novas
  const doValor = (ls: Array<{ centavos: number }>, c: number) => ls.find((l) => l.centavos === c) as Parameters<typeof destinoDe>[0]

  beforeEach(async () => {
    await amb.instalarBase(PLANO_CARTAO, REGRAS)
    // o cartão de aporte (regra de abertura 6161) aparece no produto: é ele que ancora "possível regra especial"
    await fatura(3, [{ cartao: '6161', despesas: [{ data: '05/03', descricao: 'CONSTRUTORA TESTE', valor: 900 }] }])
  })

  it('R2a compra num cartão SEM regra no mesmo produto do cartão de aporte recebe a classificação normal de loja, nunca aporte presumido, e o cartão aparece para decisão', async () => {
    const ls = await fatura(5, [{ cartao: '0001', despesas: [{ data: '10/05', descricao: 'MERCADO TESTE', valor: 70 }, { data: '11/05', descricao: 'CONSTRUTORA TESTE', valor: 1200 }] }])
    expect(destinoDe(doValor(ls, 7000))).toBe('Alimentação / Feira')
    expect(destinoDe(doValor(ls, 120000))).toBe('PENDENTE') // sem regra de loja: continua sem classificação, como qualquer compra
    const lista = await cartoesNovosSantanderIpc(amb.opened.db)
    expect(lista).toMatchObject({ estado: 'ok', cartoes: [{ cartao: '0001', produto: 'black mastercard', compras: 2, totalCentavos: 127000 }] })
    expect(JSON.stringify(lista)).not.toContain(TITULAR) // nenhum nome sai por IPC
  })

  it('R2b "substitui o 6161": as compras do cartão novo viram aporte; a próxima fatura já é classificada; a regra fica registrada com histórico', async () => {
    const ls = await fatura(5, [{ cartao: '0001', despesas: [{ data: '10/05', descricao: 'MERCADO TESTE', valor: 70 }] }])
    expect(await decidirCartaoNovoSantanderIpc(amb.opened.db, { cartao: '0001', decisao: 'substitui', cartaoAnterior: '6161' })).toMatchObject({ resultado: 'registrada', tratamento: 'aporte-cotas-gouveias', reclassificadasPeloCartao: 1 })
    expect(amb.linha(doValor(ls, 7000)!.id)).toMatchObject({ categoria: 'Investimento', subcategoria: 'Cotas Gouveias', tipo: 'AporteInvestimento' })
    expect((await cartoesNovosSantanderIpc(amb.opened.db)) as { cartoes: unknown[] }).toMatchObject({ cartoes: [] })
    const seguinte = await fatura(6, [{ cartao: '0001', despesas: [{ data: '10/06', descricao: 'MERCADO TESTE', valor: 71 }] }])
    expect(destinoDe(doValor(seguinte, 7100))).toBe('Investimento / Cotas Gouveias')
    const hist = amb.opened.sqlite.prepare("SELECT evento, tratamento_novo t, motivo FROM regra_cartao_historico WHERE cartao = '0001'").all() as Array<{ evento: string; t: string; motivo: string }>
    expect(hist).toEqual([{ evento: 'registrada', t: 'aporte-cotas-gouveias', motivo: expect.stringContaining('substitui o cartão 6161') }])
  })

  it('R2c "cartão de consumo": as compras seguem as regras de loja de sempre', async () => {
    const ls = await fatura(5, [{ cartao: '0001', despesas: [{ data: '10/05', descricao: 'MERCADO TESTE', valor: 70 }] }])
    expect(await decidirCartaoNovoSantanderIpc(amb.opened.db, { cartao: '0001', decisao: 'consumo' })).toMatchObject({ resultado: 'registrada', tratamento: 'consumo' })
    expect(destinoDe(amb.linha(doValor(ls, 7000)!.id))).toBe('Alimentação / Feira')
  })

  it('R2d cartão de OUTRO produto (sem cartão especial nele) segue a classificação normal — nada fica retido', async () => {
    const ls = await fatura(5, [{ cartao: '0002', despesas: [{ data: '10/05', descricao: 'MERCADO TESTE', valor: 70 }] }], 'UNIQUE VISA')
    expect(destinoDe(doValor(ls, 7000))).toBe('Alimentação / Feira')
    expect(await cartoesNovosSantanderIpc(amb.opened.db)).toMatchObject({ estado: 'ok', cartoes: [] })
  })

  it('R2e decisões inválidas são recusadas sem gravar nada (cartão que não está pendente, anterior sem regra, formato errado)', async () => {
    await fatura(5, [{ cartao: '0001', despesas: [{ data: '10/05', descricao: 'MERCADO TESTE', valor: 70 }] }])
    expect(await decidirCartaoNovoSantanderIpc(amb.opened.db, { cartao: '4321', decisao: 'consumo' })).toEqual({ resultado: 'cartao-nao-pendente' })
    expect(await decidirCartaoNovoSantanderIpc(amb.opened.db, { cartao: '0001', decisao: 'substitui', cartaoAnterior: '7777' })).toEqual({ resultado: 'cartao-anterior-sem-regra' })
    expect(await decidirCartaoNovoSantanderIpc(amb.opened.db, { cartao: 'abc', decisao: 'consumo' })).toEqual({ resultado: 'invalida' })
    expect(amb.opened.sqlite.prepare("SELECT COUNT(*) FROM regra_cartao WHERE cartao IN ('0001','4321')").pluck().get()).toBe(0)
  })

  it('R2f classificação MANUAL de uma compra do cartão sem resposta é preservada depois da decisão do cartão', async () => {
    const ls = await fatura(5, [{ cartao: '0001', despesas: [{ data: '10/05', descricao: 'MERCADO TESTE', valor: 70 }] }])
    await amb.corrigir(doValor(ls, 7000)!, 'Despesas Diversas', 'Produtos e Serviços Diversos', { soDestaVez: true })
    await decidirCartaoNovoSantanderIpc(amb.opened.db, { cartao: '0001', decisao: 'substitui', cartaoAnterior: '6161' })
    expect(destinoDe(amb.linha(doValor(ls, 7000)!.id))).toBe('Despesas Diversas / Produtos e Serviços Diversos')
  })
})

describe('Sugestão em 1 clique nunca induz despesa num crédito de fatura', () => {
  it('histórico fraco de COMPRA pré-seleciona a compra nova da loja, mas não o crédito da mesma loja (sentido indefinido)', async () => {
    await amb.instalarBase(PLANO, { historico: [{ palavraChave: 'LOJA HIST TESTE', categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos', sentido: 'saida', ancora: 'compra-unica' }] })
    await amb.importar(faturaItauBytes(PORTADOR, [
      { data: '10/05', descricao: 'LOJA HIST TESTE', valor: 50 },
      { data: '20/05', descricao: 'LOJA HIST TESTE', valor: -3 }
    ]), 'itau.pdf')
    const r = (await obterRevisaoLote(amb.opened.db, {})) as unknown as { grupos: Array<{ rotulo: string; sentido: string; sugestao: { fonte: string } | null }> }
    const daLoja = r.grupos.filter((g) => /LOJA HIST TESTE/i.test(g.rotulo))
    expect(daLoja.find((g) => g.sentido === 'saida')?.sugestao).toMatchObject({ fonte: 'historico-do-cliente' })
    expect(daLoja.find((g) => g.sentido === 'indefinido')?.sugestao ?? null).toBeNull()
  })
})
