import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { ErroRetencao, documentoEstaRetido, lerDocumentoRetido, reterDocumento, type OpcoesRetencao, type PontoDeFalha } from '../../app/persistence/retencao-documental.js'
import { NOME_ARQUIVO_CHAVE_RETENCAO, resolverChaveRetencao, type ResultadoChaveRetencao } from '../../app/secrets/chave-retencao.js'
import { sha256Hex } from '../../app/secrets/cifra-retencao.js'
import type { CofreSegredos } from '../../app/secrets/chave-identidade-conta.js'

/** Cofre sintético (o real exige Electron). Reversível apenas para provar o ciclo; o arquivo da chave nunca guarda a chave em claro. */
const PREFIXO = 'SELADO:'
const cofre: CofreSegredos = {
  disponivel: () => true,
  selar: (t) => Buffer.from(PREFIXO + Buffer.from(t, 'utf8').reverse().toString('latin1'), 'latin1'),
  abrir: (c) => {
    const s = c.toString('latin1')
    if (!s.startsWith(PREFIXO)) throw new Error('decifra')
    return Buffer.from(s.slice(PREFIXO.length), 'latin1').reverse().toString('utf8')
  }
}

const MARCADOR = 'MARCADOR-SINTETICO-DE-CONTEUDO-FINANCEIRO'
let tempDir: string
let opened: OpenedDatabase
let diretorioRetencao: string

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-retencao-'))
  opened = openDatabase(path.join(tempDir, 'aureon-teste.db'))
  diretorioRetencao = path.join(tempDir, 'retencao')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const chaveReal = (permitirGerar: boolean): ResultadoChaveRetencao => resolverChaveRetencao({ diretorioDoBanco: tempDir, permitirGerar, cofre })
const opcoes = (extra: Partial<OpcoesRetencao> = {}): OpcoesRetencao => ({ db: opened.db, diretorio: diretorioRetencao, chave: chaveReal, ...extra })
const novoDocumento = (n = 4000) => new Uint8Array(Buffer.concat([Buffer.from(MARCADOR), randomBytes(n)]))
function registrar(bytes: Uint8Array): string {
  const id = sha256Hex(bytes)
  opened.sqlite.prepare('INSERT OR IGNORE INTO documento_fisico (id, criado_em) VALUES (?, ?)').run(id, new Date().toISOString())
  return id
}
const arquivosEnc = () => (existsSync(diretorioRetencao) ? readdirSync(diretorioRetencao).filter((n) => n.endsWith('.enc')) : [])
const temporarios = () => (existsSync(diretorioRetencao) ? readdirSync(diretorioRetencao).filter((n) => n.startsWith('.tmp-')) : [])
const linhas = () => (opened.sqlite.prepare('SELECT COUNT(*) AS n FROM documento_retido').get() as { n: number }).n
const falhaEm = (ponto: PontoDeFalha, erro: Error) => (p: PontoDeFalha) => { if (p === ponto) throw erro }
const falhaDe = async (p: Promise<unknown>) => { try { await p } catch (e) { return e as ErroRetencao } return undefined }

