import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AmbienteFuturo, destinoDe } from '../helpers/ambiente-futuro.js'
import { faturaC6Bytes, faturaSantanderBytes } from '../helpers/documentos-futuros.js'
import { impressoesDeDecisoesPorCompra } from '../../app/application/gerar-base-conhecimento.js'
import { criarCategoriaIpc, excluirCategoriaIpc, listarCategoriasIpc, renomearCategoriaGestaoIpc, desfazerRenomeacaoCategoriaIpc, listarAliasesCategoriaIpc } from '../../app/application/categorias-editaveis.js'

/**
 * Categorias criadas, renomeadas e excluídas pelo usuário valem nas classificações FUTURAS (pacote, decisão aprovada, regra de cartão, emissor, regra aprendida e compra decidida)
 * sobrevivem a fechar/reabrir, a reinstalar a mesma versão, a um pacote NOVO e a reverter a base, e nunca deixam uma classificação com nome que deixou de existir. Documentos sintéticos; nomes inventados.
 */
const PLANO = [
  { categoria: 'Alimentação', subcategoria: 'Feira' },
  { categoria: 'Alimentação', subcategoria: 'Lanche' },
  { categoria: 'Alimentação', subcategoria: 'Restaurante' },
  { categoria: 'Investimento', subcategoria: 'Cotas Gouveias' },
  { categoria: 'Compras', subcategoria: 'Loja' },
  { categoria: 'Compras', subcategoria: 'Outra' },
  { categoria: 'Casa', subcategoria: 'Manutenção' }
]
const RENOMEAR_FEIRA = { de: { categoria: 'Alimentação', subcategoria: 'Feira' }, para: { categoria: 'Alimentação', subcategoria: 'Hortifruti' } }
const HORTIFRUTI = 'Alimentação / Hortifruti'

const REGRAS = {
  tabRegras: [{ palavraChave: 'mercado auditoria', categoria: 'Alimentação', subcategoria: 'Feira' }],
  decisoesAprovadas: [{ chaves: ['atacado auditoria'], sentido: 'saida' as const, categoria: 'Alimentação', subcategoria: 'Feira' }]
}

let amb: AmbienteFuturo
beforeEach(async () => {
  amb = await new AmbienteFuturo('categorias').abrir()
})
afterEach(async () => {
  expect(await amb.categoriasForaDaTaxonomia(), 'toda classificação gravada pertence à taxonomia efetiva').toEqual([])
  await amb.fechar()
})

const c6 = async (mes: number, descricao: string, valor: number) =>
  (await amb.importar(await faturaC6Bytes(mes, [{ data: `05/${String(mes - 1).padStart(2, '0')}/2026`, descricao, valor }]), `c6-${mes}-${descricao}.xlsx`)).novas[0]!
const renomear = async (r = RENOMEAR_FEIRA) => expect(await renomearCategoriaGestaoIpc(amb.opened.db, r as any)).toMatchObject({ ok: true })

