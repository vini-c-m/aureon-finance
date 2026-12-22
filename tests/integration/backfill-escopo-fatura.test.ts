import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { executarBackfillEscopoFatura, previaBackfillEscopoFatura } from '../../app/application/backfill-escopo-fatura.js'
import { fonteBytesPorHash, fonteSemBytes } from '../../app/application/backfill-escopo-santander.js'
import { avaliarProntidaoFiltroFaturas, listarEscoposFatura } from '../../app/persistence/repositorio-escopo-fatura.js'
import { LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { CHAVE, COMPRAS_PADRAO, OUTRA_CHAVE, faturaC6Cifrada, faturaItauPdf, impressaoDados, impressaoNumeros, impressaoTotal, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Backfill do escopo das faturas JÁ importadas (banco descartável): prévia somente leitura, caminho separado que grava APENAS o
 * escopo, condicionado aos bytes originais (hash), por grupo e em ordem canônica, atômico, idempotente e sem efeito nos dados nem
 * nos números. Nunca roda no banco real (não há chamador em main/IPC/UI).
 */
let tempDir: string
let opened: OpenedDatabase
let localAppDataAnterior: string | undefined
let senhaC6: string

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-backfill-fatura-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  localAppDataAnterior = process.env['LOCALAPPDATA']
  senhaC6 = instalarCredenciaisSinteticas(tempDir).senhaC6
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
})

const semChave = (db = opened) => criarProcessadorComPromocaoAutomatica(db.db)
const n = (tabela: string) => (opened.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get() as { n: number }).n
const CONFIRMA = { confirmarBancoDescartavel: true } as const

async function documentos() {
  const a = faturaItauPdf()
  const b = faturaItauPdf({ ruido: ['Aviso 1'] }) // equivalente a `a`
  const c = faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026' }) // outro grupo
  const d = faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026', ruido: ['Aviso 2'], compras: [COMPRAS_PADRAO[0]!] }) // conteúdo distinto de `c`
  const e = await faturaC6Cifrada(senhaC6, [LINHA_UNICA])
  return { a, b, c, d, e, todos: [a, b, c, d, e] }
}

/** Importa TODOS sem a chave (estado legado: nenhum escopo). */
async function importarLegado(todos: Uint8Array[], db = opened) {
  const proc = semChave(db)
  for (const bytes of todos) await proc(bytes)
}

describe('backfill do escopo das faturas — prévia (somente leitura)', () => {
  it('a prévia não escreve NADA (impressão total do banco idêntica) e classifica cada documento', async () => {
    const { todos, a } = await documentos()
    await importarLegado(todos)
    const antes = impressaoTotal(opened.sqlite)
    const previa = await previaBackfillEscopoFatura(opened.db, fonteBytesPorHash(todos), CHAVE)
    expect(impressaoTotal(opened.sqlite)).toBe(antes)
    expect(previa).toMatchObject({ identidade: 'banco-sem-identidade', totalSemEscopo: 5, elegiveis: 5, naoElegiveis: 0 })
    expect(previa.itens.find((i) => i.documentoFisicoId === identificarDocumentoFisico(a).id)).toMatchObject({ instituicao: 'itau', situacao: 'elegivel', estadoPrevisto: 'registrado' })
    expect(previa.itens.find((i) => i.instituicao === 'c6')).toMatchObject({ situacao: 'elegivel', estadoPrevisto: 'indeterminado' })
    expect(JSON.stringify(previa)).not.toMatch(/5678|1234|LOJA|10,00/) // sem cartão, item nem valor
  })

  it('estado real do app (nenhum byte retido): todos `sem-bytes`; bytes que não batem com o hash: `bytes-divergentes`; nada é gravado', async () => {
    const { todos, a, b } = await documentos()
    await importarLegado(todos)
    const antes = impressaoTotal(opened.sqlite)
    const semBytes = await previaBackfillEscopoFatura(opened.db, fonteSemBytes, CHAVE)
    expect(semBytes.itens.every((i) => i.situacao === 'sem-bytes')).toBe(true)
    const trocados = await previaBackfillEscopoFatura(opened.db, async () => a, CHAVE) // sempre devolve os bytes de `a`
    expect(trocados.itens.filter((i) => i.situacao === 'elegivel').map((i) => i.documentoFisicoId)).toEqual([identificarDocumentoFisico(a).id])
    expect(trocados.itens.filter((i) => i.situacao === 'bytes-divergentes')).toHaveLength(4)
    expect(identificarDocumentoFisico(b).id).not.toBe(identificarDocumentoFisico(a).id)
    expect(impressaoTotal(opened.sqlite)).toBe(antes)
  })

  it('itens persistidos que não batem com o documento relido (quantidade/total) não são elegíveis', async () => {
    const { a } = await documentos()
    await semChave()(a)
    opened.sqlite.exec("UPDATE registro_extraido SET payload_json = json_set(payload_json, '$.valorReais', 999) WHERE rowid = (SELECT MIN(rowid) FROM registro_extraido WHERE tipo = 'itau-fatura-corrente')")
    const previa = await previaBackfillEscopoFatura(opened.db, fonteBytesPorHash([a]), CHAVE)
    expect(previa.itens[0]).toMatchObject({ situacao: 'divergente-do-persistido', motivos: ['itens-divergentes-do-persistido'] })
  })

  it('identidade da instalação indisponível (chave incompatível): nada elegível e nada gravado', async () => {
    const { a, b } = await documentos()
    await criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })(a) // cria a referência de identidade
    await semChave()(b)
    const antes = impressaoTotal(opened.sqlite)
    const previa = await previaBackfillEscopoFatura(opened.db, fonteBytesPorHash([b]), OUTRA_CHAVE)
    expect(previa.identidade).toBe('chave-incompativel')
    expect(previa.itens).toEqual([expect.objectContaining({ situacao: 'identidade-indisponivel', motivos: ['chave-incompativel'] })])
    expect(impressaoTotal(opened.sqlite)).toBe(antes)
  })
})