describe('retenção documental — gravação, leitura e deduplicação', () => {
  it('retém, grava só <hash>.enc cifrado, registra metadados mínimos e devolve exatamente os bytes originais', async () => {
    const bytes = novoDocumento(); const id = registrar(bytes)
    expect(await reterDocumento(opcoes(), bytes)).toEqual({ documentoFisicoId: id, estado: 'retido' })
    expect(arquivosEnc()).toEqual([`${id}.enc`])
    expect(temporarios()).toEqual([])
    expect(await documentoEstaRetido(opened.db, id)).toBe(true)
    const linha = opened.sqlite.prepare('SELECT * FROM documento_retido').get() as Record<string, unknown>
    expect(Object.keys(linha).sort()).toEqual(['documento_fisico_id', 'retido_em', 'tamanho_cifrado', 'tamanho_original', 'versao_cifra'])
    expect(linha['tamanho_original']).toBe(bytes.length)
    expect(linha['versao_cifra']).toBe(1)
    expect(Buffer.compare(lerDocumentoRetido(opcoes(), id), Buffer.from(bytes))).toBe(0)
  })

  it('nada em claro: nem o arquivo cifrado, nem a chave selada, nem o arquivo do banco contêm o conteúdo ou a chave', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    await reterDocumento(opcoes(), bytes)
    const chave = chaveReal(false)
    expect(chave.estado).toBe('ok')
    const chaveB64 = chave.estado === 'ok' ? Buffer.from(chave.chave).toString('base64') : ''
    const sobre = [readFileSync(path.join(diretorioRetencao, arquivosEnc()[0]!)), readFileSync(path.join(tempDir, NOME_ARQUIVO_CHAVE_RETENCAO)), readFileSync(path.join(tempDir, 'aureon-teste.db'))]
    for (const conteudo of sobre) {
      expect(conteudo.includes(Buffer.from(MARCADOR))).toBe(false)
      expect(conteudo.includes(Buffer.from(chaveB64))).toBe(false)
    }
  })

  it('reapresentar o mesmo documento não duplica arquivo, linha nem chave', async () => {
    const bytes = novoDocumento(); const id = registrar(bytes)
    await reterDocumento(opcoes(), bytes)
    const copiaOriginal = readFileSync(path.join(diretorioRetencao, `${id}.enc`))
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('ja-retido')
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('ja-retido')
    expect(arquivosEnc()).toHaveLength(1)
    expect(linhas()).toBe(1)
    expect(Buffer.compare(readFileSync(path.join(diretorioRetencao, `${id}.enc`)), copiaOriginal)).toBe(0) // o arquivo válido não é regravado
    expect(readdirSync(tempDir).filter((n) => n.startsWith(NOME_ARQUIVO_CHAVE_RETENCAO))).toEqual([NOME_ARQUIVO_CHAVE_RETENCAO])
  })

  it('concorrência: 12 chamadas simultâneas para o mesmo documento produzem 1 arquivo, 1 linha e o mesmo resultado', async () => {
    const bytes = novoDocumento(20000); registrar(bytes)
    const r = await Promise.all(Array.from({ length: 12 }, () => reterDocumento(opcoes(), bytes)))
    expect(new Set(r.map((x) => x.estado))).toEqual(new Set(['retido']))
    expect(arquivosEnc()).toHaveLength(1)
    expect(temporarios()).toEqual([])
    expect(linhas()).toBe(1)
  })

  it('concorrência com documentos DISTINTOS: todos retidos e a chave é gerada uma única vez', async () => {
    const docs = Array.from({ length: 8 }, () => novoDocumento(2000))
    docs.forEach(registrar)
    await Promise.all(docs.map((d) => reterDocumento(opcoes(), d)))
    expect(arquivosEnc()).toHaveLength(8)
    expect(linhas()).toBe(8)
    for (const d of docs) expect(Buffer.compare(lerDocumentoRetido(opcoes(), sha256Hex(d)), Buffer.from(d))).toBe(0)
  })

  it('documento sem registro em documento_fisico não é retido (nada financeiro persistido)', async () => {
    const bytes = novoDocumento()
    expect((await falhaDe(reterDocumento(opcoes(), bytes)))?.codigo).toBe('documento-nao-registrado')
    expect(arquivosEnc()).toEqual([])
    expect(linhas()).toBe(0)
  })
})