describe('Categorias criadas, renomeadas e excluídas', () => {
  it('P01 categoria criada: sobrevive a fechar/reabrir e a regra aprendida para ela aplica no mês seguinte', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    expect(await criarCategoriaIpc(amb.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Ração' } as any)).toEqual({ ok: true })
    await amb.corrigir(await c6(6, 'PETSHOP FUTURO', 30), 'Pets', 'Ração')
    await amb.abrir()
    expect((await listarCategoriasIpc(amb.opened.db, 'despesas')).some((x: any) => x.categoria === 'Pets' && x.subcategoria === 'Ração')).toBe(true)
    expect(destinoDe(await c6(7, 'PETSHOP FUTURO', 33))).toBe('Pets / Ração')
  })

  it('P02 categoria criada + regra aprendida: um pacote NOVO (v2) não as perde', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    await criarCategoriaIpc(amb.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Ração' } as any)
    const antiga = await c6(6, 'PETSHOP FUTURO', 30)
    await amb.corrigir(antiga, 'Pets', 'Ração')
    await amb.instalarBase(PLANO, { ...REGRAS, tabRegras: [...REGRAS.tabRegras, { palavraChave: 'padaria auditoria', categoria: 'Alimentação', subcategoria: 'Lanche' }] }, 2)
    await amb.abrir()
    expect(destinoDe(amb.linha(antiga.id))).toBe('Pets / Ração')
    expect(destinoDe(await c6(7, 'PETSHOP FUTURO', 33))).toBe('Pets / Ração')
  })

  it('P04 renomear: compras antigas e a taxonomia continuam renomeadas depois de fechar e reabrir', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    const antiga = await c6(6, 'MERCADO AUDITORIA', 40)
    expect(destinoDe(antiga)).toBe('Alimentação / Feira')
    await renomear()
    await amb.abrir()
    expect(destinoDe(amb.linha(antiga.id))).toBe(HORTIFRUTI)
    const tax = (await listarCategoriasIpc(amb.opened.db, 'despesas')).filter((x: any) => x.categoria === 'Alimentação').map((x: any) => x.subcategoria)
    expect(tax).toContain('Hortifruti')
    expect(tax).not.toContain('Feira')
  })

  it('P05 renomear: reinstalar a MESMA versão é no-op e não ressuscita o nome antigo', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    const antiga = await c6(6, 'MERCADO AUDITORIA', 40)
    await renomear()
    expect(await amb.instalarBase(PLANO, REGRAS)).toMatchObject({ resultado: 'ja-ativa' })
    expect(destinoDe(amb.linha(antiga.id))).toBe(HORTIFRUTI)
    expect(amb.linha(antiga.id).versao).toBeGreaterThan(0)
  })

  it('P06 renomear: um pacote NOVO (v2) mantém as compras antigas com o nome novo, sem nova versão de classificação (idempotente)', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    const antiga = await c6(6, 'MERCADO AUDITORIA', 40)
    await renomear()
    const versaoAntes = amb.linha(antiga.id).versao
    await amb.instalarBase(PLANO, REGRAS, 2)
    expect(destinoDe(amb.linha(antiga.id))).toBe(HORTIFRUTI)
    expect(amb.linha(antiga.id).versao).toBe(versaoAntes)
  })

  it('P07 renomear: reverter a base não reverte o nome', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    await amb.instalarBase(PLANO, REGRAS, 2)
    const antiga = await c6(6, 'MERCADO AUDITORIA', 40)
    await renomear()
    await amb.reverterBase()
    expect(destinoDe(amb.linha(antiga.id))).toBe(HORTIFRUTI)
  })

  it('P08 renomear: compra NOVA classificada por regra do pacote já usa o nome novo', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    await renomear()
    await amb.abrir()
    expect(destinoDe(await c6(7, 'MERCADO AUDITORIA', 41))).toBe(HORTIFRUTI)
  })

  it('P09 renomear: compra NOVA classificada por decisão aprovada já usa o nome novo', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    await renomear()
    expect(destinoDe(await c6(7, 'ATACADO AUDITORIA 12', 41))).toBe(HORTIFRUTI)
  })

  it('P10 renomear: compra NOVA no cartão com regra de aporte (6161) usa o nome novo do destino', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    expect(await renomearCategoriaGestaoIpc(amb.opened.db, { de: { categoria: 'Investimento', subcategoria: 'Cotas Gouveias' }, para: { categoria: 'Investimento', subcategoria: 'Obra Gouveias' } } as any)).toMatchObject({ ok: true })
    const fatura = faturaSantanderBytes({ vencimento: '10/07/2026', periodo: '01/06/2026 a 28/06/2026', cartoes: [{ titular: 'PESSOA A', cartao: '5228 XXXX XXXX 6161', despesas: [{ data: '02/06', descricao: 'MADEIREIRA FUTURA', valor: 120 }] }] })
    const [compra] = (await amb.importar(fatura, 'fatura-6161.pdf')).novas.filter((l) => l.texto === 'MADEIREIRA FUTURA')
    expect(destinoDe(compra)).toBe('Investimento / Obra Gouveias')
    expect(compra!.tipo).toBe('AporteInvestimento')
  })

  it('P12 renomear: regra aprendida e a categoria do usuário apontam para o nome novo', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    await amb.corrigir(await c6(6, 'LOJA APRENDIDA', 20), 'Alimentação', 'Lanche')
    expect(await renomearCategoriaGestaoIpc(amb.opened.db, { de: { categoria: 'Alimentação', subcategoria: 'Lanche' }, para: { categoria: 'Alimentação', subcategoria: 'Lanches e Petiscos' } } as any)).toMatchObject({ ok: true })
    await amb.abrir()
    expect(destinoDe(await c6(7, 'LOJA APRENDIDA', 22))).toBe('Alimentação / Lanches e Petiscos')
  })

  it('P13 renomear: compra NOVA decidida por compra aprovada (plano de parcelas) usa o nome novo', async () => {
    const compras = impressoesDeDecisoesPorCompra([{ banco: 'c6', descricao: 'LOJA PARCELADA', parcela: { atual: 1, total: 4 }, centavos: 5000, dataCompra: '05/04', categoria: 'Alimentação', subcategoria: 'Feira', estenderParcelas: true }])
    await amb.instalarBase(PLANO, { comprasAprovadas: compras })
    await renomear()
    const proxima = (await amb.importar(await faturaC6Bytes(8, [{ data: '05/04/2026', descricao: 'LOJA PARCELADA', valor: 50, parcela: '3/4' }]), 'c6-parcela.xlsx')).novas[0]!
    expect(destinoDe(proxima)).toBe(HORTIFRUTI)
  })

  it('P15 desfazer a renomeação: o nome original volta nas compras novas e antigas', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    const antiga = await c6(6, 'MERCADO AUDITORIA', 40)
    await renomear()
    const [alias] = await listarAliasesCategoriaIpc(amb.opened.db)
    expect(await desfazerRenomeacaoCategoriaIpc(amb.opened.db, alias!.id)).toMatchObject({ ok: true })
    expect(destinoDe(amb.linha(antiga.id))).toBe('Alimentação / Feira')
    expect(destinoDe(await c6(7, 'MERCADO AUDITORIA', 41))).toBe('Alimentação / Feira')
  })

  it('P16 excluir: categoria do usuário sem uso sai; em uso e do padrão/pacote são protegidas', async () => {
    await amb.instalarBase(PLANO, REGRAS)
    await criarCategoriaIpc(amb.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' } as any)
    await criarCategoriaIpc(amb.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Vacina' } as any)
    await amb.corrigir(await c6(6, 'VET FUTURO', 50), 'Pets', 'Vacina')
    expect(await excluirCategoriaIpc(amb.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' } as any)).toEqual({ ok: true })
    expect(await excluirCategoriaIpc(amb.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Vacina' } as any)).toMatchObject({ ok: false, codigo: 'em-uso' })
    expect(await excluirCategoriaIpc(amb.opened.db, { dominio: 'despesas', categoria: 'Alimentação', subcategoria: 'Feira' } as any)).toMatchObject({ ok: false, codigo: 'somente-leitura' })
  })

  it('compra decidida e salário: renomear "Receitas/Salário" não quebra o salário identificado (nome canônico preservado na leitura)', async () => {
    await amb.instalarBase([...PLANO, { categoria: 'Receitas', subcategoria: 'Salário' }], REGRAS)
    expect(await renomearCategoriaGestaoIpc(amb.opened.db, { de: { categoria: 'Receitas', subcategoria: 'Salário' }, para: { categoria: 'Receitas', subcategoria: 'Remuneração' } } as any)).toMatchObject({ ok: true })
    const { resumirSalarioIdentificado } = await import('../../app/domain/fluxo-financeiro.js')
    const r = resumirSalarioIdentificado([{ origemTipo: "lancamento-santander", centavos: 500000, tipoEconomico: null, categoria: "Receitas", subcategoria: "Remuneração" } as any], { categoria: "Receitas", subcategoria: "Remuneração" })
    expect(r.quantidade).toBe(1)
  })
})
