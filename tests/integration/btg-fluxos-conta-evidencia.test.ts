import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import {
  listarEscoposExtratoConta,
  listarFluxosContaVigentes,
  listarRendasRecebidasVigentes
} from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/** Fluxos de fronteira como evidência documental persistida. Fixtures 100% sintéticas. */

const CHAVE = new Uint8Array(32).fill(7)
const PIX = 'TRANSFERÊNCIA A CRÉDITO VIA PIX - CONTRAPARTE FICTICIA 00000000000 BANCO TESTE'
const CIP = 'DÉBITO EM C/C VIA CIP - CONTRAPARTE FICTICIA 00000000000 BANCO TESTE'
const DIVIDENDO = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-fluxos-conta-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

async function extrato(opts: {
  conta?: typeof CONTA_SINTETICA_A
  emitido?: string
  movimentos: { data: string; descricao: string; valor: number }[]
  ini?: string
  fim?: string
}) {
  const ini = opts.ini ?? '2026-03-01'
  const fim = opts.fim ?? '2026-03-31'
  return construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: ini, fim }, 1000, opts.movimentos),
    capa: { ...(opts.conta ?? CONTA_SINTETICA_A), periodoInicio: br(ini), periodoFim: br(fim), emitidoEm: opts.emitido ?? '01/04/26 09:00' }
  })
}

const processador = () => criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })

const MOVS = [
  { data: '2026-03-02', descricao: PIX, valor: 500 },
  { data: '2026-03-03', descricao: CIP, valor: -200 },
  { data: '2026-03-04', descricao: DIVIDENDO, valor: 10 }
]

describe('persistência da evidência de fluxos de fronteira', () => {
  it('persiste só evidência: sem item proposto, sem entidade definitiva, sem classificação; renda-recebida segue intacta', async () => {
    const bytes = await extrato({ movimentos: MOVS })
    await processador()(bytes, 'a.xlsx')

    const fluxos = await listarFluxosContaVigentes(opened.db)
    expect(fluxos.map((f) => [f.meio, f.data, f.sentido, f.valorCentavos])).toEqual([
      ['pix', '2026-03-02', 'entrada', 50000],
      ['cip', '2026-03-03', 'saida', 20000]
    ])
    expect(await listarRendasRecebidasVigentes(opened.db)).toHaveLength(1)
    expect(await listarEscoposExtratoConta(opened.db)).toHaveLength(1)

    // O documento sintético tem outras capacidades (posição) que geram itens próprios; os registros de fluxo não geram nenhum.
    // Privacidade: o texto da contraparte (nome de pessoa) nunca chega ao banco.
    const dump = JSON.stringify(await opened.db.selectFrom('registro_extraido').selectAll().execute())
    expect(dump).not.toContain('CONTRAPARTE')
    const itens = await opened.db
      .selectFrom('item_proposto as ip')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('re.tipo', '=', 'btg-fluxo-conta-corrente')
      .executeTakeFirst()
    expect(Number(itens?.n)).toBe(0)
    const definitivas = await opened.db.selectFrom('entidade_definitiva').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst()
    expect(Number(definitivas?.n)).toBe(0)
  })

  it('referência estável por documento+linha; a conta é o identificador técnico opaco do escopo, nunca titular', async () => {
    const bytes = await extrato({ movimentos: MOVS })
    await processador()(bytes, 'a.xlsx')
    const [escopo] = await listarEscoposExtratoConta(opened.db)
    const fluxos = await listarFluxosContaVigentes(opened.db)
    const docId = identificarDocumentoFisico(bytes).id
    expect(fluxos.every((f) => f.contaId === escopo!.contaId && f.documentoFisicoId === docId)).toBe(true)
    expect(new Set(fluxos.map((f) => f.referencia)).size).toBe(2)
    expect(fluxos[0]!.referencia.startsWith(`${docId}#Conta Corrente#`)).toBe(true)
  })

  it('reimportação do mesmo documento (outro nome) é idempotente: nada duplicado', async () => {
    const bytes = await extrato({ movimentos: MOVS })
    await processador()(bytes, 'a.xlsx')
    const antes = await listarFluxosContaVigentes(opened.db)
    await processador()(bytes, 'BTG Ines Fev-2026.xlsx')
    await processador()(bytes, 'a.xlsx')
    expect(await listarFluxosContaVigentes(opened.db)).toEqual(antes)
    const registros = await opened.db.selectFrom('registro_extraido').select((eb) => eb.fn.countAll<number>().as('n')).where('tipo', '=', 'btg-fluxo-conta-corrente').executeTakeFirst()
    expect(Number(registros?.n)).toBe(2)
  })

  it('reemissão do mesmo intervalo e da mesma conta: só a vigente é lida (a substituída nunca soma); nada é apagado', async () => {
    await processador()(await extrato({ movimentos: MOVS }), 'a.xlsx')
    await processador()(
      await extrato({ emitido: '16/04/26 14:47', movimentos: [{ data: '2026-03-02', descricao: PIX, valor: 777 }] }),
      'b.xlsx'
    )
    const fluxos = await listarFluxosContaVigentes(opened.db)
    expect(fluxos.map((f) => f.valorCentavos)).toEqual([77700])
    const noBanco = await opened.db.selectFrom('registro_extraido').select((eb) => eb.fn.countAll<number>().as('n')).where('tipo', '=', 'btg-fluxo-conta-corrente').executeTakeFirst()
    expect(Number(noBanco?.n)).toBe(3)
  })

  it('contas diferentes coexistem com identificadores distintos; valores iguais não se fundem', async () => {
    const mov = [{ data: '2026-03-02', descricao: PIX, valor: 500 }]
    await processador()(await extrato({ movimentos: mov }), 'a.xlsx')
    await processador()(await extrato({ conta: CONTA_SINTETICA_B, movimentos: mov }), 'b.xlsx')
    const fluxos = await listarFluxosContaVigentes(opened.db)
    expect(fluxos).toHaveLength(2)
    expect(new Set(fluxos.map((f) => f.contaId)).size).toBe(2)
  })

  it('sem chave de identidade da instalação a capacidade falha de forma segura e nada é persistido', async () => {
    const bytes = await extrato({ movimentos: MOVS })
    await criarProcessadorComPersistencia(opened.db)(bytes, 'a.xlsx')
    expect(await listarFluxosContaVigentes(opened.db)).toEqual(Object.assign([], { contasSuspensas: [] }))
  })
})
