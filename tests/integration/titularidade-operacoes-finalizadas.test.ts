import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { listarFontesVinculaveis, resolverTitularesDeclarados, vincularTitularidade } from '../../app/persistence/repositorio-titularidade.js'

/** Operações Finalizadas recebem titular só por vínculo HUMANO versionado (nunca pelo nome do arquivo). Banco descartável, dados fictícios. */
let dir: string
let opened: OpenedDatabase
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-of-')); opened = openDatabase(path.join(dir, 'aureon.db')) })
afterEach(async () => { await closeDatabase(opened); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* descartável */ } })

const DOC = 'a'.repeat(64)
function documentoOperacoes(n: number) {
  const agora = '2026-04-01T00:00:00.000Z'
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(DOC, agora, 'operacoes-ficticias.xlsx')
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'operacoes-finalizadas', 'resultado-realizado', 1, ?)").run(DOC, agora).lastInsertRowid)
  for (let i = 0; i < n; i++) {
    const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', ?, '{}', '{}', ?)").run(proc, i, agora).lastInsertRowid)
    const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'resultado-realizado-operacoes-finalizadas', '{}', ?)").run(reg, agora).lastInsertRowid)
    opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em) VALUES (?, 'resultado-realizado', 100, '{}', ?)").run(item, agora)
  }
}

describe('Titular das Operações Finalizadas', () => {
  it('a fonte aparece como vinculável, sem titular; o vínculo confirmado passa a valer e é versionado', async () => {
    documentoOperacoes(3)
    const [fonte] = (await listarFontesVinculaveis(opened.db)).filter((f) => f.origem === 'OperacoesFinalizadas')
    expect(fonte).toMatchObject({ rotulo: 'Operações Finalizadas', titular: null, quantidadePosicoes: 3, versao: 0 })
    expect((await resolverTitularesDeclarados(opened.db, [DOC])).get(DOC)).toBeUndefined()
    expect(await vincularTitularidade(opened.db, { itens: [{ documentoFisicoId: DOC, versaoEsperada: 0 }], titular: 'TITULAR FICTICIO', confirmado: false })).toMatchObject({ sucesso: false, motivo: 'sem_confirmacao' })
    expect(await vincularTitularidade(opened.db, { itens: [{ documentoFisicoId: DOC, versaoEsperada: 0 }], titular: 'TITULAR FICTICIO', confirmado: true })).toMatchObject({ sucesso: true })
    expect((await resolverTitularesDeclarados(opened.db, [DOC])).get(DOC)).toBeTruthy()
    expect((await listarFontesVinculaveis(opened.db)).find((f) => f.origem === 'OperacoesFinalizadas')).toMatchObject({ versao: 1, titularOrigem: 'pessoa' })
  })
})
