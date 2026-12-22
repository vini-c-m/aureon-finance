import { describe, expect, it, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  resolveDatabasePath,
  verificarIdentidadeAppAntesDeAbrir,
  verificarHashEsperadoAntesDeAbrir,
  DatabaseConfigurationError,
  IdentidadeAppInesperadaError,
  HashInesperadoError
} from '../../app/persistence/db-path.js'

describe('resolveDatabasePath — isolamento teste/produção', () => {
  it('em modo teste, exige disposablePath explícito e não deriva de produção', () => {
    const path = resolveDatabasePath({ mode: 'test', disposablePath: '/tmp/aureon-disposable.db' })
    expect(path).toBe('/tmp/aureon-disposable.db')
  })

  it('em modo teste sem disposablePath, aborta antes de qualquer abertura de banco', () => {
    expect(() => resolveDatabasePath({ mode: 'test' })).toThrow(DatabaseConfigurationError)
    expect(() => resolveDatabasePath({ mode: 'test', disposablePath: '' })).toThrow(
      DatabaseConfigurationError
    )
    expect(() => resolveDatabasePath({ mode: 'test', disposablePath: '   ' })).toThrow(
      DatabaseConfigurationError
    )
  })

  it('em modo teste, nunca retorna um caminho derivado de productionDataDir', () => {
    // Mesmo se productionDataDir vier preenchido por engano, modo teste ignora e exige disposablePath.
    expect(() =>
      resolveDatabasePath({ mode: 'test', productionDataDir: '/Users/eduardo/AppData/Aureon' })
    ).toThrow(DatabaseConfigurationError)
  })

  it('em modo produção, deriva o caminho de productionDataDir com nome de arquivo fixo', () => {
    const path = resolveDatabasePath({ mode: 'production', productionDataDir: '/data/aureon' })
    expect(path).toBe('/data/aureon/aureon.db')
  })

  it('em modo produção sem productionDataDir, aborta', () => {
    expect(() => resolveDatabasePath({ mode: 'production' })).toThrow(DatabaseConfigurationError)
  })
})

describe('verificarIdentidadeAppAntesDeAbrir — incidente de rollout (2026-09-28): nunca confiar em userData sem confirmar a identidade do app', () => {
  it('identidade e userData corretos (userData = <appData>/aureon-finance-portfolio): não lança', () => {
    expect(() =>
      verificarIdentidadeAppAntesDeAbrir({
        appName: 'aureon-finance-portfolio',
        appDataDir: 'C:\\Users\\alguem\\AppData\\Roaming',
        userDataDir: 'C:\\Users\\alguem\\AppData\\Roaming\\aureon-finance-portfolio'
      })
    ).not.toThrow()
  })

  it('identidade e userData corretos com separador Unix: não lança', () => {
    expect(() =>
      verificarIdentidadeAppAntesDeAbrir({ appName: 'aureon-finance-portfolio', appDataDir: '/home/alguem/.config', userDataDir: '/home/alguem/.config/aureon-finance-portfolio' })
    ).not.toThrow()
  })

  it('correto mesmo com barra final e caixa diferente (normalização de caminho)', () => {
    expect(() =>
      verificarIdentidadeAppAntesDeAbrir({
        appName: 'aureon-finance-portfolio',
        appDataDir: 'C:\\Users\\alguem\\AppData\\Roaming\\',
        userDataDir: 'C:\\USERS\\alguem\\AppData\\Roaming\\Aureon-Finance-Portfolio\\'
      })
    ).not.toThrow()
  })

  it('identidade errada ("Electron", padrão do Electron quando lançado apontando direto para um arquivo .js): lança ANTES de qualquer acesso a banco', () => {
    expect(() =>
      verificarIdentidadeAppAntesDeAbrir({ appName: 'Electron', appDataDir: 'C:\\Users\\alguem\\AppData\\Roaming', userDataDir: 'C:\\Users\\alguem\\AppData\\Roaming\\Electron' })
    ).toThrow(IdentidadeAppInesperadaError)
  })

  it('identidade certa mas userData configurado para outra pasta (mesmo appData): lança mesmo assim (defesa em profundidade)', () => {
    expect(() =>
      verificarIdentidadeAppAntesDeAbrir({ appName: 'aureon-finance-portfolio', appDataDir: 'C:\\Users\\alguem\\AppData\\Roaming', userDataDir: 'C:\\Users\\alguem\\AppData\\Roaming\\Electron' })
    ).toThrow(IdentidadeAppInesperadaError)
  })

  it('userData certo mas identidade errada: lança mesmo assim', () => {
    expect(() =>
      verificarIdentidadeAppAntesDeAbrir({ appName: 'Electron', appDataDir: 'C:\\Users\\alguem\\AppData\\Roaming', userDataDir: 'C:\\Users\\alguem\\AppData\\Roaming\\aureon-finance-portfolio' })
    ).toThrow(IdentidadeAppInesperadaError)
  })

  it('CAMINHO FALSO que termina no mesmo nome, mas fora de qualquer appData real: lança (a comparação é pelo caminho ABSOLUTO, nunca só o último segmento)', () => {
    expect(() =>
      verificarIdentidadeAppAntesDeAbrir({
        appName: 'aureon-finance-portfolio',
        appDataDir: 'C:\\Users\\alguem\\AppData\\Roaming',
        userDataDir: 'C:\\Temp\\qualquercoisa\\aureon-finance-portfolio'
      })
    ).toThrow(IdentidadeAppInesperadaError)
  })

  it('CAMINHO FALSO em outro perfil de usuário terminando no mesmo nome: lança', () => {
    expect(() =>
      verificarIdentidadeAppAntesDeAbrir({
        appName: 'aureon-finance-portfolio',
        appDataDir: 'C:\\Users\\alguem\\AppData\\Roaming',
        userDataDir: 'C:\\Users\\outrapessoa\\AppData\\Roaming\\aureon-finance-portfolio'
      })
    ).toThrow(IdentidadeAppInesperadaError)
  })

  it('mensagem de erro nunca inclui dado sensível — só os valores estruturais já fornecidos', () => {
    try {
      verificarIdentidadeAppAntesDeAbrir({ appName: 'Electron', appDataDir: 'C:\\Users\\alguem\\AppData\\Roaming', userDataDir: 'C:\\Users\\alguem\\AppData\\Roaming\\Electron' })
      expect.unreachable()
    } catch (erro) {
      expect(erro).toBeInstanceOf(IdentidadeAppInesperadaError)
      expect((erro as Error).message).toContain('aureon-finance-portfolio')
      expect((erro as Error).message).toContain('Electron')
    }
  })
})

