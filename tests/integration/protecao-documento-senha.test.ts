import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia, MENSAGEM_CREDENCIAL_INDISPONIVEL, MENSAGEM_DESBLOQUEIO_FALHOU } from '../../app/application/processar-documento.js'
import { esquecerSenhaTemporaria, registrarSenhaTemporaria } from '../../app/application/senha-temporaria.js'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 * A recusa por senha diz QUAIS espaços de senha se aplicam ao documento (credencial, não instituição) e o estado deles, sem nunca levar a senha.
 * 100% sintético, cofre DPAPI em LOCALAPPDATA descartável. O PDF cifrado do Itaú não tem gerador sintético: só a leitura do PDF é simulada como "protegido".
 */
const PDF_PROTEGIDO = new TextEncoder().encode('%PDF-1.7 protegido-sintetico')
vi.mock('../../app/ingestion/pdf-texto.js', async (original) => {
  const m = await original<typeof import('../../app/ingestion/pdf-texto.js')>()
  return { ...m, lerPdfSemSenha: async (bytes: Uint8Array) => (new TextDecoder().decode(bytes).includes('protegido-sintetico') ? { legivel: false, motivo: 'protegido' } : m.lerPdfSemSenha(bytes)) }
})
vi.mock('../../app/ingestion/itau-fatura/pdf-texto.js', async (original) => {
  const m = await original<typeof import('../../app/ingestion/itau-fatura/pdf-texto.js')>()
  return { ...m, abrirPdfComSenha: async () => ({ aberto: false }) }
})

const GUARDADA = 'senha-sintetica-guardada-000111'
const DIGITADA = 'senha-sintetica-digitada-000222'
let pasta: string
let db: OpenedDatabase
let localAnterior: string | undefined

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-protecao-'))
  localAnterior = process.env['LOCALAPPDATA']
  process.env['LOCALAPPDATA'] = path.join(pasta, 'AppData')
  db = openDatabase(path.join(pasta, 'descartavel.db'))
})
afterEach(async () => {
  await closeDatabase(db)
  if (db.sqlite.open) db.sqlite.close()
  process.env['LOCALAPPDATA'] = localAnterior
  try { rmSync(pasta, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }) } catch { /* temporário */ }
})

const segredos = () => path.join(pasta, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
function guardar(arquivo: 'c6-extrato-conta.dpapi' | 'c6-fatura-master.dpapi' | 'itau-fatura.dpapi', senha: string | null): void {
  mkdirSync(segredos(), { recursive: true })
  writeFileSync(path.join(segredos(), arquivo), senha === null ? 'nao-e-um-blob' : Buffer.from(Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')).toString('hex'), 'utf-8')
}
const c6Cifrado = async () => new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })), { password: 'senha-que-ninguem-tem' }))

async function processar(bytes: Uint8Array, digitada?: string) {
  const id = digitada === undefined ? null : registrarSenhaTemporaria(bytes, digitada)
  try {
    return await criarProcessadorComPersistencia(db.db)(bytes, 'sintetico.bin')
  } finally {
    if (id !== null) esquecerSenhaTemporaria(id)
  }
}
const semSegredo = (r: unknown) => { const t = JSON.stringify(r); expect(t).not.toContain(GUARDADA); expect(t).not.toContain(DIGITADA); expect(t).not.toMatch(/dpapi|AppData|secrets/i) }
const SLOTS_C6 = ['c6Extrato', 'c6Fatura']

describe('Documento C6 cifrado (extrato ou fatura só se provam depois de abrir)', () => {
  it('sem nenhuma senha C6 guardada, mesmo havendo a do Itaú: "nenhuma" (o escopo é da credencial, não "há alguma senha")', async () => {
    guardar('itau-fatura.dpapi', GUARDADA)
    const r = await processar(await c6Cifrado())
    expect(r).toMatchObject({ reconhecido: false, mensagem: MENSAGEM_CREDENCIAL_INDISPONIVEL, protecao: { slots: SLOTS_C6, guardada: 'nenhuma', digitada: false } })
    semSegredo(r)
  })
  it('senha digitada errada sem nenhuma guardada: nunca diz que existe senha cadastrada', async () => {
    const r = await processar(await c6Cifrado(), DIGITADA)
    expect(r).toMatchObject({ reconhecido: false, mensagem: MENSAGEM_DESBLOQUEIO_FALHOU, protecao: { slots: SLOTS_C6, guardada: 'nenhuma', digitada: true } })
    semSegredo(r)
  })
  it.each(['c6-extrato-conta.dpapi', 'c6-fatura-master.dpapi'] as const)('só %s guardada e não abre: "nao-abriu"', async (arquivo) => {
    guardar(arquivo, GUARDADA)
    const r = await processar(await c6Cifrado())
    expect(r).toMatchObject({ mensagem: MENSAGEM_DESBLOQUEIO_FALHOU, protecao: { slots: SLOTS_C6, guardada: 'nao-abriu', digitada: false } })
    semSegredo(r)
  })
  it('guardada que não pode ser lida: "ilegivel" (nem "não há", nem "não abriu")', async () => {
    guardar('c6-fatura-master.dpapi', null)
    expect(await processar(await c6Cifrado())).toMatchObject({ protecao: { guardada: 'ilegivel' } })
  })
})

describe('Fatura Itaú protegida', () => {
  it('só o espaço do Itaú se aplica: senhas do C6 não contam', async () => {
    guardar('c6-extrato-conta.dpapi', GUARDADA)
    guardar('c6-fatura-master.dpapi', GUARDADA)
    const r = await processar(PDF_PROTEGIDO)
    expect(r).toMatchObject({ reconhecido: false, mensagem: MENSAGEM_CREDENCIAL_INDISPONIVEL, protecao: { slots: ['itauFatura'], guardada: 'nenhuma', digitada: false } })
    semSegredo(r)
  })
  it('digitada errada sem guardada e guardada que não abre', async () => {
    expect(await processar(PDF_PROTEGIDO, DIGITADA)).toMatchObject({ mensagem: MENSAGEM_DESBLOQUEIO_FALHOU, protecao: { slots: ['itauFatura'], guardada: 'nenhuma', digitada: true } })
    guardar('itau-fatura.dpapi', GUARDADA)
    const r = await processar(PDF_PROTEGIDO)
    expect(r).toMatchObject({ mensagem: MENSAGEM_DESBLOQUEIO_FALHOU, protecao: { guardada: 'nao-abriu' } })
    semSegredo(r)
  })
})