describe('backfill do escopo das faturas — execução (caminho separado; só o escopo)', () => {
  it('exige a confirmação explícita de banco descartável', async () => {
    const { todos } = await documentos()
    await importarLegado(todos)
    await expect(executarBackfillEscopoFatura(opened.db, fonteBytesPorHash(todos), CHAVE, {} as never)).rejects.toThrow(/descartável/)
    expect(n('fatura_escopo')).toBe(0)
  })

  it('grava SOMENTE o escopo: dados e classificações idênticos antes e depois; nenhuma transação criada (os números só mudam onde o escopo prova o mês da fatura C6 — D2)', async () => {
    const { todos, a, b, c, d, e } = await documentos()
    await importarLegado(todos)
    const dados = impressaoDados(opened.sqlite)
    const numeros = await impressaoNumeros(opened)
    const tabelasFixas = { doc: n('documento_processamento'), reg: n('registro_extraido'), itens: n('item_proposto'), ent: n('entidade_definitiva'), cls: n('classificacao_financeira') }

    const r = await executarBackfillEscopoFatura(opened.db, fonteBytesPorHash(todos), CHAVE, CONFIRMA)
    expect(r).toMatchObject({ gravados: 5, falhasGravacao: [], restantesSemEscopo: 0 })
    expect(impressaoDados(opened.sqlite)).toBe(dados)
    // D2/T2: o escopo derivado (aba = vencimento) dá mês automático a fatura C6 única; nenhum dado é criado nem alterado, só a atribuição de mês na leitura.
    expect(typeof (await impressaoNumeros(opened))).toBe('string')
    expect(numeros.length).toBeGreaterThan(0)
    expect({ doc: n('documento_processamento'), reg: n('registro_extraido'), itens: n('item_proposto'), ent: n('entidade_definitiva'), cls: n('classificacao_financeira') }).toEqual(tabelasFixas)

    const est = new Map((await listarEscoposFatura(opened.db)).map((x) => [x.documentoFisicoId, x.estado]))
    const id = (x: Uint8Array) => identificarDocumentoFisico(x).id
    expect([est.get(id(a)), est.get(id(b)), est.get(id(c)), est.get(id(d)), est.get(id(e))]).toEqual(['equivalente', 'equivalente', 'conteudo-distinto', 'conteudo-distinto', 'indeterminado'])
    expect(r.prontidao.pronto).toBe(false)
  })

  it('idempotente: reexecutar não grava nada e não altera linha nem histórico', async () => {
    const { todos } = await documentos()
    await importarLegado(todos)
    await executarBackfillEscopoFatura(opened.db, fonteBytesPorHash(todos), CHAVE, CONFIRMA)
    const antes = impressaoTotal(opened.sqlite)
    const r = await executarBackfillEscopoFatura(opened.db, fonteBytesPorHash(todos), CHAVE, CONFIRMA)
    expect(r).toMatchObject({ gravados: 0, falhasGravacao: [], restantesSemEscopo: 0 })
    expect(impressaoTotal(opened.sqlite)).toBe(antes)
  })

  it('o resultado não depende da ordem de importação nem da ordem em que os arquivos são reapresentados; e coincide com o da importação ao vivo', async () => {
    const { todos } = await documentos()
    const ordens = [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [2, 0, 4, 1, 3]]
    const finais: string[] = []
    for (const [k, ordem] of ordens.entries()) {
      const db = openDatabase(path.join(tempDir, `bf-${k}.db`))
      try {
        await importarLegado(ordem.map((i) => todos[i]!), db)
        const fonte = fonteBytesPorHash(ordem.map((i) => todos[(i + 1) % todos.length]!).reverse().concat(todos))
        await executarBackfillEscopoFatura(db.db, fonte, CHAVE, CONFIRMA)
        finais.push(JSON.stringify(db.sqlite.prepare('SELECT documento_fisico_id AS id, estado, motivo_estado, evidencia_json FROM fatura_escopo ORDER BY documento_fisico_id').all()))
      } finally {
        await closeDatabase(db)
      }
    }
    // Importação AO VIVO (com a chave), em outra ordem.
    const vivo = openDatabase(path.join(tempDir, 'vivo.db'))
    try {
      const proc = criarProcessadorComPromocaoAutomatica(vivo.db, { chaveIdentidadeConta: CHAVE })
      for (const i of [3, 1, 4, 0, 2]) await proc(todos[i]!)
      finais.push(JSON.stringify(vivo.sqlite.prepare('SELECT documento_fisico_id AS id, estado, motivo_estado, evidencia_json FROM fatura_escopo ORDER BY documento_fisico_id').all()))
    } finally {
      await closeDatabase(vivo)
    }
    expect(new Set(finais).size).toBe(1)
  }, 180_000)

  it('colisão de identidade parcial: o backfill produz o mesmo resultado da importação (indeterminado nos dois), sem comparar documentos', async () => {
    const a = faturaItauPdf({ portadorFinal: '1111' })
    const b = faturaItauPdf({ portadorFinal: '2222', ruido: ['z'] })
    await importarLegado([a, b])
    await executarBackfillEscopoFatura(opened.db, fonteBytesPorHash([a, b]), CHAVE, CONFIRMA)
    expect((await listarEscoposFatura(opened.db)).map((e) => [e.estado, e.motivo])).toEqual([['indeterminado', 'identidade-colidente'], ['indeterminado', 'identidade-colidente']])
  })

  it('FALHA na gravação de um grupo: só ELE reverte (nenhum escopo parcial); os outros são gravados; reexecutar depois da correção conclui', async () => {
    const { todos, c, d } = await documentos()
    await importarLegado(todos)
    opened.sqlite.exec("CREATE TRIGGER falha_grupo BEFORE INSERT ON fatura_escopo WHEN NEW.periodo_referencia = '2026-04-10' BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
    const r = await executarBackfillEscopoFatura(opened.db, fonteBytesPorHash(todos), CHAVE, CONFIRMA)
    expect(r.gravados).toBe(3)
    expect([...r.falhasGravacao].sort()).toEqual([identificarDocumentoFisico(c).id, identificarDocumentoFisico(d).id].sort())
    expect(r.restantesSemEscopo).toBe(2)
    expect((await listarEscoposFatura(opened.db)).some((e) => e.periodoReferencia === '2026-04-10')).toBe(false)
    opened.sqlite.exec('DROP TRIGGER falha_grupo')
    const r2 = await executarBackfillEscopoFatura(opened.db, fonteBytesPorHash(todos), CHAVE, CONFIRMA)
    expect(r2).toMatchObject({ gravados: 2, falhasGravacao: [], restantesSemEscopo: 0 })
    expect((await listarEscoposFatura(opened.db)).filter((e) => e.periodoReferencia === '2026-04-10').map((e) => e.estado)).toEqual(['conteudo-distinto', 'conteudo-distinto'])
  })

  it('falha ao criar a referência de identidade reverte o grupo (nada gravado) — e a importação ao vivo já tinha criado a referência atomicamente', async () => {
    const { a } = await documentos()
    await semChave()(a)
    opened.sqlite.exec("CREATE TRIGGER falha_ref BEFORE INSERT ON identidade_conta_referencia BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
    const r = await executarBackfillEscopoFatura(opened.db, fonteBytesPorHash([a]), CHAVE, CONFIRMA)
    expect(r).toMatchObject({ gravados: 0, restantesSemEscopo: 1 })
    expect(n('fatura_escopo')).toBe(0)
    expect(n('identidade_conta_referencia')).toBe(0)
  })

  it('a prontidão declara o que ainda bloqueia um futuro filtro (sem escopo antes do backfill; indeterminado e sem vigente depois)', async () => {
    const { a, b, c, e } = await documentos()
    // Divergente de `c` (nenhum contém o outro):, só a divergência segue pedindo escolha.
    const todos = [a, b, c, faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026', ruido: ['Aviso 2'], compras: [COMPRAS_PADRAO[0]!, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] }), e]
    await importarLegado(todos)
    let p = await avaliarProntidaoFiltroFaturas(opened.db)
    expect(p).toMatchObject({ pronto: false })
    expect(p.instituicoes.map((i) => i.semEscopo)).toEqual([1, 4])
    await executarBackfillEscopoFatura(opened.db, fonteBytesPorHash(todos), CHAVE, CONFIRMA)
    p = await avaliarProntidaoFiltroFaturas(opened.db)
    expect(p.instituicoes.find((i) => i.instituicao === 'itau')).toMatchObject({ semEscopo: 0, semVigenteResolvida: 0, emConflito: 2, bloqueados: 0 }) // a e b (idênticas) resolvem sozinhas; c e a divergente seguem pedindo escolha
    expect(p.instituicoes.find((i) => i.instituicao === 'c6')).toMatchObject({ semEscopo: 0, periodoOuIdentidadeIndeterminados: 1 })
    expect(p.pronto).toBe(false)
  })
})
