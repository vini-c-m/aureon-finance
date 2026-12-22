import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import {
  assegurarReferenciaIdentidade,
  avaliarIdentidadeConta,
  bancoTemIdentidadeContaSync,
  calcularKcvIdentidadeConta,
  IdentidadeContaBloqueadaError
} from '../../app/persistence/repositorio-identidade-conta.js'
import { listarEscoposExtratoConta, listarRendasRecebidasVigentes } from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/**
 * Ciclo de vida da chave de identidade de conta + mudança de versão da
 * capacidade. Fixtures sintéticas.
 */

const K1 = new Uint8Array(32).fill(1)
const K2 = new Uint8Array(32).fill(2)
const DIV = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'

let tempDir: string
let opened: OpenedDatabase
const dbPath = () => path.join(tempDir, 'aureon.db')

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-identidade-conta-'))
  opened = openDatabase(dbPath())
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function extrato(ini: string, fim: string, abertura: number, valor: number, emitido = '01/07/26 09:00') {
  const br = (i: string) => `${i.slice(8, 10)}/${i.slice(5, 7)}/${i.slice(2, 4)}`
  return construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: ini, fim }, abertura, [{ data: ini, descricao: DIV, valor }]),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: br(ini), periodoFim: br(fim), emitidoEm: emitido }
  })
}
const MAIO = () => extrato('2026-05-01', '2026-05-31', 100, 10, '01/06/26 09:00')
const JUNHO = () => extrato('2026-06-01', '2026-06-30', 110, 5)

async function ingerir(bytes: Uint8Array, chave: Uint8Array | undefined) {
  const r = await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: chave })(bytes)
  if (!r.reconhecido || r.modelo !== 'multi-capacidade') throw new Error('esperava multi-capacidade')
  return r.capacidades.find((c) => c.capacidade === 'renda-recebida')!
}
const contasDistintas = async () => new Set((await listarEscoposExtratoConta(opened.db)).map((e) => e.contaId))

describe('ciclo de vida da chave de identidade de conta (fail-safe)', () => {
  it('banco novo: nenhuma identidade; a primeira ingestão inicializa a referência (só o KCV, nunca a chave)', async () => {
    expect(bancoTemIdentidadeContaSync(opened.sqlite)).toBe(false)
    expect(await avaliarIdentidadeConta(opened.db, K1)).toBe('banco-sem-identidade')
    expect((await ingerir(await MAIO(), K1)).sucesso).toBe(true)
    expect(bancoTemIdentidadeContaSync(opened.sqlite)).toBe(true)
    expect(await avaliarIdentidadeConta(opened.db, K1)).toBe('ok')
    const ref = await opened.db.selectFrom('identidade_conta_referencia').selectAll().execute()
    expect(ref).toHaveLength(1)
    expect(ref[0]!.kcv).toBe(calcularKcvIdentidadeConta(K1))
    expect(JSON.stringify(ref)).not.toContain(Buffer.from(K1).toString('base64'))
  })

  it('instalação nova com outra chave em banco novo funciona (nada a proteger ainda)', async () => {
    expect((await ingerir(await MAIO(), K2)).sucesso).toBe(true)
    expect(await avaliarIdentidadeConta(opened.db, K2)).toBe('ok')
  })

  it('reabertura normal com a mesma chave: segue ingerindo e a conta continua UMA', async () => {
    await ingerir(await MAIO(), K1)
    await closeDatabase(opened)
    opened = openDatabase(dbPath())
    expect(await avaliarIdentidadeConta(opened.db, K1)).toBe('ok')
    expect((await ingerir(await JUNHO(), K1)).sucesso).toBe(true)
    expect((await contasDistintas()).size).toBe(1)
    expect(await listarRendasRecebidasVigentes(opened.db)).toHaveLength(2)
  })

  it('chave SUBSTITUÍDA: ingestão bloqueada, nenhuma conta nova, nada persistido; leitura existente segue consistente', async () => {
    await ingerir(await MAIO(), K1)
    expect(await avaliarIdentidadeConta(opened.db, K2)).toBe('chave-incompativel')

    const cap = await ingerir(await JUNHO(), K2)
    expect(cap.sucesso).toBe(false)
    expect((await contasDistintas()).size).toBe(1) // a conta conhecida NÃO reaparece como nova
    expect(await listarEscoposExtratoConta(opened.db)).toHaveLength(1)
    const registros = await opened.db.selectFrom('registro_extraido').select('id').where('tipo', '=', 'btg-renda-recebida-conta-corrente').execute()
    expect(registros).toHaveLength(1)
    expect(await listarRendasRecebidasVigentes(opened.db)).toHaveLength(1)

    // Restaurada a chave original, o mesmo documento entra normalmente e continua na mesma conta.
    expect((await ingerir(await JUNHO(), K1)).sucesso).toBe(true)
    expect((await contasDistintas()).size).toBe(1)
    expect(await listarRendasRecebidasVigentes(opened.db)).toHaveLength(2)
  })

  it('chave PERDIDA (indefinida) com identidade registrada: ingestão bloqueada', async () => {
    await ingerir(await MAIO(), K1)
    expect(await avaliarIdentidadeConta(opened.db, undefined)).toBe('chave-ausente')
    expect((await ingerir(await JUNHO(), undefined)).sucesso).toBe(false)
    expect(await listarEscoposExtratoConta(opened.db)).toHaveLength(1)
  })

  it('banco com escopos e SEM referência (anterior a esta proteção): ingestão e leitura bloqueadas; nada é adotado automaticamente', async () => {
    await ingerir(await MAIO(), K1)
    opened.sqlite.exec('DELETE FROM identidade_conta_referencia')
    expect(await avaliarIdentidadeConta(opened.db, K1)).toBe('sem-referencia')

    expect((await ingerir(await JUNHO(), K1)).sucesso).toBe(false)
    expect(await listarEscoposExtratoConta(opened.db)).toHaveLength(1)
    await expect(listarRendasRecebidasVigentes(opened.db)).rejects.toBeInstanceOf(IdentidadeContaBloqueadaError)
    expect(await opened.db.selectFrom('identidade_conta_referencia').select('id').execute()).toEqual([]) // sem recuperação automática
  })

  it('referência marcada como bloqueada bloqueia ingestão e leitura', async () => {
    await ingerir(await MAIO(), K1)
    opened.sqlite.exec("UPDATE identidade_conta_referencia SET estado = 'bloqueado'")
    expect(await avaliarIdentidadeConta(opened.db, K1)).toBe('bloqueado')
    expect((await ingerir(await JUNHO(), K1)).sucesso).toBe(false)
    await expect(listarRendasRecebidasVigentes(opened.db)).rejects.toBeInstanceOf(IdentidadeContaBloqueadaError)
  })

  it('autoridade final dentro da transação: chave incompatível aborta e não cria referência nem escopo', async () => {
    await ingerir(await MAIO(), K1)
    await expect(opened.db.transaction().execute((trx) => assegurarReferenciaIdentidade(trx, K2))).rejects.toBeInstanceOf(IdentidadeContaBloqueadaError)

    opened.sqlite.exec('DELETE FROM identidade_conta_referencia')
    await expect(opened.db.transaction().execute((trx) => assegurarReferenciaIdentidade(trx, K1))).rejects.toBeInstanceOf(IdentidadeContaBloqueadaError)
    expect(await opened.db.selectFrom('identidade_conta_referencia').select('id').execute()).toEqual([])
  })
})

