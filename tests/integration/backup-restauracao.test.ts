import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import BetterSqlite3 from 'better-sqlite3'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { comRetencao } from '../../app/application/processar-com-retencao.js'
import { criarServicoBackup, type DependenciasBackup } from '../../app/application/backup-servico.js'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { impressaoTabelas } from '../../app/persistence/backup-banco.js'
import { VERSAO_ATUAL_MIGRATIONS } from '../../app/persistence/migrations.js'
import { empacotar, NOME_BANCO, NOME_CHAVES, type EntradaParaArquivar } from '../../app/persistence/arquivo-backup.js'
import {
  ErroBackupCompleto, ErroRestauracao, calcularLembrete, criarBackupCompleto, lerUltimoBackup, prepararRestauracao, registrarBackupFeito, resumirDados
} from '../../app/persistence/backup-completo.js'
import { aplicarRestauracao, recuperarRestauracaoInterrompida, type PontoRestauracao } from '../../app/persistence/restauracao-backup.js'
import { lerDocumentoRetido, reterDocumento, type OpcoesRetencao } from '../../app/persistence/retencao-documental.js'
import { resolverChaveIdentidadeConta, type CofreSegredos } from '../../app/secrets/chave-identidade-conta.js'
import { resolverChaveRetencao } from '../../app/secrets/chave-retencao.js'
import { criarCifradorBackup, type OpcoesContainer } from '../../app/secrets/conteiner-backup.js'
import { lerCredencialDpapi } from '../../app/secrets/credencial-dpapi-dev.js'
import { escreverContrapartesSensiveisDev } from '../../app/secrets/contrapartes-sensiveis-dev.js'
import { escreverIdentidadesPropriasDev } from '../../app/secrets/identidade-propria-dev.js'
import { sha256Hex } from '../../app/secrets/cifra-retencao.js'
import { construirAtivosOoxmlSintetico } from '../unit/ingestion/ativos/fixtures.js'

const gancho = vi.hoisted(() => ({ antes: null as null | (() => Promise<void>), depois: null as null | (() => Promise<void>) }))
vi.mock('../../app/persistence/backup-banco.js', async (importarOriginal) => {
  const real = await importarOriginal<typeof import('../../app/persistence/backup-banco.js')>()
  return {
    ...real,
    // Transparente por padrão. Os testes de concorrência injetam trabalho (ex.: uma retenção) logo ANTES ou logo DEPOIS do snapshot.
    criarBackupVerificadoDoBanco: async (...args: Parameters<typeof real.criarBackupVerificadoDoBanco>) => {
      await gancho.antes?.()
      const r = await real.criarBackupVerificadoDoBanco(...args)
      await gancho.depois?.()
      return r
    }
  }
})

/**
 * Backup e restauração (Fase 2) ponta a ponta, 100% sintético e em diretórios descartáveis. "Outro Windows" é simulado por um cofre
 * diferente: os arquivos selados por um cofre NÃO abrem no outro — se o backup dependesse do cofre original, a restauração falharia.
 * A DPAPI usada para as listas de identidades é a do próprio usuário atual, com nomes fictícios, em caminhos temporários.
 */
const SENHA = 'senha-do-backup-de-teste-123'
const RAPIDO: OpcoesContainer = { log2N: 14, tamanhoBloco: 4096 }

function criarCofre(windowId: string): CofreSegredos {
  const prefixo = `W[${windowId}]:`
  return {
    disponivel: () => true,
    selar: (t) => Buffer.from(prefixo + Buffer.from(t, 'utf8').reverse().toString('latin1'), 'latin1'),
    abrir: (c) => {
      const s = c.toString('latin1')
      if (!s.startsWith(prefixo)) throw new Error('outro-windows')
      return Buffer.from(s.slice(prefixo.length), 'latin1').reverse().toString('utf8')
    }
  }
}
const cofreA = criarCofre('A')
const cofreB = criarCofre('B')

interface Instalacao {
  base: string
  dados: string
  idPath: string
  contrPath: string
  opened: OpenedDatabase
  cofre: CofreSegredos
  aberto: boolean
}

const bases: string[] = []
const instalacoes: Instalacao[] = []

async function novaInstalacao(cofre: CofreSegredos): Promise<Instalacao> {
  const base = mkdtempSync(path.join(tmpdir(), 'aureon-backup-it-'))
  bases.push(base)
  const dados = path.join(base, 'dados')
  mkdirSync(dados)
  const inst: Instalacao = { base, dados, idPath: path.join(base, 'segredos', 'identidades.dpapi'), contrPath: path.join(base, 'segredos', 'contrapartes.dpapi'), opened: openDatabase(path.join(dados, 'aureon.db')), cofre, aberto: true }
  instalacoes.push(inst)
  return inst
}
async function fechar(inst: Instalacao): Promise<void> {
  if (!inst.aberto) return
  await closeDatabase(inst.opened)
  if (inst.opened.sqlite.open) inst.opened.sqlite.close()
  inst.aberto = false
}
async function reabrir(inst: Instalacao): Promise<void> {
  inst.opened = openDatabase(path.join(inst.dados, 'aureon.db'))
  inst.aberto = true
}

const opcoesRetencao = (inst: Instalacao): OpcoesRetencao => ({
  db: inst.opened.db,
  diretorio: path.join(inst.dados, 'retencao'),
  chave: (permitirGerar) => resolverChaveRetencao({ diretorioDoBanco: inst.dados, permitirGerar, cofre: inst.cofre })
})

/** Instalação "do trabalho": documento real do pipeline + documentos retidos de vários tamanhos + chaves + listas de identidades. */
async function popular(inst: Instalacao): Promise<{ documentos: Buffer[] }> {
  const ativos = Buffer.from(await construirAtivosOoxmlSintetico())
  const processar = comRetencao(criarProcessadorComPromocaoAutomatica(inst.opened.db), { reter: (b) => reterDocumento(opcoesRetencao(inst), b) })
  expect((await processar(ativos, 'ativos.xlsx')).reconhecido).toBe(true)
  const documentos: Buffer[] = [ativos]
  for (const tamanho of [10_000, 300_000, 2_500_000]) {
    const b = randomBytes(tamanho)
    inst.opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em) VALUES (?, ?)').run(sha256Hex(b), new Date().toISOString())
    await reterDocumento(opcoesRetencao(inst), b)
    documentos.push(b)
  }
  expect(resolverChaveIdentidadeConta({ diretorioDoBanco: inst.dados, permitirGerar: true, cofre: inst.cofre })).toBeDefined()
  mkdirSync(path.dirname(inst.idPath), { recursive: true })
  escreverIdentidadesPropriasDev(inst.idPath, ['Fulano Sintetico da Silva', 'Fulana Ficticia Souza'])
  escreverContrapartesSensiveisDev(inst.contrPath, ['contraparte sintetica um', 'contraparte sintetica dois'])
  return { documentos }
}

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
const talvezSha = (p: string) => (existsSync(p) ? sha(p) : null)
/** Fotografia do estado de uma instalação (bytes dos arquivos): usada para provar que uma falha não alterou NADA. */
function fotografia(dados: string, idPath: string, contrPath: string) {
  const ret = path.join(dados, 'retencao')
  return {
    banco: talvezSha(path.join(dados, 'aureon.db')),
    enc: existsSync(ret) ? Object.fromEntries(readdirSync(ret).map((n) => [n, sha(path.join(ret, n))])) : null,
    chaveRetencao: talvezSha(path.join(dados, 'retencao.chave')),
    chaveConta: talvezSha(path.join(dados, 'identidade-conta.chave')),
    identidades: talvezSha(idPath),
    contrapartes: talvezSha(contrPath),
    pendencias: readdirSync(dados).filter((n) => n.startsWith('anterior-') || n.startsWith('.restauracao-') || n.startsWith('.backup-tmp-') || n === 'restauracao.diario.json').sort()
  }
}

