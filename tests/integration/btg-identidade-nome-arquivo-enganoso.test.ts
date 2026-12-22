import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { listarEscoposExtratoConta, listarRendasRecebidasVigentes } from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import {
  CONTA_SINTETICA_A,
  CONTA_SINTETICA_B,
  construirBtgSintetico,
  linhasExtratoContaCorrente
} from '../unit/ingestion/btg/fixtures.js'

/**
 * A identidade da conta BTG vem da Capa do documento, nunca do nome do arquivo.
 * Caso real que motivou: o arquivo "BTG titular B Fev-2026.xlsx" é do usuário (Capa + encadeamento de
 * saldos). Fixtures 100% sintéticas
 * os nomes abaixo são deliberadamente enganosos.
 */

const CHAVE = new Uint8Array(32).fill(7)
const DIVIDENDO = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-nome-enganoso-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function extrato(conta: typeof CONTA_SINTETICA_A, ini: string, fim: string, emitido: string, abertura: number, valor: number) {
  const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`
  return construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: ini, fim }, abertura, [{ data: ini, descricao: DIVIDENDO, valor }]),
    capa: { ...conta, periodoInicio: br(ini), periodoFim: br(fim), emitidoEm: emitido }
  })
}

async function importar(bytes: Uint8Array, nomeArquivo: string) {
  await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })(bytes, nomeArquivo)
  return identificarDocumentoFisico(bytes).id
}

const escopoDe = async (id: string) => (await listarEscoposExtratoConta(opened.db)).find((x) => x.documentoFisicoId === id)!

describe('identidade da conta BTG não depende do nome do arquivo', () => {
  it('mesma conta com nomes que sugerem titulares opostos: mesma identidade; a reemissão substitui, não coexiste', async () => {
    const antigo = await importar(await extrato(CONTA_SINTETICA_A, '2026-02-01', '2026-02-28', '01/03/26 09:00', 100, 10), 'BTG Ines Fev-2026.xlsx')
    const novo = await importar(await extrato(CONTA_SINTETICA_A, '2026-02-01', '2026-02-28', '16/03/26 14:47', 100, 11), 'BTG Eduardo Fev-2026.xlsx')
    const ea = await escopoDe(antigo)
    const en = await escopoDe(novo)
    expect(ea.contaId).toBe(en.contaId)
    expect(ea).toMatchObject({ estado: 'substituido', substituidoPor: novo })
    expect(en.estado).toBe('vigente')
    expect(new Set((await listarRendasRecebidasVigentes(opened.db)).map((r) => r.documentoFisicoId))).toEqual(new Set([novo]))
  })

  it('contas diferentes com o MESMO nome de arquivo: identidades distintas e ambos vigentes', async () => {
    const a = await importar(await extrato(CONTA_SINTETICA_A, '2026-02-01', '2026-02-28', '01/03/26 09:00', 100, 10), 'BTG Ines Fev-2026.xlsx')
    const b = await importar(await extrato(CONTA_SINTETICA_B, '2026-02-01', '2026-02-28', '01/03/26 09:00', 200, 7), 'BTG Ines Fev-2026.xlsx')
    const ea = await escopoDe(a)
    const eb = await escopoDe(b)
    expect(ea.contaId).not.toBe(eb.contaId)
    expect([ea.estado, eb.estado]).toEqual(['vigente', 'vigente'])
  })

  it('nome trocado entre meses da mesma conta: extratos consecutivos seguem na mesma conta, sem alerta de emenda', async () => {
    const fev = await importar(await extrato(CONTA_SINTETICA_A, '2026-02-01', '2026-02-28', '01/03/26 09:00', 100, 10), 'BTG Ines Fev-2026.xlsx')
    const mar = await importar(await extrato(CONTA_SINTETICA_A, '2026-03-01', '2026-03-31', '01/04/26 09:00', 110, 5), 'BTG Eduardo Mar-2026.xlsx')
    const [ef, em] = [await escopoDe(fev), await escopoDe(mar)]
    expect(ef.contaId).toBe(em.contaId)
    expect(em).toMatchObject({ estado: 'vigente', alertas: [] })
  })
})
