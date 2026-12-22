import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { taxonomiaListarIpc } from '../../app/application/taxonomia.js'
import { listarTaxonomiaPatrimonial, importarTaxonomiaPatrimonial } from '../../app/persistence/repositorio-taxonomia-patrimonial.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarRegras } from '../../app/persistence/repositorio-regras.js'
import { registrarRegraAprendida } from '../../app/persistence/repositorio-regra-aprendida-patrimonial.js'
import { identificarAtivo } from '../../app/domain/identidade-ativo.js'
import { TAXONOMIA_PADRAO_DESPESAS, TAXONOMIA_PADRAO_PATRIMONIAL } from '../../app/domain/taxonomia-padrao.js'

/**
 * S0a — instalação/banco VAZIO tem taxonomia utilizável, a carga é idempotente e as referências importadas continuam valendo.
 * 100% sintético; nenhum documento do usuário.
 */
let pasta: string
let opened: OpenedDatabase
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-taxonomia-padrao-'))
  opened = openDatabase(path.join(pasta, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
const contar = (t: string) => (opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n

describe('S0a — taxonomia padrão em instalação limpa', () => {
  it('banco vazio: sem a carga a taxonomia patrimonial é vazia; com a carga o editor recebe as categorias padrão', async () => {
    expect(await listarTaxonomiaPatrimonial(opened.db)).toEqual([])
    const r = await garantirTaxonomiaPadrao(opened.db)
    expect(r.inseridas).toBe(TAXONOMIA_PADRAO_PATRIMONIAL.length)
    const lista = await listarTaxonomiaPatrimonial(opened.db)
    expect(lista).toHaveLength(TAXONOMIA_PADRAO_PATRIMONIAL.length)
    expect(lista).toContainEqual({ categoria: 'Renda Variável', subcategoria: 'Opções' })
  })

  it('carga repetida não duplica nem consome identidade de autoincremento', async () => {
    await garantirTaxonomiaPadrao(opened.db)
    const antes = contar('categoria_taxonomia_patrimonial')
    const seq = () => (opened.sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'categoria_taxonomia_patrimonial'").get() as { seq: number }).seq
    const seqAntes = seq()
    for (let i = 0; i < 3; i++) expect((await garantirTaxonomiaPadrao(opened.db)).inseridas).toBe(0)
    expect(contar('categoria_taxonomia_patrimonial')).toBe(antes)
    expect(seq()).toBe(seqAntes)
  })

  it('o aprendizado patrimonial fica alcançável: a regra aprendida (FK para a taxonomia) só é aceita DEPOIS da carga padrão', async () => {
    const identidade = identificarAtivo('Fundo Sintético XYZ', 'posicao-ativos')
    await expect(registrarRegraAprendida(opened.db, identidade, 0, 'Renda Fixa', 'Tesouro Direto')).rejects.toThrow(/fora da taxonomia/)
    await garantirTaxonomiaPadrao(opened.db)
    const r = await registrarRegraAprendida(opened.db, identidade, 0, 'Renda Fixa', 'Tesouro Direto')
    expect(r.sucesso).toBe(true)
    await expect(registrarRegraAprendida(opened.db, identidade, 1, 'Categoria Inventada', 'X')).rejects.toThrow(/fora da taxonomia/) // nunca cria categoria nova
  })

  it('referência patrimonial já importada é preservada: a carga soma o padrão sem remover nem alterar nada', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [{ categoria: 'Classe Particular', subcategoria: 'Sub Particular' }, { categoria: 'Renda Fixa', subcategoria: 'Tesouro Direto' }])
    await garantirTaxonomiaPadrao(opened.db)
    const lista = await listarTaxonomiaPatrimonial(opened.db)
    expect(lista).toContainEqual({ categoria: 'Classe Particular', subcategoria: 'Sub Particular' })
    const tesouro = lista.filter((e) => e.categoria === 'Renda Fixa' && e.subcategoria === 'Tesouro Direto')
    expect(tesouro).toHaveLength(1) // o par que já existia não duplica
    expect(lista).toHaveLength(TAXONOMIA_PADRAO_PATRIMONIAL.length + 1)
  })
})

describe('S0a — taxonomia efetiva de Despesas e Receitas', () => {
  it('banco vazio: a leitura traz o padrão (inclusive Receitas / Salário) SEM gravar nada em categoria_taxonomia', async () => {
    const lista = await taxonomiaListarIpc(opened.db)
    expect(lista).toHaveLength(TAXONOMIA_PADRAO_DESPESAS.length)
    expect(lista).toContainEqual({ categoria: 'Receitas', subcategoria: 'Salário' })
    expect(contar('categoria_taxonomia')).toBe(0)
  })

  it('com referência importada: união sem duplicar; o que veio da referência particular continua presente', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Plano Particular', subcategoria: 'Item' }, { categoria: 'Receitas', subcategoria: 'Salário' }])
    const lista = await taxonomiaListarIpc(opened.db)
    expect(lista).toContainEqual({ categoria: 'Plano Particular', subcategoria: 'Item' })
    expect(lista.filter((e) => e.categoria === 'Receitas' && e.subcategoria === 'Salário')).toHaveLength(1)
    expect(lista).toHaveLength(TAXONOMIA_PADRAO_DESPESAS.length + 1)
  })

  it('o padrão NÃO vaza para a reconciliação das regras do usuário: uma regra para um par só do padrão continua fora do Plano importado', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Plano Particular', subcategoria: 'Item' }])
    await garantirTaxonomiaPadrao(opened.db)
    await importarRegras(opened.db, [
      { palavraChave: 'merchant-sintetico-a', categoria: 'Plano Particular', subcategoria: 'Item' }, // par do Plano importado: ativa
      { palavraChave: 'merchant-sintetico-b', categoria: 'Alimentação', subcategoria: 'Mercado' } // par SÓ do padrão: segue fora do Plano
    ])
    const estados = Object.fromEntries(
      (opened.sqlite.prepare('SELECT chave_normalizada k, estado e FROM regra_categorizacao').all() as { k: string; e: string }[]).map((l) => [l.k, l.e])
    )
    expect(estados['merchant-sintetico-a']).toBe('ativa')
    expect(estados['merchant-sintetico-b']).not.toBe('ativa')
  })
})
