import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { montarBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { hashConteudoBase } from '../../app/domain/base-conhecimento.js'
import { taxonomiaListarIpc } from '../../app/application/taxonomia.js'
import { listarPadraoDespesasEfetivo } from '../../app/application/taxonomia-padrao.js'
import { listarCategoriasIpc, criarCategoriaIpc } from '../../app/application/categorias-editaveis.js'

/**
 * A taxonomia da versão ATIVA da base entra na taxonomia efetiva de Despesas (listagem, validação do aprendizado e editor de categorias
 * como categoria do produto: somente leitura), sem apagar nem sobrescrever a genérica, a importada ou a criada pelo usuário.
 */
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-base-tax-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
  }
})

async function instalar(versao: number, pares: Array<[string, string]>): Promise<void> {
  const { conteudo, resumo } = montarBaseConhecimento({
    despesas: { planoDeContas: pares.map(([categoria, subcategoria]) => ({ categoria, subcategoria })), tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [] },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
  })
  await instalarVersaoBase(opened.db, { versao, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
}

describe('Taxonomia efetiva com a base de conhecimento', () => {
  it('sem base: exatamente a genérica de antes; com base: soma os pares do usuário sem duplicar', async () => {
    const antes = await listarPadraoDespesasEfetivo(opened.db)
    await instalar(1, [['Categoria Sintetica', 'Subcategoria Sintetica'], ['Moradia', 'Aluguel']]) // "Moradia/Aluguel" já existe na genérica
    const depois = await listarPadraoDespesasEfetivo(opened.db)
    expect(depois.length).toBe(antes.length + 1)
    expect(depois).toContainEqual({ categoria: 'Categoria Sintetica', subcategoria: 'Subcategoria Sintetica' })
    expect(depois.filter((e) => e.categoria === 'Moradia' && e.subcategoria === 'Aluguel')).toHaveLength(1)
    expect((await taxonomiaListarIpc(opened.db))).toContainEqual({ categoria: 'Categoria Sintetica', subcategoria: 'Subcategoria Sintetica' })
  })

  it('no editor, a categoria da base aparece como do produto (somente leitura) e não pode ser recriada', async () => {
    await instalar(1, [['Categoria Sintetica', 'Subcategoria Sintetica']])
    const lista = await listarCategoriasIpc(opened.db, 'despesas')
    const par = lista.find((c) => c.categoria === 'Categoria Sintetica')
    expect(par).toBeDefined()
    expect(JSON.stringify(par)).toContain('padrao')
    expect(await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Categoria Sintetica', subcategoria: 'Subcategoria Sintetica' })).toMatchObject({ ok: false, codigo: 'ja-existe' })
  })

  it('a taxonomia da versão ativa muda com o ponteiro: a nova versão não herda pares que ela mesma não traz', async () => {
    await instalar(1, [['Categoria Um', 'Sub Um']])
    await instalar(2, [['Categoria Dois', 'Sub Dois']])
    const pares = (await listarPadraoDespesasEfetivo(opened.db)).map((e) => e.categoria)
    expect(pares).toContain('Categoria Dois')
    expect(pares).not.toContain('Categoria Um')
  })
})
