import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AmbienteFuturo, destinoDe } from '../helpers/ambiente-futuro.js'
import { faturaC6Bytes, faturaSantanderBytes } from '../helpers/documentos-futuros.js'
import { aplicarDecisoesExportadas, impressoesDeDecisoesPorCompra } from '../../app/application/gerar-base-conhecimento.js'
import { exportarDecisoesDoAplicativo } from '../../app/application/exportar-decisoes-base.js'
import { criarCategoriaIpc, listarAliasesCategoriaIpc, listarCategoriasIpc, renomearCategoriaGestaoIpc } from '../../app/application/categorias-editaveis.js'
import { montarBaseConhecimento } from '../../app/domain/base-conhecimento.js'

/**
 * As personalizações de categoria do usuário (categorias criadas e renomeadas) viajam no M4: exportar de uma cópia, gerar o pacote seguinte e instalar numa instalação LIMPA reaplica
 * regra aprendida, compra decidida, categoria criada e renomeação. Nada é descartado sem aviso; alias local vence o do pacote; instalar duas vezes é idempotente; um pacote sem esses campos (v8) continua válido.
 */
const PLANO = [
  { categoria: 'Alimentação', subcategoria: 'Feira' },
  { categoria: 'Alimentação', subcategoria: 'Lanche' },
  { categoria: 'Compras', subcategoria: 'Loja' }
]
const BASE_DESPESAS = { planoDeContas: PLANO, historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [] }
const REGRAS = { tabRegras: [{ palavraChave: 'mercado auditoria', categoria: 'Alimentação', subcategoria: 'Feira' }] }

let origem: AmbienteFuturo
let destinoAmb: AmbienteFuturo
beforeEach(async () => {
  origem = await new AmbienteFuturo('m4-origem').abrir()
  destinoAmb = await new AmbienteFuturo('m4-destino').abrir()
})
afterEach(async () => {
  expect(await origem.categoriasForaDaTaxonomia()).toEqual([])
  expect(await destinoAmb.categoriasForaDaTaxonomia()).toEqual([])
  await origem.fechar()
  await destinoAmb.fechar()
})

const c6 = async (amb: AmbienteFuturo, mes: number, descricao: string, valor: number, parcela?: string) =>
  (await amb.importar(await faturaC6Bytes(mes, [{ data: `05/${String(mes - 1).padStart(2, '0')}/2026`, descricao, valor, ...(parcela ? { parcela } : {}) }]), `c6-${mes}-${descricao}.xlsx`)).novas[0]!

/** O caminho do publicador: exporta de um banco, soma às fontes da base e gera a versão seguinte; a instalação é a do aplicativo. */
async function publicarEInstalar(versao: number, extra = REGRAS) {
  const exp = await exportarDecisoesDoAplicativo(origem.opened.db)
  const fontes = aplicarDecisoesExportadas(
    { ...BASE_DESPESAS, ...extra },
    exp.decisoes
  )
  const r = await destinoAmb.instalarBase(PLANO, fontes, versao)
  return { exp, resultadoInstalacao: r }
}

