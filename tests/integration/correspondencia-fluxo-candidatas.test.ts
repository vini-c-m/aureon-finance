import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { listarCandidatasDeFluxos, recalcularCandidatasDeFluxos } from '../../app/application/correspondencias-fluxo.js'
import { sincronizarCandidatas } from '../../app/persistence/repositorio-correspondencia-fluxo.js'
import { calcularCandidatas } from '../../app/domain/correspondencia-fluxo.js'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/** Candidatas persistidas: idempotência, desativação sem apagar, reativação. Fixtures 100% sintéticas. */

const CHAVE = new Uint8Array(32).fill(7)
const ENVIO = 'ENVIO TRANSFERÊNCIA - CONTRAPARTE FICTICIA'
const RECEBIMENTO = 'RECEBIMENTO TRANSFERÊNCIA - CONTRAPARTE FICTICIA'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-candidatas-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

async function extrato(conta: typeof CONTA_SINTETICA_A, descricao: string, valor: number, emitido = '01/04/26 09:00') {
  return construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-03-01', fim: '2026-03-31' }, 5000, [{ data: '2026-03-05', descricao, valor }]),
    capa: { ...conta, periodoInicio: br('2026-03-01'), periodoFim: br('2026-03-31'), emitidoEm: emitido }
  })
}

const processar = () => criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })

describe('correspondências candidatas persistidas (BTG × BTG, evidência sintética)', () => {
  it('envio da conta A e recebimento da conta B (mesmo valor e data) viram UMA candidata de confiança média; nada é classificado', async () => {
    await processar()(await extrato(CONTA_SINTETICA_A, ENVIO, -3600), 'a.xlsx')
    await processar()(await extrato(CONTA_SINTETICA_B, RECEBIMENTO, 3600), 'b.xlsx')
    const r = await recalcularCandidatasDeFluxos(opened.db)
    expect(r).toEqual({ criadas: 1, atualizadas: 0, reativadas: 0, desativadas: 0, inalteradas: 0 })
    const [c] = await listarCandidatasDeFluxos(opened.db)
    expect(c).toMatchObject({ tipo: 'btg-btg', confianca: 'media', ativa: true, motivoInativa: null })
    // Só referências: nenhuma tabela de lançamento/entidade/classificação ganhou linha por causa da candidata.
    const definitivas = await opened.db.selectFrom('entidade_definitiva').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst()
    expect(Number(definitivas?.n)).toBe(0)
  })

  it('recalcular com a mesma evidência é idempotente: nenhuma linha criada, alterada ou duplicada', async () => {
    await processar()(await extrato(CONTA_SINTETICA_A, ENVIO, -3600), 'a.xlsx')
    await processar()(await extrato(CONTA_SINTETICA_B, RECEBIMENTO, 3600), 'b.xlsx')
    await recalcularCandidatasDeFluxos(opened.db)
    const antes = await listarCandidatasDeFluxos(opened.db)
    const r = await recalcularCandidatasDeFluxos(opened.db)
    expect(r).toEqual({ criadas: 0, atualizadas: 0, reativadas: 0, desativadas: 0, inalteradas: 1 })
    expect(await listarCandidatasDeFluxos(opened.db)).toEqual(antes)
    // Reimportar os mesmos documentos com outro nome também não muda nada.
    await processar()(await extrato(CONTA_SINTETICA_A, ENVIO, -3600), 'outro-nome.xlsx')
    expect((await recalcularCandidatasDeFluxos(opened.db)).criadas).toBe(0)
  })

  it('quando a evidência deixa de ser vigente (reemissão com outro valor) a candidata é DESATIVADA, nunca apagada; a nova coincidência cria outra', async () => {
    await processar()(await extrato(CONTA_SINTETICA_A, ENVIO, -3600), 'a.xlsx')
    await processar()(await extrato(CONTA_SINTETICA_B, RECEBIMENTO, 3600), 'b.xlsx')
    await recalcularCandidatasDeFluxos(opened.db)
    const [original] = await listarCandidatasDeFluxos(opened.db)

    await processar()(await extrato(CONTA_SINTETICA_A, ENVIO, -4000, '16/04/26 14:47'), 'a2.xlsx') // substitui a emissão anterior da conta A
    const r = await recalcularCandidatasDeFluxos(opened.db)
    expect(r.desativadas).toBe(1)
    const todas = await listarCandidatasDeFluxos(opened.db)
    expect(todas).toHaveLength(1)
    expect(todas[0]).toMatchObject({ id: original!.id, ativa: false, motivoInativa: 'evidencia-nao-vigente-ou-nao-coincide' })
  })

  it('o conjunto vazio de evidência não apaga nada: tudo apenas fica inativo, e a coincidência que reaparece reativa a MESMA candidata', async () => {
    await processar()(await extrato(CONTA_SINTETICA_A, ENVIO, -3600), 'a.xlsx')
    await processar()(await extrato(CONTA_SINTETICA_B, RECEBIMENTO, 3600), 'b.xlsx')
    await recalcularCandidatasDeFluxos(opened.db)
    const [original] = await listarCandidatasDeFluxos(opened.db)
    const evidencia = [
      { referencia: original!.referenciaBtg, meio: 'transferencia-btg-envio', contaId: 'A', data: '2026-03-05', sentido: 'saida' as const, valorCentavos: 360000 },
      { referencia: original!.referenciaContraparte, meio: 'transferencia-btg-recebimento', contaId: 'B', data: '2026-03-05', sentido: 'entrada' as const, valorCentavos: 360000 }
    ]
    expect((await sincronizarCandidatas(opened.db, [])).desativadas).toBe(1)
    expect(await listarCandidatasDeFluxos(opened.db)).toHaveLength(1)
    const reativada = await sincronizarCandidatas(opened.db, calcularCandidatas(evidencia, []))
    expect(reativada).toMatchObject({ criadas: 0, reativadas: 1 })
    expect((await listarCandidatasDeFluxos(opened.db))[0]).toMatchObject({ id: original!.id, ativa: true, motivoInativa: null })
  })

  it('a candidata persiste só referências, critérios e confiança — nenhum texto de documento nem nome', async () => {
    await processar()(await extrato(CONTA_SINTETICA_A, ENVIO, -3600), 'a.xlsx')
    await processar()(await extrato(CONTA_SINTETICA_B, RECEBIMENTO, 3600), 'b.xlsx')
    await recalcularCandidatasDeFluxos(opened.db)
    const dump = JSON.stringify(await opened.db.selectFrom('fluxo_correspondencia_candidata').selectAll().execute())
    expect(dump).not.toContain('CONTRAPARTE')
    expect(dump).not.toContain('FICTICIA')
  })
})