describe('verificarHashEsperadoAntesDeAbrir — portão de hash para rollout', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('sem hash esperado (uso normal do app): nunca lança, mesmo com o arquivo existindo', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'aureon-hash-gate-'))
    const arquivo = path.join(dir, 'aureon.db')
    writeFileSync(arquivo, 'conteudo-qualquer')
    expect(() => verificarHashEsperadoAntesDeAbrir(arquivo, undefined)).not.toThrow()
    expect(() => verificarHashEsperadoAntesDeAbrir(arquivo, '')).not.toThrow()
  })

  it('banco AUSENTE com hash esperado definido: lança — um rollout que declara um hash esperado sempre espera um banco EXISTENTE', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'aureon-hash-gate-'))
    expect(() => verificarHashEsperadoAntesDeAbrir(path.join(dir, 'nao-existe.db'), 'a'.repeat(64))).toThrow(HashInesperadoError)
  })

  it('banco ausente SEM hash esperado (uso normal, primeira execução real do app): nunca lança', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'aureon-hash-gate-'))
    expect(() => verificarHashEsperadoAntesDeAbrir(path.join(dir, 'nao-existe.db'), undefined)).not.toThrow()
  })

  it('hash esperado bate com o hash real: não lança', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'aureon-hash-gate-'))
    const arquivo = path.join(dir, 'aureon.db')
    writeFileSync(arquivo, 'conteudo-do-banco')
    const hashReal = createHash('sha256').update('conteudo-do-banco').digest('hex')
    expect(() => verificarHashEsperadoAntesDeAbrir(arquivo, hashReal)).not.toThrow()
    expect(() => verificarHashEsperadoAntesDeAbrir(arquivo, hashReal.toUpperCase())).not.toThrow() // não sensível a maiúsculas
  })

  it('hash esperado diverge do hash real: lança ANTES de qualquer backup/migration/chave — nunca corrige nem ignora', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'aureon-hash-gate-'))
    const arquivo = path.join(dir, 'aureon.db')
    writeFileSync(arquivo, 'conteudo-do-banco')
    const hashErrado = 'f'.repeat(64)
    expect(() => verificarHashEsperadoAntesDeAbrir(arquivo, hashErrado)).toThrow(HashInesperadoError)
  })
})