describe('retenção documental — detecção de adulteração e reparo', () => {
  it('arquivo adulterado: a leitura recusa e a reapresentação refaz a cópia a partir dos bytes reapresentados (reparado)', async () => {
    const bytes = novoDocumento(); const id = registrar(bytes)
    await reterDocumento(opcoes(), bytes)
    const arquivo = path.join(diretorioRetencao, `${id}.enc`)
    const adulterado = readFileSync(arquivo); adulterado[adulterado.length - 40] = adulterado[adulterado.length - 40]! ^ 0x01
    writeFileSync(arquivo, adulterado)
    expect(() => lerDocumentoRetido(opcoes(), id)).toThrow(ErroRetencao)
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('reparado')
    expect(Buffer.compare(lerDocumentoRetido(opcoes(), id), Buffer.from(bytes))).toBe(0)
    expect(linhas()).toBe(1)
  })

  it('arquivo apagado com linha existente é refeito (reparado); linha ausente com arquivo válido só é recriada (registro-recuperado)', async () => {
    const bytes = novoDocumento(); const id = registrar(bytes)
    await reterDocumento(opcoes(), bytes)
    rmSync(path.join(diretorioRetencao, `${id}.enc`))
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('reparado')
    opened.sqlite.prepare('DELETE FROM documento_retido').run()
    const antes = readFileSync(path.join(diretorioRetencao, `${id}.enc`))
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('registro-recuperado')
    expect(Buffer.compare(readFileSync(path.join(diretorioRetencao, `${id}.enc`)), antes)).toBe(0)
    expect(linhas()).toBe(1)
  })

  it('arquivo de OUTRO documento renomeado para este hash é rejeitado (dado autenticado adicional)', async () => {
    const a = novoDocumento(); const b = novoDocumento(); const idA = registrar(a); const idB = registrar(b)
    await reterDocumento(opcoes(), a)
    writeFileSync(path.join(diretorioRetencao, `${idB}.enc`), readFileSync(path.join(diretorioRetencao, `${idA}.enc`)))
    expect(() => lerDocumentoRetido(opcoes(), idB)).toThrow(ErroRetencao)
    expect((await reterDocumento(opcoes(), b)).estado).toBe('retido') // refeito corretamente
    expect(Buffer.compare(lerDocumentoRetido(opcoes(), idB), Buffer.from(b))).toBe(0)
  })
})

describe('retenção documental — falha durante a gravação e recuperação após interrupção', () => {
  it('interrupção após o temporário: nada definitivo, nenhum temporário órfão, nenhuma linha; a nova tentativa conclui', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    const erro = await falhaDe(reterDocumento(opcoes({ falhaInjetada: falhaEm('apos-temporario', Object.assign(new Error('x'), { code: 'EIO' })) }), bytes))
    expect(erro?.codigo).toBe('armazenamento')
    expect(arquivosEnc()).toEqual([])
    expect(temporarios()).toEqual([])
    expect(linhas()).toBe(0)
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('retido')
  })

  it('interrupção antes do rename: idem (sem estado parcial)', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    expect((await falhaDe(reterDocumento(opcoes({ falhaInjetada: falhaEm('antes-rename', new Error('x')) }), bytes)))?.codigo).toBe('armazenamento')
    expect(arquivosEnc()).toEqual([]); expect(temporarios()).toEqual([]); expect(linhas()).toBe(0)
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('retido')
  })

  it('interrupção após o rename e antes do registro: arquivo verificável sem linha; a reapresentação só registra a linha', async () => {
    const bytes = novoDocumento(); const id = registrar(bytes)
    for (const ponto of ['apos-rename', 'antes-registro'] as const) {
      opened.sqlite.prepare('DELETE FROM documento_retido').run()
      rmSync(path.join(diretorioRetencao, `${id}.enc`), { force: true })
      const erro = await falhaDe(reterDocumento(opcoes({ falhaInjetada: falhaEm(ponto, new Error('x')) }), bytes))
      expect(erro).toBeInstanceOf(ErroRetencao)
      expect(existsSync(path.join(diretorioRetencao, `${id}.enc`))).toBe(true)
      expect(linhas()).toBe(0)
      expect((await reterDocumento(opcoes(), bytes)).estado).toBe('registro-recuperado')
      expect(linhas()).toBe(1)
      expect(Buffer.compare(lerDocumentoRetido(opcoes(), id), Buffer.from(bytes))).toBe(0)
    }
  })

  it('temporário alheio (de outra operação/queda) NUNCA é apagado: a retenção segue e só remove o que ela mesma criou', async () => {
    const bytes = novoDocumento(); const id = registrar(bytes)
    mkdirSync(diretorioRetencao, { recursive: true })
    const alheio = path.join(diretorioRetencao, `.tmp-${id}-abandonado`)
    writeFileSync(alheio, 'pertence a outra operacao')
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('retido')
    expect(readFileSync(alheio, 'utf8')).toBe('pertence a outra operacao')
    expect(temporarios()).toEqual([`.tmp-${id}-abandonado`])
    // falha da própria operação remove apenas o seu temporário, preservando o alheio
    rmSync(path.join(diretorioRetencao, `${id}.enc`)); opened.sqlite.prepare('DELETE FROM documento_retido').run()
    await falhaDe(reterDocumento(opcoes({ falhaInjetada: falhaEm('antes-rename', new Error('x')) }), bytes))
    expect(temporarios()).toEqual([`.tmp-${id}-abandonado`])
  })

  it('falta de espaço (margem impossível ou ENOSPC): erro "sem-espaco", nada parcial, sem linha; liberado o espaço, conclui', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    expect((await falhaDe(reterDocumento(opcoes({ margemEspacoBytes: Number.MAX_SAFE_INTEGER }), bytes)))?.codigo).toBe('sem-espaco')
    expect(arquivosEnc()).toEqual([]); expect(temporarios()).toEqual([]); expect(linhas()).toBe(0)
    const enospc = Object.assign(new Error('x'), { code: 'ENOSPC' })
    expect((await falhaDe(reterDocumento(opcoes({ falhaInjetada: falhaEm('apos-temporario', enospc) }), bytes)))?.codigo).toBe('sem-espaco')
    expect(arquivosEnc()).toEqual([]); expect(temporarios()).toEqual([]); expect(linhas()).toBe(0)
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('retido')
  })

  it('falha de gravação do registro no banco: erro "banco", arquivo verificado preservado e recuperável', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    const dbQuebrado = new Proxy(opened.db, {
      get(alvo, prop) {
        if (prop === 'insertInto') return () => { throw new Error('banco indisponível') }
        const v = Reflect.get(alvo, prop, alvo) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(alvo) : v
      }
    })
    expect((await falhaDe(reterDocumento(opcoes({ db: dbQuebrado }), bytes)))?.codigo).toBe('banco')
    expect(arquivosEnc()).toHaveLength(1)
    expect(linhas()).toBe(0)
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('registro-recuperado')
  })
})