describe('mudança de versão da capacidade renda-recebida', () => {
  it('após um upgrade (versão persistida mais antiga que a atual) as rendas vigentes NÃO somem: leitura usa a versão mais recente existente e sinaliza', async () => {
    await ingerir(await MAIO(), K1)
    opened.sqlite.exec("UPDATE documento_processamento SET processamento_versao = 1 WHERE formato = 'btg' AND capacidade = 'renda-recebida'")

    const rendas = await listarRendasRecebidasVigentes(opened.db)
    expect(rendas).toHaveLength(1)
    expect(rendas[0]!.processamentoDesatualizado).toBe(true)
  })

  it('reapresentar o documento atualiza a extração sem dobrar: leitura devolve só a versão mais recente', async () => {
    const bytes = await MAIO()
    await ingerir(bytes, K1)
    opened.sqlite.exec("UPDATE documento_processamento SET processamento_versao = 1 WHERE formato = 'btg' AND capacidade = 'renda-recebida'")

    const cap = await ingerir(bytes, K1)
    expect(cap.sucesso).toBe(true)
    expect(cap.reaproveitado).toBe(false)

    const registros = await opened.db.selectFrom('registro_extraido').select('id').where('tipo', '=', 'btg-renda-recebida-conta-corrente').execute()
    expect(registros).toHaveLength(2) // versão antiga preservada + versão atual
    const rendas = await listarRendasRecebidasVigentes(opened.db)
    expect(rendas).toHaveLength(1) // nunca 2
    expect(rendas[0]!.processamentoDesatualizado).toBe(false)
    expect(await listarEscoposExtratoConta(opened.db)).toHaveLength(1) // escopo idempotente, sem novo histórico
    expect((await opened.db.selectFrom('extrato_conta_escopo_historico').select('id').execute()).length).toBe(1)
    expect(identificarDocumentoFisico(bytes).id).toBe((await listarEscoposExtratoConta(opened.db))[0]!.documentoFisicoId)
  })
})
