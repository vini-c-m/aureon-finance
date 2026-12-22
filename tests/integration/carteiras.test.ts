import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { montarChaveAtivoDeclarado } from '../../app/domain/chave-ativo-declarado.js'
import { criarCarteiraIpc, declararAtivoIpc, excluirCarteiraIpc, listarCarteirasIpc, renomearCarteiraIpc } from '../../app/application/carteiras.js'

/** Carteiras do usuário + declaração manual por ativo (itens 3 e 5): agrupador manual, nunca Titular; percentual declarado, nunca calculado. */
let tempDir: string
let opened: OpenedDatabase
const caminho = () => path.join(tempDir, 'aureon.db')
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-carteiras-'))
  opened = openDatabase(caminho())
})
afterEach(async () => {
  await closeDatabase(opened)
  if (opened.sqlite.open) opened.sqlite.close()
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const criar = async (nome: string) => {
  const r = await criarCarteiraIpc(opened.db, { nome })
  expect(r.ok).toBe(true)
  return (await listarCarteirasIpc(opened.db)).carteiras.find((c) => c.nome === nome)!
}

describe('carteiras do usuário', () => {
  it('começa vazio (ausência ≠ carteira) e cria com chave opaca', async () => {
    expect(await listarCarteirasIpc(opened.db)).toEqual({ carteiras: [], declaracoes: [] })
    const c = await criar('Longo prazo')
    expect(c.chave).toMatch(/^[0-9a-f-]{36}$/)
    expect(c.quantidadeAtivos).toBe(0)
  })

  it('recusa nome inválido e duplicata disfarçada (caixa/acento/espaços)', async () => {
    await criar('Aposentadoria')
    expect(await criarCarteiraIpc(opened.db, { nome: '  aposentádoria ' })).toMatchObject({ ok: false, codigo: 'ja-existe' })
    expect(await criarCarteiraIpc(opened.db, { nome: '   ' })).toMatchObject({ ok: false, codigo: 'invalido' })
    expect(await criarCarteiraIpc(opened.db, { nome: undefined })).toMatchObject({ ok: false, codigo: 'invalido' })
    expect((await listarCarteirasIpc(opened.db)).carteiras).toHaveLength(1)
  })

  it('renomeia; recusa conflito com outra carteira e carteira inexistente', async () => {
    const a = await criar('Alfa')
    await criar('Beta')
    expect(await renomearCarteiraIpc(opened.db, { chave: a.chave, nome: 'Alfa 2' })).toEqual({ ok: true })
    expect(await renomearCarteiraIpc(opened.db, { chave: a.chave, nome: 'beta' })).toMatchObject({ ok: false, codigo: 'ja-existe' })
    expect(await renomearCarteiraIpc(opened.db, { chave: 'nao-existe', nome: 'X' })).toMatchObject({ ok: false, codigo: 'nao-existe' })
    expect((await listarCarteirasIpc(opened.db)).carteiras.map((c) => c.nome)).toEqual(['Alfa 2', 'Beta'])
  })

  it('declara carteira e percentual por ativo; relê após reabrir o banco', async () => {
    const c = await criar('Dividendos')
    expect(await declararAtivoIpc(opened.db, { chaveAtivo: 'PETR4', carteiraChave: c.chave, participacao: '12,5' })).toEqual({ ok: true })
    expect(await declararAtivoIpc(opened.db, { chaveAtivo: 'Fundo sem código', carteiraChave: null, participacao: '30' })).toEqual({ ok: true })
    await closeDatabase(opened)
    opened = openDatabase(caminho())
    const l = await listarCarteirasIpc(opened.db)
    expect(l.carteiras[0]).toMatchObject({ nome: 'Dividendos', quantidadeAtivos: 1 })
    expect(l.declaracoes).toEqual(
      expect.arrayContaining([
        { chaveAtivo: 'PETR4', carteiraChave: c.chave, participacaoPercentual: 12.5 },
        { chaveAtivo: 'Fundo sem código', carteiraChave: null, participacaoPercentual: 30 }
      ])
    )
  })

  it('substitui a declaração e remove quando limpa os dois campos', async () => {
    const c = await criar('X')
    await declararAtivoIpc(opened.db, { chaveAtivo: 'VALE3', carteiraChave: c.chave, participacao: '5' })
    await declararAtivoIpc(opened.db, { chaveAtivo: 'VALE3', carteiraChave: null, participacao: '' })
    expect((await listarCarteirasIpc(opened.db)).declaracoes).toEqual([{ chaveAtivo: 'VALE3', carteiraChave: null, participacaoPercentual: null }].slice(1))
  })

  it('recusa percentual inválido e carteira inexistente sem gravar nada', async () => {
    const c = await criar('Y')
    for (const participacao of ['abc', '101', '-3', '1,234']) {
      expect(await declararAtivoIpc(opened.db, { chaveAtivo: 'ITUB4', carteiraChave: c.chave, participacao })).toMatchObject({ ok: false, codigo: 'invalido' })
    }
    expect(await declararAtivoIpc(opened.db, { chaveAtivo: 'ITUB4', carteiraChave: 'fantasma', participacao: '10' })).toMatchObject({ ok: false, codigo: 'nao-existe' })
    expect(await declararAtivoIpc(opened.db, { chaveAtivo: '', carteiraChave: null, participacao: '10' })).toMatchObject({ ok: false, codigo: 'invalido' })
    expect((await listarCarteirasIpc(opened.db)).declaracoes).toEqual([])
  })

  it('só exclui carteira sem ativos; nunca desvincula em silêncio', async () => {
    const c = await criar('Z')
    await declararAtivoIpc(opened.db, { chaveAtivo: 'BBAS3', carteiraChave: c.chave, participacao: null })
    expect(await excluirCarteiraIpc(opened.db, { chave: c.chave })).toMatchObject({ ok: false, codigo: 'em-uso' })
    await declararAtivoIpc(opened.db, { chaveAtivo: 'BBAS3', carteiraChave: null, participacao: null })
    expect(await excluirCarteiraIpc(opened.db, { chave: c.chave })).toEqual({ ok: true })
    expect(await excluirCarteiraIpc(opened.db, { chave: c.chave })).toMatchObject({ ok: false, codigo: 'nao-existe' })
    expect((await listarCarteirasIpc(opened.db)).carteiras).toEqual([])
  })
})

describe('chave do ativo: mesma normalização no renderer e no backend (P1 da auditoria)', () => {
  const sujo = { fonte: 'BTG' as const, titular: null, codigoAtivo: null, ativo: '  FUNDO   ALFA   CLASSE   CNPJ ' }
  const limpo = { ...sujo, ativo: 'FUNDO ALFA CLASSE CNPJ' }

  it('nome com espaços repetidos: salvar, consultar e reiniciar mantêm carteira e participação associadas', async () => {
    const c = await criar('Longo prazo')
    const chaveEnviada = montarChaveAtivoDeclarado(sujo)
    expect(await declararAtivoIpc(opened.db, { chaveAtivo: chaveEnviada, carteiraChave: c.chave, participacao: '12,5' })).toEqual({ ok: true })

    const consultar = async () => {
      const l = await listarCarteirasIpc(opened.db)
      // o renderer procura a declaração pela chave que ELE monta a partir da posição — com qualquer forma do nome
      const porChave = new Map(l.declaracoes.map((d) => [d.chaveAtivo, d]))
      return { sujo: porChave.get(montarChaveAtivoDeclarado(sujo)), limpo: porChave.get(montarChaveAtivoDeclarado(limpo)), total: l.declaracoes.length }
    }
    const antes = await consultar()
    expect(antes.total).toBe(1)
    expect(antes.sujo).toEqual({ chaveAtivo: 'BTG|sem-titular|FUNDO ALFA CLASSE CNPJ', carteiraChave: c.chave, participacaoPercentual: 12.5 })
    expect(antes.limpo).toEqual(antes.sujo)

    await closeDatabase(opened)
    opened = openDatabase(caminho())
    expect(await consultar()).toEqual(antes)
  })

  it('salvar de novo com outra grafia do mesmo nome atualiza a MESMA declaração (não cria duplicata)', async () => {
    const c = await criar('A')
    await declararAtivoIpc(opened.db, { chaveAtivo: montarChaveAtivoDeclarado(sujo), carteiraChave: c.chave, participacao: '5' })
    await declararAtivoIpc(opened.db, { chaveAtivo: montarChaveAtivoDeclarado(limpo), carteiraChave: c.chave, participacao: '7' })
    const l = await listarCarteirasIpc(opened.db)
    expect(l.declaracoes).toEqual([{ chaveAtivo: 'BTG|sem-titular|FUNDO ALFA CLASSE CNPJ', carteiraChave: c.chave, participacaoPercentual: 7 }])
  })

  it('o backend também normaliza uma chave enviada crua (defesa em profundidade), sem confundir fonte, titular e ativo', async () => {
    const c = await criar('B')
    await declararAtivoIpc(opened.db, { chaveAtivo: 'BTG|sem-titular|FUNDO    ALFA', carteiraChave: c.chave, participacao: '1' })
    await declararAtivoIpc(opened.db, { chaveAtivo: 'XP|Ana|FUNDO ALFA', carteiraChave: null, participacao: '2' })
    await declararAtivoIpc(opened.db, { chaveAtivo: 'XP|Beto|FUNDO ALFA', carteiraChave: null, participacao: '3' })
    const l = await listarCarteirasIpc(opened.db)
    expect(l.declaracoes.map((d) => [d.chaveAtivo, d.participacaoPercentual]).sort()).toEqual([
      ['BTG|sem-titular|FUNDO ALFA', 1],
      ['XP|Ana|FUNDO ALFA', 2],
      ['XP|Beto|FUNDO ALFA', 3]
    ])
  })
})