describe('retenção documental — chave e erros explícitos', () => {
  it('cifra falha com chave inválida: erro "cifra", nada gravado', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    const erro = await falhaDe(reterDocumento(opcoes({ chave: () => ({ estado: 'ok', chave: new Uint8Array(5) }) }), bytes))
    expect(erro?.codigo).toBe('cifra')
    expect(arquivosEnc()).toEqual([]); expect(linhas()).toBe(0)
  })

  it('chave indisponível (cofre/ilegível): erro "chave-indisponivel", nada gravado', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    const erro = await falhaDe(reterDocumento(opcoes({ chave: () => ({ estado: 'indisponivel', motivo: 'cofre-indisponivel' }) }), bytes))
    expect(erro?.codigo).toBe('chave-indisponivel')
    expect(arquivosEnc()).toEqual([]); expect(temporarios()).toEqual([]); expect(linhas()).toBe(0)
  })

  it('chave perdida COM documentos retidos: recusa e NÃO gera chave nova (que orfanaria os documentos existentes)', async () => {
    const a = novoDocumento(); const b = novoDocumento(); registrar(a); registrar(b)
    await reterDocumento(opcoes(), a)
    rmSync(path.join(tempDir, NOME_ARQUIVO_CHAVE_RETENCAO))
    const erro = await falhaDe(reterDocumento(opcoes(), b))
    expect(erro?.codigo).toBe('chave-indisponivel')
    expect(existsSync(path.join(tempDir, NOME_ARQUIVO_CHAVE_RETENCAO))).toBe(false)
    expect(arquivosEnc()).toHaveLength(1)
  })

  it('falha em diretório inexistente/intransponível vira "armazenamento" sem vazar caminho', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    writeFileSync(path.join(tempDir, 'arquivo-no-lugar-do-diretorio'), 'x')
    const erro = await falhaDe(reterDocumento(opcoes({ diretorio: path.join(tempDir, 'arquivo-no-lugar-do-diretorio', 'retencao') }), bytes))
    expect(erro?.codigo).toBe('armazenamento')
    expect(erro?.message).toBe('armazenamento')
    expect(JSON.stringify({ m: erro?.message, d: erro?.detalhe })).not.toContain(tempDir)
  })

  it('nenhum log, mensagem ou detalhe de erro contém chave, conteúdo ou caminho', async () => {
    const espioes = (['log', 'error', 'warn', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined))
    const bytes = novoDocumento(); registrar(bytes)
    const erros: ErroRetencao[] = []
    for (const falha of [falhaEm('apos-temporario', new Error(`CHAVE?${MARCADOR}`)), falhaEm('antes-registro', new Error('x'))]) {
      const e = await falhaDe(reterDocumento(opcoes({ falhaInjetada: falha }), bytes))
      expect(e, 'a falha injetada precisa produzir erro; sem erro o teste não provaria nada').toBeInstanceOf(ErroRetencao)
      erros.push(e!)
      rmSync(diretorioRetencao, { recursive: true, force: true }); opened.sqlite.prepare('DELETE FROM documento_retido').run()
    }
    const semChave = await falhaDe(reterDocumento(opcoes({ chave: () => ({ estado: 'indisponivel', motivo: 'ilegivel' }) }), bytes))
    expect(semChave).toBeInstanceOf(ErroRetencao)
    erros.push(semChave!)
    expect(erros).toHaveLength(3)
    const chave = chaveReal(false)
    const chaveB64 = chave.estado === 'ok' ? Buffer.from(chave.chave).toString('base64') : 'ausente'
    const tudo = JSON.stringify(erros.map((e) => ({ m: e.message, d: e.detalhe, n: e.name, s: e.stack }))) + espioes.map((s) => JSON.stringify(s.mock.calls)).join('')
    for (const proibido of [MARCADOR, chaveB64, tempDir, tempDir.replace(/\\/g, '\\\\')]) expect(tudo.includes(proibido)).toBe(false)
    expect(erros.every((e) => e instanceof ErroRetencao && e.message === e.codigo)).toBe(true)
  })

  it('falha ao INSPECIONAR o diretório (erro diferente de "não existe") não autoriza chave nova: erro explícito, nada gravado', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    const negado = () => { throw Object.assign(new Error('x'), { code: 'EACCES' }) }
    const erro = await falhaDe(reterDocumento(opcoes({ listarDiretorio: negado }), bytes))
    expect(erro?.codigo).toBe('armazenamento')
    expect(erro?.detalhe).toBe('inspecao-do-diretorio')
    expect(existsSync(path.join(tempDir, NOME_ARQUIVO_CHAVE_RETENCAO))).toBe(false)
    expect(arquivosEnc()).toEqual([]); expect(linhas()).toBe(0)
  })

  it('falha de inspeção com chave perdida e documentos existentes: continua sem gerar chave', async () => {
    const a = novoDocumento(); const b = novoDocumento(); registrar(a); registrar(b)
    await reterDocumento(opcoes(), a)
    rmSync(path.join(tempDir, NOME_ARQUIVO_CHAVE_RETENCAO))
    opened.sqlite.prepare('DELETE FROM documento_retido').run() // nem o banco denuncia documentos: só o diretório poderia
    const negado = () => { throw Object.assign(new Error('x'), { code: 'EIO' }) }
    expect((await falhaDe(reterDocumento(opcoes({ listarDiretorio: negado }), b)))?.codigo).toBe('armazenamento')
    expect(existsSync(path.join(tempDir, NOME_ARQUIVO_CHAVE_RETENCAO))).toBe(false)
  })

  it('diretório de retenção inexistente (primeira retenção) é "vazio", não falha: a chave é gerada normalmente', async () => {
    const bytes = novoDocumento(); registrar(bytes)
    expect(existsSync(diretorioRetencao)).toBe(false)
    expect((await reterDocumento(opcoes(), bytes)).estado).toBe('retido')
    expect(existsSync(path.join(tempDir, NOME_ARQUIVO_CHAVE_RETENCAO))).toBe(true)
  })
})