describe('Personalizações no M4', () => {
  it('M01 categoria criada + regra aprendida para ela: instalação LIMPA reaplica no mês seguinte e a categoria é editável', async () => {
    await origem.instalarBase(PLANO, REGRAS)
    await criarCategoriaIpc(origem.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Ração' } as any)
    await origem.corrigir(await c6(origem, 6, 'PETSHOP FUTURO', 30), 'Pets', 'Ração')
    const { exp } = await publicarEInstalar(1)
    expect(exp.contagem).toMatchObject({ aprendidas: 1, categoriasUsuario: 1 })
    const nova = await c6(destinoAmb, 7, 'PETSHOP FUTURO', 33)
    expect(destinoDe(nova)).toBe('Pets / Ração')
    expect(nova.chave).toMatch(/^base-aprendida:/)
    const lista = await listarCategoriasIpc(destinoAmb.opened.db, 'despesas')
    expect(lista.find((x: any) => x.categoria === 'Pets' && x.subcategoria === 'Ração')).toMatchObject({ origem: 'usuario' })
  })

  it('M02 renomeação + compra aprendida: instalação LIMPA usa o nome novo em compras novas e não lista o nome antigo', async () => {
    await origem.instalarBase(PLANO, REGRAS)
    await origem.corrigir(await c6(origem, 6, 'LOJA APRENDIDA', 20), 'Alimentação', 'Feira')
    expect(await renomearCategoriaGestaoIpc(origem.opened.db, { de: { categoria: 'Alimentação', subcategoria: 'Feira' }, para: { categoria: 'Alimentação', subcategoria: 'Hortifruti' } } as any)).toMatchObject({ ok: true })
    await publicarEInstalar(1)
    expect(destinoDe(await c6(destinoAmb, 7, 'LOJA APRENDIDA', 22))).toBe('Alimentação / Hortifruti')
    expect(destinoDe(await c6(destinoAmb, 7, 'MERCADO AUDITORIA', 21))).toBe('Alimentação / Hortifruti') // regra do pacote com o nome antigo
    const nomes = (await listarCategoriasIpc(destinoAmb.opened.db, 'despesas')).filter((x: any) => x.categoria === 'Alimentação').map((x: any) => x.subcategoria)
    expect(nomes).toContain('Hortifruti')
    expect(nomes).not.toContain('Feira')
    expect(await listarAliasesCategoriaIpc(destinoAmb.opened.db)).toHaveLength(1)
  })

  it('M03 compra parcelada decidida no app: as parcelas seguintes chegam à instalação limpa com o destino (inclusive categoria criada)', async () => {
    await origem.instalarBase(PLANO, REGRAS)
    await criarCategoriaIpc(origem.opened.db, { dominio: 'despesas', categoria: 'Casa', subcategoria: 'Reforma' } as any)
    await origem.corrigir(await c6(origem, 6, 'LOJA REFORMA', 80, '1/4'), 'Casa', 'Reforma')
    await publicarEInstalar(1)
    expect(destinoDe(await c6(destinoAmb, 8, 'LOJA REFORMA', 80, '3/4'))).toBe('Casa / Reforma')
  })

  it('M04 destino que não existe em lugar nenhum NÃO some em silêncio: é contado no resumo como descartado', async () => {
    const exp = { aprendidasExportadas: [{ origemTipo: 'lancamento-fatura-c6', sentido: 'saida' as const, modo: 'exata' as const, chave: 'loja fantasma', alvo: { categoria: 'Inexistente', subcategoria: 'Nada' }, tipoEconomico: null }] }
    const { resumo } = montarBaseConhecimento({ despesas: { planoDeContas: PLANO, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...exp }, patrimonio: { taxonomia: [], mapeamentoAtivos: [] } })
    expect(resumo.despesas.descartadasExportadas).toBe(1)
    expect(resumo.despesas.aprendidas).toBe(0)
  })

  it('M05 alias LOCAL vence o do pacote; a instalação conta o caso e nada é sobrescrito', async () => {
    await origem.instalarBase(PLANO, REGRAS)
    await renomearCategoriaGestaoIpc(origem.opened.db, { de: { categoria: 'Alimentação', subcategoria: 'Feira' }, para: { categoria: 'Alimentação', subcategoria: 'Hortifruti' } } as any)
    // o banco de destino já tinha a SUA decisão para o mesmo par
    await destinoAmb.instalarBase(PLANO, REGRAS)
    await renomearCategoriaGestaoIpc(destinoAmb.opened.db, { de: { categoria: 'Alimentação', subcategoria: 'Feira' }, para: { categoria: 'Alimentação', subcategoria: 'Verduras' } } as any)
    await publicarEInstalar(2)
    const aliases = await listarAliasesCategoriaIpc(destinoAmb.opened.db)
    // toda renomeação ativa termina no nome LOCAL (o do pacote só encadeia até ele); o nome do pacote não aparece na lista
    expect([...new Set(aliases.filter((a: any) => a.estado === 'ativa').map((a: any) => a.para.subcategoria))]).toEqual(['Verduras'])
    const nomes = (await listarCategoriasIpc(destinoAmb.opened.db, 'despesas')).filter((x: any) => x.categoria === 'Alimentação').map((x: any) => x.subcategoria)
    expect(nomes).toContain('Verduras')
    expect(nomes).not.toContain('Hortifruti')
    expect(nomes).not.toContain('Feira')
    expect(destinoDe(await c6(destinoAmb, 7, 'MERCADO AUDITORIA', 21))).toBe('Alimentação / Verduras')
  })

  it('M06 idempotência: instalar a mesma versão duas vezes e uma versão seguinte idêntica não duplica alias, categoria nem regra', async () => {
    await origem.instalarBase(PLANO, REGRAS)
    await criarCategoriaIpc(origem.opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Ração' } as any)
    await renomearCategoriaGestaoIpc(origem.opened.db, { de: { categoria: 'Alimentação', subcategoria: 'Feira' }, para: { categoria: 'Alimentação', subcategoria: 'Hortifruti' } } as any)
    await publicarEInstalar(1)
    const contagens = () => destinoAmb.opened.sqlite.prepare("SELECT (SELECT COUNT(*) FROM categoria_alias) a, (SELECT COUNT(*) FROM categoria_taxonomia WHERE origem = 'usuario') c").get() as { a: number; c: number }
    const antes = contagens()
    expect(await publicarEInstalar(1)).toMatchObject({ resultadoInstalacao: { resultado: 'ja-ativa' } })
    await publicarEInstalar(2)
    expect(contagens()).toEqual(antes)
  })

  it('M07 pacote no formato anterior (sem aliases nem categorias do usuário) continua instalável e igual', async () => {
    await destinoAmb.instalarBase(PLANO, REGRAS)
    expect(destinoDe(await c6(destinoAmb, 7, 'MERCADO AUDITORIA', 21))).toBe('Alimentação / Feira')
    expect(destinoAmb.opened.sqlite.prepare('SELECT COUNT(*) FROM categoria_alias').pluck().get()).toBe(0)
  })

  it('M08 renomear o destino de uma REGRA DE CARTÃO e reinstalar: fatura Santander futura usa o nome novo', async () => {
    const plano = [...PLANO, { categoria: 'Investimento', subcategoria: 'Cotas Gouveias' }]
    await origem.instalarBase(plano, REGRAS)
    await renomearCategoriaGestaoIpc(origem.opened.db, { de: { categoria: 'Investimento', subcategoria: 'Cotas Gouveias' }, para: { categoria: 'Investimento', subcategoria: 'Obra Gouveias' } } as any)
    const exp = await exportarDecisoesDoAplicativo(origem.opened.db)
    await destinoAmb.instalarBase(plano, aplicarDecisoesExportadas({ ...BASE_DESPESAS, planoDeContas: plano, ...REGRAS }, exp.decisoes), 1)
    const fatura = faturaSantanderBytes({ vencimento: '10/07/2026', periodo: '01/06/2026 a 28/06/2026', cartoes: [{ titular: 'PESSOA A', cartao: '5228 XXXX XXXX 6161', despesas: [{ data: '02/06', descricao: 'MADEIREIRA FUTURA', valor: 120 }] }] })
    const [compra] = (await destinoAmb.importar(fatura, 'fatura-6161.pdf')).novas.filter((l) => l.texto === 'MADEIREIRA FUTURA')
    expect(destinoDe(compra)).toBe('Investimento / Obra Gouveias')
  })
})

void impressoesDeDecisoesPorCompra
