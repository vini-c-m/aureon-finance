import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { esquecerSenhaTemporaria, registrarSenhaTemporaria } from '../../app/application/senha-temporaria.js'
import { lembrarSenhaDoDocumento } from '../../app/application/credenciais-documento.js'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { caminhoCredencialC6FaturaDev, definirCredencialDpapi, lerCredencialDpapi } from '../../app/secrets/credencial-dpapi-dev.js'

/**
 * Senha digitada na importação. Vive só em memória durante a tentativa, vale para ESTE conteúdo, nunca é gravada sozinha; "lembrar" só grava a que de fato abre o
 * arquivo, no formato reconhecido. Banco descartável; % sintético cifrado com senha só deste teste.
 */
let tempDir: string
let opened: OpenedDatabase
const CERTA = 'senha-sintetica-int-certa-001'
const ERRADA = 'senha-sintetica-int-errada-002'
const OUTRA_GUARDADA = 'senha-sintetica-int-outra-003'

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-senha-temp-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  // ISOLAMENTO OBRIGATÓRIO: o cofre de credenciais resolve por %LOCALAPPDATA%; sem isto o teste leria e gravaria as credenciais reais desta máquina.
  vi.stubEnv('LOCALAPPDATA', path.join(tempDir, 'AppData'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const protegido = async () => new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })), { password: CERTA }))
const processar = () => criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
const documentosC6 = async () => (await opened.db.selectFrom('documento_processamento').select('id').where('formato', '=', 'c6-fatura').execute()).length

describe('senha temporária na importação', () => {
  it('sem senha cadastrada nem digitada: recusado; nada persistido', async () => {
    const r = await processar()(await protegido())
    expect(r.reconhecido).toBe(false)
    expect(await documentosC6()).toBe(0)
  })

  it('senha digitada correta: importa SEM gravar a senha em lugar nenhum; depois de esquecida, o mesmo arquivo volta a ser recusado se não estiver na base', async () => {
    const bytes = await protegido()
    const id = registrarSenhaTemporaria(bytes, CERTA)
    try {
      const r = await processar()(bytes)
      expect(r.reconhecido ? 'ok' : r.mensagem).toBe('ok')
    } finally {
      esquecerSenhaTemporaria(id)
    }
    expect(await documentosC6()).toBe(1)
    const caminho = caminhoCredencialC6FaturaDev()
    expect(caminho === null || !lerCredencialDpapi(caminho).presente).toBe(true) // nada foi guardado
  })

  it('senha digitada incorreta: recusado, nada persistido (e a senha não vaza para outro arquivo)', async () => {
    const bytes = await protegido()
    const id = registrarSenhaTemporaria(bytes, ERRADA)
    try {
      const r = await processar()(bytes)
      expect(r.reconhecido).toBe(false)
    } finally {
      esquecerSenhaTemporaria(id)
    }
    expect(await documentosC6()).toBe(0)
    // outro conteúdo não herda a senha registrada para este
    const outro = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA, { ...LINHA_UNICA, descricao: 'OUTRA LOJA' }] })), { password: CERTA }))
    const r2 = await processar()(outro)
    expect(r2.reconhecido).toBe(false)
  })

  it('lembrar: só grava a senha que abre o arquivo importado (no espaço do formato reconhecido); a incorreta nunca é gravada', async () => {
    const bytes = await protegido()
    const id = registrarSenhaTemporaria(bytes, CERTA)
    try {
      expect((await processar()(bytes)).reconhecido).toBe(true)
    } finally {
      esquecerSenhaTemporaria(id)
    }
    expect(await lembrarSenhaDoDocumento(opened.db, bytes, ERRADA)).toBe('nao-abre')
    const caminho = caminhoCredencialC6FaturaDev()
    expect(caminho !== null && lerCredencialDpapi(caminho).presente).toBe(false)
    expect(await lembrarSenhaDoDocumento(opened.db, bytes, CERTA)).toBe('lembrada')
    expect(caminho !== null && lerCredencialDpapi(caminho).presente).toBe(true)
  })

  it('Uma senha já guardada NUNCA é substituída — outra é mantida; a mesma conta como guardada; a ilegível também fica intacta', async () => {
    const bytes = await protegido()
    const id = registrarSenhaTemporaria(bytes, CERTA)
    try {
      expect((await processar()(bytes)).reconhecido).toBe(true)
    } finally {
      esquecerSenhaTemporaria(id)
    }
    const caminho = caminhoCredencialC6FaturaDev()!
    // a guardada é a de outra pessoa (não abre este arquivo): permanece byte a byte
    definirCredencialDpapi(caminho, OUTRA_GUARDADA)
    const antes = readFileSync(caminho, 'utf-8')
    expect(await lembrarSenhaDoDocumento(opened.db, bytes, CERTA)).toBe('outra-ja-guardada')
    expect(readFileSync(caminho, 'utf-8')).toBe(antes)
    // a mesma já guardada: nada muda e conta como guardada
    definirCredencialDpapi(caminho, CERTA)
    const mesma = readFileSync(caminho, 'utf-8')
    expect(await lembrarSenhaDoDocumento(opened.db, bytes, CERTA)).toBe('lembrada')
    expect(readFileSync(caminho, 'utf-8')).toBe(mesma)
    // arquivo de cofre ilegível: não é sobrescrito
    writeFileSync(caminho, '00ff00ff', 'utf-8')
    expect(await lembrarSenhaDoDocumento(opened.db, bytes, CERTA)).toBe('outra-ja-guardada')
    expect(readFileSync(caminho, 'utf-8')).toBe('00ff00ff')
  })

  it('lembrar num arquivo não importado: nada a fazer', async () => {
    expect(await lembrarSenhaDoDocumento(opened.db, await protegido(), CERTA)).toBe('nao-aplicavel')
  })
})