const listaDpapi = (p: string) => { const r = lerCredencialDpapi(p); return r.presente ? r.senha.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : null }

afterEach(async () => {
  gancho.antes = null
  gancho.depois = null
  vi.restoreAllMocks()
  for (const inst of instalacoes.splice(0)) await fechar(inst)
  for (const b of bases.splice(0)) rmSync(b, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
})

let destinoDir: string
beforeEach(() => {
  destinoDir = mkdtempSync(path.join(tmpdir(), 'aureon-backup-destino-'))
  bases.push(destinoDir)
})

const criar = (inst: Instalacao, destino: string, extra: Record<string, unknown> = {}) =>
  criarBackupCompleto({ sqlite: inst.opened.sqlite, diretorioDados: inst.dados, destino, senha: SENHA, cofre: inst.cofre, caminhoIdentidadesProprias: inst.idPath, caminhoContrapartes: inst.contrPath, container: RAPIDO, ...extra })
const falhaDe = async <T>(p: Promise<T>) => { try { await p } catch (e) { return e as Error & { codigo?: string } } return undefined }

// =====================================================================================================================
describe('backup e restauração em OUTRO Windows (ida e volta completa)', () => {
  it('restaura banco, documentos retidos e chaves; os documentos continuam acessíveis com o cofre do novo Windows', async () => {
    const A = await novaInstalacao(cofreA)
    const { documentos } = await popular(A)
    const tabelasA = impressaoTabelas(A.opened.sqlite)
    const resumoA = resumirDados(A.opened.sqlite)
    expect(resumoA.documentosRetidos).toBe(4)
    const destino = path.join(destinoDir, 'Aureon-backup.aureonbak')
    const feito = await criar(A, destino)
    expect(feito.resumo).toEqual(resumoA)
    expect(statSync(destino).size).toBeGreaterThan(2_800_000)
    expect(lerUltimoBackup(A.dados)).toBe(feito.criadoEm)
    // nada de temporário/staging sobrou na origem nem no destino
    expect(fotografia(A.dados, A.idPath, A.contrPath).pendencias).toEqual([])
    expect(readdirSync(destinoDir)).toEqual(['Aureon-backup.aureonbak'])

    // "Outro Windows": instalação nova e vazia, com OUTRO cofre. Os selados do cofre A não abrem aqui.
    const B = await novaInstalacao(cofreB)
    expect(resolverChaveRetencao({ diretorioDoBanco: A.dados, permitirGerar: false, cofre: cofreB })).toEqual({ estado: 'indisponivel', motivo: 'ilegivel' })
    const preparada = await prepararRestauracao({ arquivo: destino, senha: SENHA, diretorioDados: B.dados })
    expect(preparada.manifesto.resumo).toEqual(resumoA)
    await fechar(B)
    await aplicarRestauracao({ preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath })
    await reabrir(B)

    expect(impressaoTabelas(B.opened.sqlite)).toEqual(tabelasA)
    expect(resumirDados(B.opened.sqlite)).toEqual(resumoA)
    for (const doc of documentos) expect(Buffer.compare(lerDocumentoRetido(opcoesRetencao(B), sha256Hex(doc)), doc)).toBe(0)
    expect(resolverChaveRetencao({ diretorioDoBanco: B.dados, permitirGerar: false, cofre: cofreB }).estado).toBe('ok')
    expect(resolverChaveIdentidadeConta({ diretorioDoBanco: B.dados, permitirGerar: false, cofre: cofreB })).toBeDefined()
    expect(resolverChaveRetencao({ diretorioDoBanco: B.dados, permitirGerar: false, cofre: cofreA }).estado).toBe('indisponivel') // reselado SÓ pelo cofre B
    expect(listaDpapi(B.idPath)).toEqual(['Fulano Sintetico da Silva', 'Fulana Ficticia Souza'])
    expect(listaDpapi(B.contrPath)).toEqual(['contraparte sintetica um', 'contraparte sintetica dois'])
    // nenhum rastro de staging/diário; o estado anterior (vazio) foi preservado em anterior-*
    expect(fotografia(B.dados, B.idPath, B.contrPath).pendencias.filter((n) => !n.startsWith('anterior-'))).toEqual([])
    expect(fotografia(B.dados, B.idPath, B.contrPath).pendencias.filter((n) => n.startsWith('anterior-'))).toHaveLength(1)
  }, 120_000)

  it('restaurar sobre uma instalação com dados PRESERVA o estado anterior (banco, documentos, chaves e listas) em anterior-*', async () => {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    const destino = path.join(destinoDir, 'a.aureonbak')
    await criar(A, destino)

    const B = await novaInstalacao(cofreB)
    const docB = randomBytes(5000)
    B.opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em) VALUES (?, ?)').run(sha256Hex(docB), new Date().toISOString())
    await reterDocumento(opcoesRetencao(B), docB)
    mkdirSync(path.dirname(B.idPath), { recursive: true })
    escreverIdentidadesPropriasDev(B.idPath, ['Identidade Antiga Ficticia'])
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    const bancoAntes = antes.banco

    const preparada = await prepararRestauracao({ arquivo: destino, senha: SENHA, diretorioDados: B.dados })
    await fechar(B)
    const { anterior } = await aplicarRestauracao({ preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath })
    const dirAnterior = path.join(B.dados, anterior)
    expect(sha(path.join(dirAnterior, 'aureon.db'))).toBe(bancoAntes)
    expect(readdirSync(path.join(dirAnterior, 'retencao'))).toEqual([`${sha256Hex(docB)}.enc`])
    expect(existsSync(path.join(dirAnterior, 'retencao.chave'))).toBe(true)
    expect(sha(path.join(dirAnterior, 'segredos', 'identidades.dpapi'))).toBe(antes.identidades)
    await reabrir(B)
    expect(resumirDados(B.opened.sqlite).documentosRetidos).toBe(4)
    expect(listaDpapi(B.idPath)).toEqual(['Fulano Sintetico da Silva', 'Fulana Ficticia Souza'])
  }, 120_000)

  it('backup de instalação vazia (sem documentos nem chaves) é válido e restaura em outra vazia', async () => {
    const A = await novaInstalacao(cofreA)
    const destino = path.join(destinoDir, 'vazio.aureonbak')
    const feito = await criar(A, destino)
    expect(feito.resumo).toEqual({ documentos: 0, documentosRetidos: 0, lancamentos: 0 })
    const B = await novaInstalacao(cofreB)
    const preparada = await prepararRestauracao({ arquivo: destino, senha: SENHA, diretorioDados: B.dados })
    expect(preparada.chaves.chaveRetencao).toBeNull()
    await fechar(B)
    await aplicarRestauracao({ preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath })
    await reabrir(B)
    expect(resumirDados(B.opened.sqlite)).toEqual({ documentos: 0, documentosRetidos: 0, lancamentos: 0 })
  })
})

