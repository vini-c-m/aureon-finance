import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { listarProvasEntreTitularesPorFluxo, substituirProvasEntreTitulares } from '../../app/persistence/repositorio-prova-transferencia.js'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)

describe('persistência da prova de transferência entre titulares', () => {
  let tempDir: string
  let opened: OpenedDatabase
  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-int-entre-titulares-'))
    opened = openDatabase(path.join(tempDir, 'aureon.db'))
  })
  afterEach(async () => {
    await closeDatabase(opened)
    try { if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ }
  })

  it('substitui o conjunto por inteiro, é idempotente e o que deixou de ser provado sai', async () => {
    const p1 = { referencia: 'doc#aba#2', contaId: A, contaContraparteId: B, prova: 'btg-btg' as const, parReferencia: 'doc#aba#9' }
    const p2 = { referencia: 'doc#aba#9', contaId: B, contaContraparteId: A, prova: 'btg-btg' as const, parReferencia: 'doc#aba#2' }
    const p3 = { referencia: 'doc#aba#4', contaId: A, contaContraparteId: null, prova: 'btg-extrato' as const, parReferencia: 'entidade:7' }

    expect(await substituirProvasEntreTitulares(opened.db, [p1, p2, p3])).toEqual({ adicionadas: 3, removidas: 0, mantidas: 0 })
    expect(await substituirProvasEntreTitulares(opened.db, [p1, p2, p3])).toEqual({ adicionadas: 0, removidas: 0, mantidas: 3 }) // idempotente
    expect([...(await listarProvasEntreTitularesPorFluxo(opened.db))].sort()).toEqual([
      ['doc#aba#2', { contaId: A, contaContraparteId: B }],
      ['doc#aba#4', { contaId: A, contaContraparteId: null }],
      ['doc#aba#9', { contaId: B, contaContraparteId: A }]
    ])

    // o documento foi substituído: só p3 continua provado, e p1 mudou de par
    expect(await substituirProvasEntreTitulares(opened.db, [{ ...p3, parReferencia: 'entidade:8' }])).toEqual({ adicionadas: 1, removidas: 2, mantidas: 0 })
    expect([...(await listarProvasEntreTitularesPorFluxo(opened.db)).keys()]).toEqual(['doc#aba#4'])
    expect(await substituirProvasEntreTitulares(opened.db, [])).toEqual({ adicionadas: 0, removidas: 1, mantidas: 0 })
  })

  it('o banco recusa prova malformada (conta fora do formato opaco ou tipo desconhecido)', () => {
    const inserir = (conta: string, prova: string) =>
      opened.sqlite.prepare("INSERT INTO transferencia_entre_titulares_prova (fluxo_referencia, conta_id, conta_contraparte_id, prova, par_referencia, calculada_em) VALUES ('x', ?, NULL, ?, 'y', 'agora')").run(conta, prova)
    expect(() => inserir('curta', 'btg-btg')).toThrow()
    expect(() => inserir(A, 'qualquer')).toThrow()
    expect(() => inserir(A, 'btg-extrato')).not.toThrow()
  })
})
