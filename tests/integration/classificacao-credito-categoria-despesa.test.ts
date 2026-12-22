import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarRegras } from '../../app/persistence/repositorio-regras.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * F15 (auditoria forense Pacote 3) — um crédito (Entrada) nunca recebe AUTOMATICAMENTE categoria de despesa por regra de texto/nome; o mesmo texto em um débito
 * continua categorizado, e famílias de crédito (Receitas) continuam permitidas. Sintético: nenhum nome/valor real.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-credito-categoria-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  await importarTaxonomia(opened.db, [
    { categoria: 'Despesas Diversas', subcategoria: 'Outras Despesas' },
    { categoria: 'Receitas', subcategoria: 'Dividendos' }
  ])
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

// Cada importação usa um dia próprio: este teste é de classificação, e extratos diferentes no mesmo dia agora aguardam decisão.
let diaDoExtrato = 1
async function confirmar(descricao: string, valor: string, direcao: 'Entrada' | 'Saída'): Promise<number> {
  diaDoExtrato += 1
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, [`${String(diaDoExtrato).padStart(2, '0')}/03/2026`, descricao, 'Detalhe Teste', '12345', valor, direcao]])
  await criarProcessadorComPersistencia(opened.db)(bytes)
  const itens = await buscarItensPropostos(opened.db)
  const itemPropostoId = itens[itens.length - 1]!.itemPropostoId
  expect((await confirmarItemEReavaliar(opened.db, { itemPropostoId })).confirmado).toBe(true)
  return (await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirstOrThrow()).id
}

describe('Crédito não recebe categoria de despesa automática', () => {
  it('débito com o texto da regra é categorizado; crédito com o MESMO texto fica sem categoria (decisão humana)', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'mesada teste', categoria: 'Despesas Diversas', subcategoria: 'Outras Despesas' }])
    const debito = await confirmar('PIX MESADA TESTE', '-50,00', 'Saída')
    expect(await obterClassificacao(opened.db, debito)).toMatchObject({ categoria: 'Despesas Diversas', subcategoria: 'Outras Despesas' })
    const credito = await confirmar('PIX MESADA TESTE', '50,00', 'Entrada')
    expect(await obterClassificacao(opened.db, credito)).toMatchObject({ categoria: null, subcategoria: null, versao: 0 })
  })

  it('crédito com categoria da família Receitas continua sendo categorizado automaticamente', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'dividendos teste', categoria: 'Receitas', subcategoria: 'Dividendos' }])
    const credito = await confirmar('DIVIDENDOS TESTE SA', '80,00', 'Entrada')
    expect(await obterClassificacao(opened.db, credito)).toMatchObject({ categoria: 'Receitas', subcategoria: 'Dividendos' })
  })

  it('Não existe limite monetário arbitrário: um débito com o MESMO texto de regra fica categorizado em QUALQUER valor, de centavos a centenas de milhares (nenhuma faixa de valor participa da decisão)', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'mesada teste', categoria: 'Despesas Diversas', subcategoria: 'Outras Despesas' }])
    const pequeno = await confirmar('PIX MESADA TESTE', '-0,37', 'Saída')
    const grande = await confirmar('PIX MESADA TESTE', '-350000,00', 'Saída')
    for (const id of [pequeno, grande]) {
      expect(await obterClassificacao(opened.db, id)).toMatchObject({ categoria: 'Despesas Diversas', subcategoria: 'Outras Despesas' })
    }
    // E o espelho de F15 original: o MESMO texto como crédito, em qualquer valor, continua sem categoria automática (decisão humana).
    const creditoPequeno = await confirmar('PIX MESADA TESTE', '0,37', 'Entrada')
    const creditoGrande = await confirmar('PIX MESADA TESTE', '350000,00', 'Entrada')
    for (const id of [creditoPequeno, creditoGrande]) {
      expect(await obterClassificacao(opened.db, id)).toMatchObject({ categoria: null, subcategoria: null })
    }
  })
})