// =====================================================================================================================
describe('criação do backup — recusas e falhas seguras', () => {
  let A: Instalacao
  beforeEach(async () => {
    A = await novaInstalacao(cofreA)
    await popular(A)
  })
  const semRastro = (destino: string) => {
    expect(existsSync(destino)).toBe(false)
    expect(readdirSync(destinoDir).filter((n) => n.includes('.tmp-'))).toEqual([])
    expect(fotografia(A.dados, A.idPath, A.contrPath).pendencias).toEqual([])
    expect(lerUltimoBackup(A.dados)).toBeNull()
  }

  it('senha curta, destino existente, destino dentro dos dados e pasta inexistente são recusados antes de qualquer cópia', async () => {
    const destino = path.join(destinoDir, 'x.aureonbak')
    expect((await falhaDe(criar(A, destino, { senha: 'curta' })))?.codigo).toBe('senha-curta')
    writeFileSync(destino, 'existente')
    expect((await falhaDe(criar(A, destino)))?.codigo).toBe('destino-existe')
    expect(readFileSync(destino, 'utf8')).toBe('existente')
    expect((await falhaDe(criar(A, path.join(A.dados, 'dentro.aureonbak'))))?.codigo).toBe('destino-invalido')
    expect((await falhaDe(criar(A, path.join(destinoDir, 'nao-existe', 'x.aureonbak'))))?.codigo).toBe('destino-invalido')
    expect(fotografia(A.dados, A.idPath, A.contrPath).pendencias).toEqual([])
  })

  it('chave da retenção ilegível, chave BTG ilegível, identidades ilegíveis e documento retido corrompido: backup RECUSADO, sem arquivo', async () => {
    const destino = path.join(destinoDir, 'x.aureonbak')
    const original = readFileSync(path.join(A.dados, 'retencao.chave'))
    writeFileSync(path.join(A.dados, 'retencao.chave'), 'lixo')
    expect((await falhaDe(criar(A, destino)))?.codigo).toBe('chave-retencao')
    writeFileSync(path.join(A.dados, 'retencao.chave'), original)
    semRastro(destino)

    const contaOriginal = readFileSync(path.join(A.dados, 'identidade-conta.chave'))
    writeFileSync(path.join(A.dados, 'identidade-conta.chave'), 'lixo')
    expect((await falhaDe(criar(A, destino)))?.codigo).toBe('chave-conta')
    writeFileSync(path.join(A.dados, 'identidade-conta.chave'), contaOriginal)
    semRastro(destino)

    const idOriginal = readFileSync(A.idPath)
    writeFileSync(A.idPath, 'nao-e-hex-dpapi')
    expect((await falhaDe(criar(A, destino)))?.codigo).toBe('segredos-locais')
    writeFileSync(A.idPath, idOriginal)
    semRastro(destino)

    const enc = path.join(A.dados, 'retencao', readdirSync(path.join(A.dados, 'retencao'))[0]!)
    const encOriginal = readFileSync(enc)
    const adulterado = Buffer.from(encOriginal); adulterado[adulterado.length - 3] = adulterado[adulterado.length - 3]! ^ 1
    writeFileSync(enc, adulterado)
    expect((await falhaDe(criar(A, destino)))?.codigo).toBe('documento-retido-invalido')
    writeFileSync(enc, encOriginal)
    semRastro(destino)

    // com tudo restabelecido, o backup funciona (as recusas não deixaram estado ruim)
    expect((await criar(A, destino)).resumo.documentosRetidos).toBe(4)
  })

  it('verificação pós-gravação: arquivo corrompido logo após gravar NÃO é publicado e o temporário é removido', async () => {
    const destino = path.join(destinoDir, 'x.aureonbak')
    const erro = await falhaDe(criar(A, destino, { ganchos: { aposGravar: (tmp: string) => { const b = readFileSync(tmp); b[b.length - 20] = b[b.length - 20]! ^ 0xff; writeFileSync(tmp, b) } } }))
    expect(erro?.codigo).toBe('verificacao')
    semRastro(destino)
  })

  it('ninguém aparece como "último backup" quando a criação falha; apenas a criação bem-sucedida registra a data', async () => {
    const destino = path.join(destinoDir, 'x.aureonbak')
    await falhaDe(criar(A, destino, { senha: 'curta' }))
    expect(lerUltimoBackup(A.dados)).toBeNull()
    const ok = await criar(A, destino)
    expect(lerUltimoBackup(A.dados)).toBe(ok.criadoEm)
  })
})

// =====================================================================================================================
describe('preparação da restauração — validações antes de tocar nos dados', () => {
  let A: Instalacao
  let B: Instalacao
  let arquivo: string
  beforeEach(async () => {
    A = await novaInstalacao(cofreA)
    await popular(A)
    arquivo = path.join(destinoDir, 'a.aureonbak')
    await criar(A, arquivo)
    B = await novaInstalacao(cofreB)
    escreverIdentidadesPropriasDev((mkdirSync(path.dirname(B.idPath), { recursive: true }), B.idPath), ['Identidade Existente Ficticia'])
  })
  const intocado = async (fn: () => Promise<unknown>) => {
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    const erro = await falhaDe(fn())
    expect(fotografia(B.dados, B.idPath, B.contrPath)).toEqual(antes) // dados atuais idênticos E nenhum staging sobrando
    return erro as (Error & { codigo?: string }) | undefined
  }

  it('senha incorreta', async () => {
    expect((await intocado(() => prepararRestauracao({ arquivo, senha: 'senha-errada-qualquer-1', diretorioDados: B.dados })))?.codigo).toBe('senha-incorreta')
  })

  it('arquivo adulterado (início, meio e fim), truncado em vários pontos e sem sentido: arquivo-invalido', async () => {
    const original = readFileSync(arquivo)
    const variantes: Array<[string, Buffer]> = [
      ['meio', (() => { const b = Buffer.from(original); b[Math.floor(b.length / 2)] = b[Math.floor(b.length / 2)]! ^ 1; return b })()],
      ['fim', (() => { const b = Buffer.from(original); b[b.length - 1] = b[b.length - 1]! ^ 1; return b })()],
      ['truncado-90%', original.subarray(0, Math.floor(original.length * 0.9))],
      ['truncado-cabecalho', original.subarray(0, 30)],
      ['lixo', randomBytes(5000)]
    ]
    for (const [nome, dado] of variantes) {
      const caminho = path.join(destinoDir, `variante-${nome}.aureonbak`)
      writeFileSync(caminho, dado)
      const erro = await intocado(() => prepararRestauracao({ arquivo: caminho, senha: SENHA, diretorioDados: B.dados }))
      expect(erro?.codigo, nome).toBe('arquivo-invalido')
    }
  }, 60_000)

  it('arquivo inexistente e backup de versão mais nova', async () => {
    expect((await intocado(() => prepararRestauracao({ arquivo: path.join(destinoDir, 'nao-existe.aureonbak'), senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('arquivo-ausente')
    expect((await intocado(() => prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados, versaoMigrationsMaxima: VERSAO_ATUAL_MIGRATIONS - 1 })))?.codigo).toBe('versao-nova')
  })

  describe('arquivos íntegros no contêiner, mas inválidos por dentro', () => {
    async function forjar(nome: string, entradas: EntradaParaArquivar[], manifestoExtra: Record<string, unknown> = {}): Promise<string> {
      const destino = path.join(destinoDir, nome)
      const montar = (r: unknown) => Buffer.from(JSON.stringify({ formato: 1, criadoEm: new Date().toISOString(), versaoMigrations: VERSAO_ATUAL_MIGRATIONS, resumo: { documentos: 0, documentosRetidos: 0, lancamentos: 0 }, tabelas: {}, entradas: r, ...manifestoExtra }))
      await pipeline(Readable.from(empacotar(entradas, montar)), await criarCifradorBackup(SENHA, RAPIDO), createWriteStream(destino))
      return destino
    }
    const chaves = (extra: Record<string, unknown> = {}): EntradaParaArquivar => ({ nome: NOME_CHAVES, origem: { memoria: Buffer.from(JSON.stringify({ formato: 1, chaveRetencao: null, chaveIdentidadeConta: null, identidadesProprias: null, contrapartesSensiveis: null, ...extra })) } })

    it('banco corrompido, e banco íntegro mas diferente do que o manifesto descreve', async () => {
      const ruim = path.join(destinoDir, 'banco-ruim.db'); writeFileSync(ruim, randomBytes(8192))
      expect((await intocado(async () => prepararRestauracao({ arquivo: await forjar('f1.aureonbak', [{ nome: NOME_BANCO, origem: { arquivo: ruim } }, chaves()]), senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('banco-invalido')
      const bom = path.join(destinoDir, 'banco-bom.db'); const c = new BetterSqlite3(bom); c.exec('CREATE TABLE x (a)'); c.close()
      expect((await intocado(async () => prepararRestauracao({ arquivo: await forjar('f2.aureonbak', [{ nome: NOME_BANCO, origem: { arquivo: bom } }, chaves()]), senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('banco-invalido')
    })

    it('documento retido que não decifra com a chave do backup, e documentos sem chave', async () => {
      const bom = path.join(destinoDir, 'banco-ok.db'); const c = new BetterSqlite3(bom); c.close()
      const tabelasVazio = (() => { const d = new BetterSqlite3(bom, { readonly: true }); try { return impressaoTabelas(d) } finally { d.close() } })()
      const enc = path.join(destinoDir, 'doc.enc'); writeFileSync(enc, randomBytes(500))
      const nomeEnc = `retencao/${'a'.repeat(64)}.enc`
      const dek = Buffer.alloc(32, 5).toString('base64')
      const base = { versaoMigrations: 0, tabelas: tabelasVazio }
      expect((await intocado(async () => prepararRestauracao({ arquivo: await forjar('f3.aureonbak', [{ nome: NOME_BANCO, origem: { arquivo: bom } }, { nome: nomeEnc, origem: { arquivo: enc } }, chaves({ chaveRetencao: dek })], base), senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('documento-invalido')
      expect((await intocado(async () => prepararRestauracao({ arquivo: await forjar('f4.aureonbak', [{ nome: NOME_BANCO, origem: { arquivo: bom } }, { nome: nomeEnc, origem: { arquivo: enc } }, chaves()], base), senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('chaves-ausentes')
    })

    it('estrutura inválida: nome fora da lista (tentativa de escrever fora do staging), manifesto divergente e entradas ausentes', async () => {
      const bom = path.join(destinoDir, 'banco-ok2.db'); new BetterSqlite3(bom).close()
      const fora = path.join(B.base, 'escapou.txt')
      for (const nomeRuim of ['../escapou.txt', '..\\escapou.txt', 'retencao/../../escapou.txt', 'banco/outro.db', 'C:/x.enc']) {
        await expect(forjar('f5.aureonbak', [{ nome: nomeRuim, origem: { memoria: Buffer.from('x') } }])).rejects.toMatchObject({ codigo: 'nome' })
        rmSync(path.join(destinoDir, 'f5.aureonbak'), { force: true })
      }
      expect(existsSync(fora)).toBe(false)
      // sem banco / sem chaves
      expect((await intocado(async () => prepararRestauracao({ arquivo: await forjar('f6.aureonbak', [chaves()]), senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('arquivo-invalido')
      expect((await intocado(async () => prepararRestauracao({ arquivo: await forjar('f7.aureonbak', [{ nome: NOME_BANCO, origem: { arquivo: bom } }]), senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('arquivo-invalido')
    })
  })

  it('backup válido: nada do estado atual é alterado pela preparação e o staging é descartável', async () => {
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
    const depois = fotografia(B.dados, B.idPath, B.contrPath)
    expect({ ...depois, pendencias: [] }).toEqual({ ...antes, pendencias: [] })
    expect(depois.pendencias).toEqual([path.basename(preparada.staging)])
    const { descartarRestauracaoPreparada } = await import('../../app/persistence/backup-completo.js')
    descartarRestauracaoPreparada(preparada, B.dados)
    expect(fotografia(B.dados, B.idPath, B.contrPath)).toEqual(antes)
  }, 60_000)
})

// =====================================================================================================================
describe('troca com diário: falha em qualquer ponto reverte; queda é revertida na abertura', () => {
  const PONTOS: PontoRestauracao[] = ['apos-diario', 'durante-guarda', 'apos-guardar-anterior', 'apos-instalar-banco', 'apos-instalar-retencao', 'apos-instalar-chaves', 'antes-concluir']

  async function cenario() {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    const arquivo = path.join(destinoDir, 'a.aureonbak')
    await criar(A, arquivo)
    const B = await novaInstalacao(cofreB)
    const docB = randomBytes(4000)
    B.opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em) VALUES (?, ?)').run(sha256Hex(docB), new Date().toISOString())
    await reterDocumento(opcoesRetencao(B), docB)
    resolverChaveIdentidadeConta({ diretorioDoBanco: B.dados, permitirGerar: true, cofre: cofreB })
    mkdirSync(path.dirname(B.idPath), { recursive: true })
    escreverIdentidadesPropriasDev(B.idPath, ['Identidade Antiga de B'])
    escreverContrapartesSensiveisDev(B.contrPath, ['contraparte antiga de B'])
    return { A, B, arquivo }
  }

  it.each(PONTOS)('falha injetada em "%s": estado idêntico ao original, sem diário nem anterior-* e o banco reabre', async (ponto) => {
    const { B, arquivo } = await cenario()
    await fechar(B)
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
    const erro = await falhaDe(aplicarRestauracao({
      preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath,
      falhaInjetada: (p) => { if (p === ponto) throw new Error('queda-simulada') }
    }))
    expect(erro).toBeInstanceOf(ErroRestauracao)
    const { descartarRestauracaoPreparada } = await import('../../app/persistence/backup-completo.js')
    descartarRestauracaoPreparada(preparada, B.dados)
    expect(fotografia(B.dados, B.idPath, B.contrPath)).toEqual(antes)
    await reabrir(B)
    expect(resumirDados(B.opened.sqlite).documentosRetidos).toBe(1)
  }, 90_000)

  it.each(PONTOS)('queda do app em "%s" (reversão não chegou a rodar): a abertura seguinte reverte tudo a partir do diário', async (ponto) => {
    const { B, arquivo } = await cenario()
    await fechar(B)
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
    // Fotografia do disco NO INSTANTE da "queda": cópia dos dados e dos arquivos externos.
    const queda = path.join(B.base, 'queda')
    const quedaDados = path.join(queda, 'dados'); const quedaId = path.join(queda, 'id.dpapi'); const quedaContr = path.join(queda, 'contr.dpapi')
    await falhaDe(aplicarRestauracao({
      preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath,
      falhaInjetada: (p) => {
        if (p !== ponto) return
        cpSync(B.dados, quedaDados, { recursive: true })
        if (existsSync(B.idPath)) cpSync(B.idPath, quedaId)
        if (existsSync(B.contrPath)) cpSync(B.contrPath, quedaContr)
        throw new Error('queda-simulada')
      }
    }))
    const resultado = recuperarRestauracaoInterrompida(quedaDados, { caminhoIdentidadesProprias: quedaId, caminhoContrapartes: quedaContr })
    expect(resultado).toBe('revertida')
    const recuperado = fotografia(quedaDados, quedaId, quedaContr)
    expect({ ...recuperado, pendencias: [] }).toEqual({ ...antes, pendencias: [] })
    expect(recuperado.pendencias).toEqual([]) // sem diário, sem anterior-*, sem staging
    expect(recuperarRestauracaoInterrompida(quedaDados, { caminhoIdentidadesProprias: quedaId, caminhoContrapartes: quedaContr })).toBe('nenhuma') // idempotente
  }, 90_000)

  it('restauração concluída com diário esquecido (queda após o fim): a abertura só limpa o diário e MANTÉM os dados restaurados', async () => {
    const { B, arquivo } = await cenario()
    await fechar(B)
    const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
    await aplicarRestauracao({ preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath })
    writeFileSync(path.join(B.dados, 'restauracao.diario.json'), JSON.stringify({ versao: 1, id: 'x', estado: 'concluido', anterior: readdirSync(B.dados).find((n) => n.startsWith('anterior-'))!, movidos: [], segredos: null }))
    const depois = fotografia(B.dados, B.idPath, B.contrPath)
    expect(recuperarRestauracaoInterrompida(B.dados, { caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath })).toBe('concluida')
    expect({ ...fotografia(B.dados, B.idPath, B.contrPath), pendencias: [] }).toEqual({ ...depois, pendencias: [] })
  }, 60_000)

  it('diário pendente impede nova restauração; diário ilegível não é "adivinhado"', async () => {
    const { B, arquivo } = await cenario()
    await fechar(B)
    const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
    writeFileSync(path.join(B.dados, 'restauracao.diario.json'), '{ nao eh json')
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    expect(await falhaDe(aplicarRestauracao({ preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath }))).toBeInstanceOf(ErroRestauracao)
    expect(() => recuperarRestauracaoInterrompida(B.dados, { caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath })).toThrow(ErroRestauracao)
    expect(fotografia(B.dados, B.idPath, B.contrPath).banco).toBe(antes.banco)
    rmSync(path.join(B.dados, 'restauracao.diario.json'))
  }, 60_000)
})

// =====================================================================================================================
describe('serviço de backup (orquestração da tela)', () => {
  function montar(inst: Instalacao, sobrescritas: Partial<DependenciasBackup> & { arquivoEscolhido?: string | null } = {}) {
    const eventos = { fechou: 0, reiniciou: 0 }
    const deps: DependenciasBackup = {
      obterSqlite: () => inst.opened.sqlite, diretorioDados: inst.dados, cofre: inst.cofre,
      caminhoIdentidadesProprias: inst.idPath, caminhoContrapartes: inst.contrPath, container: RAPIDO,
      dialogos: { salvar: async () => (sobrescritas.arquivoEscolhido === undefined ? path.join(destinoDir, 'svc.aureonbak') : sobrescritas.arquivoEscolhido), abrir: async () => (sobrescritas.arquivoEscolhido === undefined ? path.join(destinoDir, 'svc.aureonbak') : sobrescritas.arquivoEscolhido) },
      ocupado: () => false,
      fecharBanco: async () => { eventos.fechou += 1; await fechar(inst) },
      reiniciar: () => { eventos.reiniciou += 1 },
      ...sobrescritas
    }
    return { servico: criarServicoBackup(deps), eventos }
  }

  it('criar: valida senhas, respeita o cancelamento do diálogo e informa o resultado; o estado passa a "ok"', async () => {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    const { servico } = montar(A)
    expect(servico.estado()).toMatchObject({ lembrete: 'nunca', ultimoBackupEm: null })
    expect(await servico.criar({ senha: 'curta', confirmacao: 'curta' })).toMatchObject({ ok: false, codigo: 'senha-curta' })
    expect(await servico.criar({ senha: SENHA, confirmacao: SENHA + 'x' })).toMatchObject({ ok: false, codigo: 'senhas-diferentes' })
    expect(await montar(A, { arquivoEscolhido: null }).servico.criar({ senha: SENHA, confirmacao: SENHA })).toMatchObject({ ok: false, codigo: 'cancelado' })
    expect(servico.estado().lembrete).toBe('nunca')
    const r = await servico.criar({ senha: SENHA, confirmacao: SENHA })
    expect(r).toMatchObject({ ok: true, documentos: 4, documentosRetidos: 4 })
    expect(servico.estado()).toMatchObject({ lembrete: 'ok' })
    const de_novo = await servico.criar({ senha: SENHA, confirmacao: SENHA })
    expect(de_novo).toMatchObject({ ok: false, codigo: 'destino-existe' })
  }, 90_000)

  it('restaurar: dois passos (verificar → confirmar), com fechar banco e reiniciar; token inválido, ocupado e cancelamento', async () => {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    await montar(A).servico.criar({ senha: SENHA, confirmacao: SENHA })

    const B = await novaInstalacao(cofreB)
    let ocupado = false
    const { servico, eventos } = montar(B, { ocupado: () => ocupado })
    expect(await servico.prepararRestauracao({ senha: 'errada-errada-errada' })).toMatchObject({ ok: false, codigo: 'senha-incorreta', mensagem: 'Senha incorreta.' })
    ocupado = true
    expect(await servico.prepararRestauracao({ senha: SENHA })).toMatchObject({ ok: false, codigo: 'ocupado' })
    ocupado = false
    const prep = await servico.prepararRestauracao({ senha: SENHA })
    expect(prep).toMatchObject({ ok: true, backup: { documentos: 4, documentosRetidos: 4 }, atual: { documentos: 0, documentosRetidos: 0, lancamentos: 0 } })
    if (!prep.ok) return
    expect(await servico.confirmarRestauracao({ token: 'token-errado' })).toMatchObject({ ok: false })
    expect(eventos.fechou).toBe(0) // nada foi fechado/trocado sem o token certo
    ocupado = true
    expect(await servico.confirmarRestauracao({ token: prep.token })).toMatchObject({ ok: false, codigo: 'ocupado' })
    ocupado = false
    servico.cancelarRestauracao()
    expect(await servico.confirmarRestauracao({ token: prep.token })).toMatchObject({ ok: false }) // cancelado: não restaura
    expect(fotografia(B.dados, B.idPath, B.contrPath).pendencias).toEqual([])

    const prep2 = await servico.prepararRestauracao({ senha: SENHA })
    if (!prep2.ok) throw new Error('esperava ok')
    expect(await servico.confirmarRestauracao({ token: prep2.token })).toEqual({ ok: true })
    expect(eventos).toEqual({ fechou: 1, reiniciou: 1 })
    await reabrir(B)
    expect(resumirDados(B.opened.sqlite).documentosRetidos).toBe(4)
  }, 120_000)

  it('falha na troca devolve erro, reverte e reinicia o app (o banco já estava fechado)', async () => {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    await montar(A).servico.criar({ senha: SENHA, confirmacao: SENHA })
    const B = await novaInstalacao(cofreB)
    const { servico, eventos } = montar(B, { cofre: { ...cofreB, selar: () => { throw new Error('cofre-falhou') } } })
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    const prep = await servico.prepararRestauracao({ senha: SENHA })
    if (!prep.ok) throw new Error('esperava ok')
    const r = await servico.confirmarRestauracao({ token: prep.token })
    expect(r).toMatchObject({ ok: false, codigo: 'armazenamento' })
    expect(eventos.reiniciou).toBe(1)
    expect({ ...fotografia(B.dados, B.idPath, B.contrPath), pendencias: [] }).toEqual({ ...antes, pendencias: [] })
  }, 120_000)
})

// =====================================================================================================================
describe('lembrete e sigilo', () => {
  it('lembrete: sem dados, nunca, vencido (>30 dias) e em dia', () => {
    const agora = new Date('2026-10-09T12:00:00Z')
    expect(calcularLembrete(null, false, agora)).toBe('sem-dados')
    expect(calcularLembrete(null, true, agora)).toBe('nunca')
    expect(calcularLembrete('2026-09-20T12:00:00Z', true, agora)).toBe('ok')
    expect(calcularLembrete('2026-09-08T11:59:00Z', true, agora)).toBe('vencido')
    expect(calcularLembrete('2026-08-01T00:00:00Z', false, agora)).toBe('sem-dados')
  })

  it('estado do lembrete ausente/corrompido vira "nunca fez backup", nunca erro', async () => {
    const A = await novaInstalacao(cofreA)
    expect(lerUltimoBackup(A.dados)).toBeNull()
    writeFileSync(path.join(A.dados, 'backup-estado.json'), 'lixo')
    expect(lerUltimoBackup(A.dados)).toBeNull()
    registrarBackupFeito(A.dados, '2026-10-01T00:00:00.000Z')
    expect(lerUltimoBackup(A.dados)).toBe('2026-10-01T00:00:00.000Z')
  })

  it('o arquivo de backup não contém senha, conteúdo dos documentos, banco legível nem chaves em claro', async () => {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    const destino = path.join(destinoDir, 'sigilo.aureonbak')
    await criar(A, destino)
    const bytes = readFileSync(destino)
    const chaveRet = resolverChaveRetencao({ diretorioDoBanco: A.dados, permitirGerar: false, cofre: cofreA })
    expect(chaveRet.estado).toBe('ok')
    const proibidos = [SENHA, 'SQLite format 3', 'Fulano Sintetico', 'contraparte sintetica', chaveRet.estado === 'ok' ? Buffer.from(chaveRet.chave).toString('base64') : 'x']
    for (const p of proibidos) expect(bytes.includes(Buffer.from(p))).toBe(false)
  }, 60_000)

  it('erros e logs de todo o fluxo não vazam a senha nem dados', async () => {
    const espioes = (['log', 'error', 'warn', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined))
    const A = await novaInstalacao(cofreA)
    await popular(A)
    const destino = path.join(destinoDir, 'log.aureonbak')
    const SEGREDO = 'SENHA-UNICA-DO-TESTE-DE-LOG-77'
    const erros: Array<Error | undefined> = []
    erros.push(await falhaDe(criar(A, destino, { senha: 'curta' })))
    await criar(A, destino, { senha: SEGREDO })
    const B = await novaInstalacao(cofreB)
    erros.push(await falhaDe(prepararRestauracao({ arquivo: destino, senha: SEGREDO + 'x', diretorioDados: B.dados })))
    const ruim = readFileSync(destino); ruim[ruim.length - 2] = ruim[ruim.length - 2]! ^ 1
    writeFileSync(path.join(destinoDir, 'ruim.aureonbak'), ruim)
    erros.push(await falhaDe(prepararRestauracao({ arquivo: path.join(destinoDir, 'ruim.aureonbak'), senha: SEGREDO, diretorioDados: B.dados })))
    expect(erros.every((e) => e instanceof ErroBackupCompleto || e instanceof ErroRestauracao)).toBe(true)
    const tudo = erros.map((e) => `${e!.message}|${JSON.stringify(e)}|${e!.stack}`).join('\n') + espioes.map((s) => JSON.stringify(s.mock.calls)).join('')
    for (const p of [SEGREDO, 'Fulano Sintetico', path.basename(A.base)]) expect(tudo.includes(p)).toBe(false)
  }, 90_000)
})

// =====================================================================================================================
describe('Reversão retomável: interrupção durante a própria reversão nunca perde o banco original', () => {
  /** Restauração TOTALMENTE instalada com diário aberto, congelada no disco (cópia) como se o app tivesse caído nesse instante. */
  async function quedaComTudoInstalado() {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    const arquivo = path.join(destinoDir, 'a.aureonbak')
    await criar(A, arquivo)
    const B = await novaInstalacao(cofreB)
    const docB = randomBytes(4000)
    B.opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em) VALUES (?, ?)').run(sha256Hex(docB), new Date().toISOString())
    await reterDocumento(opcoesRetencao(B), docB)
    resolverChaveIdentidadeConta({ diretorioDoBanco: B.dados, permitirGerar: true, cofre: cofreB })
    mkdirSync(path.dirname(B.idPath), { recursive: true })
    escreverIdentidadesPropriasDev(B.idPath, ['Identidade Antiga de B'])
    escreverContrapartesSensiveisDev(B.contrPath, ['contraparte antiga de B'])
    await fechar(B)
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
    const queda = path.join(B.base, 'queda')
    const dados = path.join(queda, 'dados'); const id = path.join(queda, 'id.dpapi'); const contr = path.join(queda, 'contr.dpapi')
    await falhaDe(aplicarRestauracao({
      preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath,
      falhaInjetada: (p) => {
        if (p !== 'antes-concluir') return
        cpSync(B.dados, dados, { recursive: true })
        cpSync(B.idPath, id); cpSync(B.contrPath, contr)
        throw new Error('queda-simulada')
      }
    }))
    return { dados, id, contr, antes, externos: { caminhoIdentidadesProprias: id, caminhoContrapartes: contr }, bancoOriginal: antes.banco! }
  }
  const dirAnterior = (dados: string) => path.join(dados, readdirSync(dados).find((n) => n.startsWith('anterior-'))!)
  const bancoOriginalPresente = (dados: string, sha256: string) => {
    const emDados = talvezSha(path.join(dados, 'aureon.db'))
    const ant = readdirSync(dados).find((n) => n.startsWith('anterior-'))
    const emAnterior = ant ? talvezSha(path.join(dados, ant, 'aureon.db')) : null
    return emDados === sha256 || emAnterior === sha256
  }
  /** Lança na N-ésima passagem pelo ponto indicado (simula a queda naquele instante). */
  const quedaEm = (ponto: string, ocorrencia = 1) => { let n = 0; return (p: string) => { if (p === ponto && ++n === ocorrencia) throw new Error('queda-na-reversao') } }

  it('REPRODUÇÃO do defeito: banco original JÁ devolvido e reversão interrompida; a recuperação seguinte NÃO pode apagá-lo', async () => {
    const q = await quedaComTudoInstalado()
    // estado deixado por uma reversão interrompida logo depois de devolver o banco (o diário ainda não foi removido)
    rmSync(path.join(q.dados, 'aureon.db'))
    renameSync(path.join(dirAnterior(q.dados), 'aureon.db'), path.join(q.dados, 'aureon.db'))
    expect(sha(path.join(q.dados, 'aureon.db'))).toBe(q.bancoOriginal)
    recuperarRestauracaoInterrompida(q.dados, q.externos)
    expect(talvezSha(path.join(q.dados, 'aureon.db')), 'banco original preservado').toBe(q.bancoOriginal)
    expect({ ...fotografia(q.dados, q.id, q.contr), pendencias: [] }).toEqual({ ...q.antes, pendencias: [] })
  }, 90_000)

  it('REPRODUÇÃO do defeito (identidades): reversão interrompida depois de limpar a cópia dos segredos não apaga a lista original devolvida', async () => {
    const q = await quedaComTudoInstalado()
    // simula: identidades originais já devolvidas e a pasta de cópias já limpa, diário ainda aberto
    cpSync(path.join(dirAnterior(q.dados), 'segredos', 'identidades.dpapi'), q.id)
    cpSync(path.join(dirAnterior(q.dados), 'segredos', 'contrapartes.dpapi'), q.contr)
    rmSync(path.join(dirAnterior(q.dados), 'segredos'), { recursive: true, force: true })
    recuperarRestauracaoInterrompida(q.dados, q.externos)
    expect(talvezSha(q.id), 'identidades originais preservadas').toBe(q.antes.identidades)
    expect(talvezSha(q.contr), 'contrapartes originais preservadas').toBe(q.antes.contrapartes)
    expect({ ...fotografia(q.dados, q.id, q.contr), pendencias: [] }).toEqual({ ...q.antes, pendencias: [] })
  }, 90_000)

  const PONTOS_REVERSAO: Array<[string, number]> = [
    ['reversao-inicio', 1], ['reversao-apos-segredos', 1],
    ['reversao-apos-devolver', 1], ['reversao-apos-devolver', 2], ['reversao-apos-devolver', 3], ['reversao-apos-devolver', 4],
    ['reversao-antes-limpar', 1], ['reversao-antes-diario', 1]
  ]

  it.each(PONTOS_REVERSAO)('queda na reversão em "%s" (#%i): o banco original nunca se perde e a recuperação seguinte conclui o estado original', async (ponto, ocorrencia) => {
    const q = await quedaComTudoInstalado()
    expect(() => recuperarRestauracaoInterrompida(q.dados, q.externos, { falhaInjetada: quedaEm(ponto, ocorrencia) })).toThrow('queda-na-reversao')
    expect(bancoOriginalPresente(q.dados, q.bancoOriginal), 'original em dados/ ou anterior-*/ logo após a queda').toBe(true)
    expect(recuperarRestauracaoInterrompida(q.dados, q.externos)).toBe('revertida')
    expect({ ...fotografia(q.dados, q.id, q.contr), pendencias: [] }).toEqual({ ...q.antes, pendencias: [] })
    expect(fotografia(q.dados, q.id, q.contr).pendencias).toEqual([]) // sem diário, sem anterior-*, sem staging
    expect(recuperarRestauracaoInterrompida(q.dados, q.externos)).toBe('nenhuma')
    const aberto = new BetterSqlite3(path.join(q.dados, 'aureon.db'), { readonly: true })
    try { expect(aberto.pragma('integrity_check', { simple: true })).toBe('ok') } finally { aberto.close() }
  }, 90_000)

  it('várias recuperações consecutivas, cada uma interrompida num ponto diferente, e por fim uma completa: sempre o mesmo banco original', async () => {
    const q = await quedaComTudoInstalado()
    const sequencia: Array<[string, number]> = [['reversao-apos-devolver', 1], ['reversao-inicio', 1], ['reversao-apos-devolver', 2], ['reversao-antes-limpar', 1], ['reversao-antes-diario', 1]]
    for (const [ponto, ocorrencia] of sequencia) {
      // cada tentativa PRECISA ser realmente interrompida no ponto indicado (senão o teste não provaria a retomada)
      expect(() => recuperarRestauracaoInterrompida(q.dados, q.externos, { falhaInjetada: quedaEm(ponto, ocorrencia) }), `interrupção em ${ponto}#${ocorrencia}`).toThrow('queda-na-reversao')
      expect(bancoOriginalPresente(q.dados, q.bancoOriginal), `original presente após interrupção em ${ponto}#${ocorrencia}`).toBe(true)
    }
    recuperarRestauracaoInterrompida(q.dados, q.externos)
    expect({ ...fotografia(q.dados, q.id, q.contr), pendencias: [] }).toEqual({ ...q.antes, pendencias: [] })
    expect(recuperarRestauracaoInterrompida(q.dados, q.externos)).toBe('nenhuma')
  }, 90_000)

  it('queda também na reversão imediata de aplicarRestauracao: a próxima abertura conclui sem perder o original', async () => {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    const arquivo = path.join(destinoDir, 'a.aureonbak')
    await criar(A, arquivo)
    const B = await novaInstalacao(cofreB)
    mkdirSync(path.dirname(B.idPath), { recursive: true })
    escreverIdentidadesPropriasDev(B.idPath, ['Identidade Antiga de B'])
    resolverChaveRetencao({ diretorioDoBanco: B.dados, permitirGerar: true, cofre: cofreB })
    await fechar(B)
    const antes = fotografia(B.dados, B.idPath, B.contrPath)
    const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
    await falhaDe(aplicarRestauracao({
      preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath,
      falhaInjetada: (p) => { if (p === 'apos-instalar-chaves' || p === 'reversao-apos-devolver') throw new Error('queda') }
    }))
    // a reversão imediata caiu no meio: há diário pendente; o original está em dados/ ou anterior-*/
    expect(existsSync(path.join(B.dados, 'restauracao.diario.json'))).toBe(true)
    expect(bancoOriginalPresente(B.dados, antes.banco!)).toBe(true)
    expect(recuperarRestauracaoInterrompida(B.dados, { caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath })).toBe('revertida')
    expect({ ...fotografia(B.dados, B.idPath, B.contrPath), pendencias: [] }).toEqual({ ...antes, pendencias: [] })
  }, 90_000)
})

// =====================================================================================================================
describe('O backup nunca omite documentos retidos referenciados pelo banco', () => {
  const novoDocumentoRetido = async (inst: Instalacao) => {
    const b = randomBytes(30_000)
    inst.opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em) VALUES (?, ?)').run(sha256Hex(b), new Date().toISOString())
    await reterDocumento(opcoesRetencao(inst), b)
    return b
  }
  async function restaurarEmOutro(arquivo: string) {
    const B = await novaInstalacao(cofreB)
    const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
    await fechar(B)
    await aplicarRestauracao({ preparada, diretorioDados: B.dados, cofre: cofreB, caminhoIdentidadesProprias: B.idPath, caminhoContrapartes: B.contrPath })
    await reabrir(B)
    return B
  }
  const idsDasLinhas = (inst: Instalacao) => (inst.opened.sqlite.prepare('SELECT documento_fisico_id id FROM documento_retido').all() as Array<{ id: string }>).map((r) => r.id).sort()

  it('REPRODUÇÃO do defeito: retenção que ocorre entre a listagem dos arquivos e o snapshot — o backup traz o arquivo de TODA linha do snapshot', async () => {
    const A = await novaInstalacao(cofreA)
    const { documentos } = await popular(A)
    let extra: Buffer | null = null
    gancho.antes = async () => { extra = await novoDocumentoRetido(A) } // retenção "simultânea", imediatamente antes do snapshot
    const arquivo = path.join(destinoDir, 'corrida.aureonbak')
    const feito = await criar(A, arquivo)
    gancho.antes = null
    expect(extra).not.toBeNull()
    expect(feito.resumo.documentosRetidos).toBe(5)
    const B = await restaurarEmOutro(arquivo)
    expect(idsDasLinhas(B)).toEqual(idsDasLinhas(A))
    for (const doc of [...documentos, extra!]) expect(Buffer.compare(lerDocumentoRetido(opcoesRetencao(B), sha256Hex(doc)), doc)).toBe(0)
  }, 120_000)

  it('retenção logo DEPOIS do snapshot: o backup é consistente (a linha nova não está no snapshot; o arquivo novo não entra) e restaura', async () => {
    const A = await novaInstalacao(cofreA)
    const { documentos } = await popular(A)
    gancho.depois = async () => { await novoDocumentoRetido(A) }
    const arquivo = path.join(destinoDir, 'depois.aureonbak')
    const feito = await criar(A, arquivo)
    gancho.depois = null
    expect(feito.resumo.documentosRetidos).toBe(4) // o que o snapshot viu
    const B = await restaurarEmOutro(arquivo)
    expect(resumirDados(B.opened.sqlite).documentosRetidos).toBe(4)
    for (const doc of documentos) expect(Buffer.compare(lerDocumentoRetido(opcoesRetencao(B), sha256Hex(doc)), doc)).toBe(0)
  }, 120_000)

  it('arquivo cifrado referenciado pelo banco desaparece depois do snapshot: backup RECUSADO, nada publicado, nada sobrando', async () => {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    gancho.depois = async () => { rmSync(path.join(A.dados, 'retencao', readdirSync(path.join(A.dados, 'retencao'))[0]!)) }
    const destino = path.join(destinoDir, 'inconsistente.aureonbak')
    const erro = await falhaDe(criar(A, destino))
    gancho.depois = null
    expect(erro?.codigo).toBe('retencao-inconsistente')
    expect(existsSync(destino)).toBe(false)
    expect(readdirSync(destinoDir).filter((n) => n.includes('.tmp-'))).toEqual([])
    expect(fotografia(A.dados, A.idPath, A.contrPath).pendencias).toEqual([])
    expect(lerUltimoBackup(A.dados)).toBeNull()
  }, 90_000)

  it('arquivo de OUTRO documento ou sem registro no banco (órfão) não entra no backup; só o que o banco referencia', async () => {
    const A = await novaInstalacao(cofreA)
    await popular(A)
    writeFileSync(path.join(A.dados, 'retencao', `${'b'.repeat(64)}.enc`), randomBytes(100)) // órfão sem linha (ex.: queda entre arquivo e registro)
    const arquivo = path.join(destinoDir, 'orfao.aureonbak')
    await criar(A, arquivo)
    const B = await restaurarEmOutro(arquivo)
    expect(readdirSync(path.join(B.dados, 'retencao')).sort()).toEqual(idsDasLinhas(A).map((i) => `${i}.enc`).sort())
  }, 90_000)

  it('concorrência real: retenções simultâneas ao backup (3 rodadas) — o arquivo restaurado é sempre consistente', async () => {
    for (let rodada = 0; rodada < 3; rodada++) {
      const A = await novaInstalacao(cofreA)
      await popular(A)
      const arquivo = path.join(destinoDir, `rodada-${rodada}.aureonbak`)
      const retencoes = Promise.all(Array.from({ length: 5 }, () => novoDocumentoRetido(A)))
      const [feito] = await Promise.all([criar(A, arquivo), retencoes])
      expect(feito.resumo.documentosRetidos).toBeGreaterThanOrEqual(4)
      const B = await restaurarEmOutro(arquivo)
      const linhasB = idsDasLinhas(B)
      expect(linhasB.length).toBe(feito.resumo.documentosRetidos)
      for (const id of linhasB) expect(lerDocumentoRetido(opcoesRetencao(B), id).length).toBeGreaterThan(0) // toda linha tem seu arquivo legível
      expect(readdirSync(path.join(B.dados, 'retencao')).length).toBe(linhasB.length)
    }
  }, 240_000)

  describe('validação na preparação da restauração (backup forjado ou incompleto)', () => {
    async function forjarComBancoReal(A: Instalacao, nome: string, entradasEnc: string[], chavesExtra: Record<string, unknown> = {}) {
      const snap = path.join(destinoDir, `snap-${nome}.db`)
      await A.opened.sqlite.backup(snap)
      const copia = new BetterSqlite3(snap, { readonly: true })
      const tabelas = impressaoTabelas(copia); const resumo = resumirDados(copia)
      copia.close()
      const dek = resolverChaveRetencao({ diretorioDoBanco: A.dados, permitirGerar: false, cofre: cofreA })
      const entradas: EntradaParaArquivar[] = [
        { nome: NOME_BANCO, origem: { arquivo: snap } },
        ...entradasEnc.map((n): EntradaParaArquivar => ({ nome: `retencao/${n}`, origem: { arquivo: path.join(A.dados, 'retencao', n) } })),
        { nome: NOME_CHAVES, origem: { memoria: Buffer.from(JSON.stringify({ formato: 1, chaveRetencao: dek.estado === 'ok' ? Buffer.from(dek.chave).toString('base64') : null, chaveIdentidadeConta: null, identidadesProprias: null, contrapartesSensiveis: null, ...chavesExtra })) } }
      ]
      const destino = path.join(destinoDir, `${nome}.aureonbak`)
      const montar = (r: unknown) => Buffer.from(JSON.stringify({ formato: 1, criadoEm: new Date().toISOString(), versaoMigrations: VERSAO_ATUAL_MIGRATIONS, resumo, tabelas, entradas: r }))
      await pipeline(Readable.from(empacotar(entradas, montar)), await criarCifradorBackup(SENHA, RAPIDO), createWriteStream(destino))
      return destino
    }

    it('banco referencia documentos que NÃO estão no backup: backup-incompleto, dados atuais intocados', async () => {
      const A = await novaInstalacao(cofreA)
      await popular(A)
      const todos = readdirSync(path.join(A.dados, 'retencao')).sort()
      const arquivo = await forjarComBancoReal(A, 'faltando', todos.slice(0, 2))
      const B = await novaInstalacao(cofreB)
      const antes = fotografia(B.dados, B.idPath, B.contrPath)
      expect((await falhaDe(prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('backup-incompleto')
      expect(fotografia(B.dados, B.idPath, B.contrPath)).toEqual(antes)
    }, 90_000)

    it('backup traz arquivo cifrado SEM linha correspondente no banco: backup-incompleto', async () => {
      const A = await novaInstalacao(cofreA)
      await popular(A)
      const todos = readdirSync(path.join(A.dados, 'retencao')).sort()
      A.opened.sqlite.prepare('DELETE FROM documento_retido WHERE documento_fisico_id = ?').run(todos[0]!.slice(0, 64))
      const arquivo = await forjarComBancoReal(A, 'sobrando', todos)
      const B = await novaInstalacao(cofreB)
      expect((await falhaDe(prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })))?.codigo).toBe('backup-incompleto')
      expect(fotografia(B.dados, B.idPath, B.contrPath).pendencias).toEqual([])
    }, 90_000)

    it('backup íntegro e completo continua sendo aceito (controle)', async () => {
      const A = await novaInstalacao(cofreA)
      await popular(A)
      const arquivo = await forjarComBancoReal(A, 'controle', readdirSync(path.join(A.dados, 'retencao')).sort())
      const B = await novaInstalacao(cofreB)
      const preparada = await prepararRestauracao({ arquivo, senha: SENHA, diretorioDados: B.dados })
      expect(preparada.manifesto.resumo.documentosRetidos).toBe(4)
    }, 90_000)
  })

  describe('exclusão entre backup e importação/OCR/retenção (serviço)', () => {
    it('com importação ou OCR em andamento o backup NÃO começa (nem abre o diálogo); durante o backup novas importações ficam bloqueadas', async () => {
      const A = await novaInstalacao(cofreA)
      await popular(A)
      let ocupado = true
      let dialogos = 0
      const eventos = { bloqueadoDuranteBackup: null as null | boolean }
      let servico: ReturnType<typeof criarServicoBackup>
      const deps: DependenciasBackup = {
        obterSqlite: () => A.opened.sqlite, diretorioDados: A.dados, cofre: A.cofre, caminhoIdentidadesProprias: A.idPath, caminhoContrapartes: A.contrPath, container: RAPIDO,
        dialogos: { salvar: async () => { dialogos += 1; return path.join(destinoDir, 'excl.aureonbak') }, abrir: async () => null },
        ocupado: () => ocupado, fecharBanco: async () => undefined, reiniciar: () => undefined
      }
      servico = criarServicoBackup(deps)
      expect(await servico.criar({ senha: SENHA, confirmacao: SENHA })).toMatchObject({ ok: false, codigo: 'ocupado' })
      expect(dialogos).toBe(0)
      expect(existsSync(path.join(destinoDir, 'excl.aureonbak'))).toBe(false)
      ocupado = false
      expect(servico.importacaoBloqueada()).toBe(false)
      gancho.antes = async () => { eventos.bloqueadoDuranteBackup = servico.importacaoBloqueada() }
      expect(await servico.criar({ senha: SENHA, confirmacao: SENHA })).toMatchObject({ ok: true })
      gancho.antes = null
      expect(eventos.bloqueadoDuranteBackup).toBe(true)
      expect(servico.importacaoBloqueada()).toBe(false) // liberado ao terminar
    }, 90_000)

    it('importação iniciada enquanto o usuário escolhia o arquivo: o backup desiste antes de copiar nada', async () => {
      const A = await novaInstalacao(cofreA)
      await popular(A)
      let ocupado = false
      const servico = criarServicoBackup({
        obterSqlite: () => A.opened.sqlite, diretorioDados: A.dados, cofre: A.cofre, caminhoIdentidadesProprias: A.idPath, caminhoContrapartes: A.contrPath, container: RAPIDO,
        dialogos: { salvar: async () => { ocupado = true; return path.join(destinoDir, 'durante-dialogo.aureonbak') }, abrir: async () => null },
        ocupado: () => ocupado, fecharBanco: async () => undefined, reiniciar: () => undefined
      })
      expect(await servico.criar({ senha: SENHA, confirmacao: SENHA })).toMatchObject({ ok: false, codigo: 'ocupado' })
      expect(existsSync(path.join(destinoDir, 'durante-dialogo.aureonbak'))).toBe(false)
      expect(servico.importacaoBloqueada()).toBe(false)
    }, 60_000)
  })
})
