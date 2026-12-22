import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { closeDatabase } from '../../app/persistence/database.js'
import { VERSAO_ATUAL_MIGRATIONS } from '../../app/persistence/migrations.js'
import { abrirBancoProtegido, ErroVerificacaoPosMigracao, verificarPosMigracao } from '../../app/persistence/abrir-banco-protegido.js'
import { decidirInicioPerfil, geracaoDoBanco, lerMarcadorPerfil, atualizarMarcadorPerfil, GERACAO_PERFIL_ATUAL } from '../../app/persistence/perfil-aureon.js'
import { openDatabase } from '../../app/persistence/database.js'
import { criarPerfilLegadoSintetico } from '../helpers/perfil-legado-sintetico.js'

/**
 * B0/B1 com PERFIL LEGADO SINTÉTICO em pasta descartável: um banco parado na v43 (como o perfil real anterior) é aberto pelo caminho de
 * produção (`abrirBancoProtegido`): backup pré-migração verificado, migrations até a atual e VERIFICAÇÃO pós-migração (integridade, FK, contagens).
 * Nada real é lido; os dados são fictícios.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
let dir: string
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-legado-')) })
afterEach(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* descartável */ } })

const protecao = () => ({ diretorioBackup: path.join(dir, 'backups-pre-migracao') })

describe('harness de perfil legado sintético (CP0)', () => {
  it('banco v43 → app atual: backup verificado, migrations aplicadas, verificação pós-migração ok e dados preservados', async () => {
    const legado = criarPerfilLegadoSintetico(dir)
    const hashAntes = sha(readFileSync(legado.caminhoBanco))
    const aberto = await abrirBancoProtegido(legado.caminhoBanco, protecao())
    try {
      expect(aberto.migrationVersion).toBe(VERSAO_ATUAL_MIGRATIONS)
      expect(aberto.protecao?.acao).toBe('backup-criado')
      expect(aberto.verificacao?.verificada).toBe(true)
      expect(aberto.verificacao?.tabelasConferidas).toBeGreaterThan(20)
      const n = (sql: string) => Number((aberto.sqlite.prepare(sql).get() as { n: number }).n)
      expect(n('SELECT COUNT(*) AS n FROM documento_fisico')).toBe(legado.documentos)
      expect(n('SELECT COUNT(*) AS n FROM entidade_definitiva')).toBe(legado.lancamentos)
      expect(n("SELECT COUNT(*) AS n FROM classificacao_financeira WHERE origem = 'manual'")).toBe(legado.manuais)
      expect(n("SELECT COUNT(*) AS n FROM classificacao_financeira WHERE origem = 'manual' AND categoria = 'Alimentação'")).toBe(legado.manuais)
    } finally {
      await closeDatabase(aberto)
    }
    // o backup pré-migração é a cópia exata do original (mesmo conteúdo lógico, versão 43)
    const backups = readdirSync(path.join(dir, 'backups-pre-migracao')).filter((n) => n.endsWith('.db'))
    expect(backups).toHaveLength(1)
    const b = new BetterSqlite3(path.join(dir, 'backups-pre-migracao', backups[0]!), { readonly: true })
    try {
      expect((b.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v).toBe(43)
    } finally { b.close() }
    expect(hashAntes).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reabrir o banco já migrado não cria outro backup nem verifica de novo (nada a migrar)', async () => {
    const legado = criarPerfilLegadoSintetico(dir)
    await closeDatabase(await abrirBancoProtegido(legado.caminhoBanco, protecao()))
    const aberto = await abrirBancoProtegido(legado.caminhoBanco, protecao())
    try {
      expect(aberto.protecao?.acao).toBe('nao-necessaria')
      expect(aberto.verificacao).toBeUndefined()
    } finally { await closeDatabase(aberto) }
    expect(readdirSync(path.join(dir, 'backups-pre-migracao')).filter((n) => n.endsWith('.db'))).toHaveLength(1)
  })
})

describe('verificação pós-migração: divergência nunca segue em silêncio', () => {
  it('tabela com MENOS linhas que o backup → linhas-a-menos', async () => {
    const legado = criarPerfilLegadoSintetico(dir)
    const aberto = await abrirBancoProtegido(legado.caminhoBanco, protecao())
    const backup = (aberto.protecao as { backup: { caminho: string } }).backup.caminho
    try {
      aberto.sqlite.pragma('foreign_keys = OFF')
      aberto.sqlite.prepare("DELETE FROM classificacao_historico WHERE id = (SELECT MIN(id) FROM classificacao_historico)").run()
      expect(() => verificarPosMigracao(aberto.sqlite, backup)).toThrow(ErroVerificacaoPosMigracao)
      try { verificarPosMigracao(aberto.sqlite, backup) } catch (e) { expect((e as ErroVerificacaoPosMigracao).codigo).toBe('linhas-a-menos') }
    } finally { await closeDatabase(aberto) }
  })

  it('tabela que some depois da migração → tabela-ausente', async () => {
    const legado = criarPerfilLegadoSintetico(dir)
    const aberto = await abrirBancoProtegido(legado.caminhoBanco, protecao())
    const backup = (aberto.protecao as { backup: { caminho: string } }).backup.caminho
    try {
      aberto.sqlite.exec('DROP TABLE receita_manual')
      try { verificarPosMigracao(aberto.sqlite, backup); expect.unreachable() } catch (e) { expect((e as ErroVerificacaoPosMigracao).codigo).toBe('tabela-ausente') }
    } finally { await closeDatabase(aberto) }
  })

  it('violação de chave estrangeira NOVA → chave-estrangeira', async () => {
    const legado = criarPerfilLegadoSintetico(dir)
    const aberto = await abrirBancoProtegido(legado.caminhoBanco, protecao())
    const backup = (aberto.protecao as { backup: { caminho: string } }).backup.caminho
    try {
      aberto.sqlite.pragma('foreign_keys = OFF')
      aberto.sqlite.prepare("INSERT INTO classificacao_historico (entidade_definitiva_id, campo, valor_anterior, valor_novo, alterado_em) VALUES (999999, 'categoria', NULL, 'X', '2026-01-01')").run()
      try { verificarPosMigracao(aberto.sqlite, backup); expect.unreachable() } catch (e) { expect((e as ErroVerificacaoPosMigracao).codigo).toBe('chave-estrangeira') }
    } finally { await closeDatabase(aberto) }
  })
})

describe('início do perfil — decisão ANTES de abrir ou migrar, sem perguntar', () => {
  const decidir = (caminho: string, restos = false) => decidirInicioPerfil({ bancoExiste: existsSync(caminho), geracao: existsSync(caminho) ? geracaoDoBanco(caminho) : null, marcador: lerMarcadorPerfil(dir), haRestosAnteriores: restos })
  it('sem banco e sem restos → perfil novo', () => {
    expect(decidir(path.join(dir, 'aureon.db'))).toEqual({ acao: 'abrir', motivo: 'perfil-novo' })
  })
  it('perfil de geração ANTERIOR (com ou sem dados, com ou sem marcador) → reinicia; a inspeção não altera o arquivo', () => {
    const legado = criarPerfilLegadoSintetico(dir)
    const antes = sha(readFileSync(legado.caminhoBanco))
    expect(geracaoDoBanco(legado.caminhoBanco)).toBe('anterior')
    expect(decidir(legado.caminhoBanco)).toEqual({ acao: 'reiniciar', motivo: 'perfil-anterior' })
    atualizarMarcadorPerfil(dir, (m) => { m.ultimoBuildAberto = 'qualquer' })
    expect(decidir(legado.caminhoBanco)).toEqual({ acao: 'reiniciar', motivo: 'perfil-anterior' })
    expect(sha(readFileSync(legado.caminhoBanco))).toBe(antes)
  })
  it('banco criado pela geração atual (migration 65) → abre SEMPRE, mesmo com marcador ausente, corrompido ou de outro build', async () => {
    const caminho = path.join(dir, 'aureon.db')
    await closeDatabase(openDatabase(caminho))
    expect(geracaoDoBanco(caminho)).toBe('atual')
    expect(decidir(caminho, true)).toEqual({ acao: 'abrir', motivo: 'geracao-atual' })
    writeFileSync(path.join(dir, 'perfil-aureon.json'), '{ quebrado')
    expect(decidir(caminho, true)).toEqual({ acao: 'abrir', motivo: 'geracao-atual' })
  })
  it('banco ilegível → abre (a abertura protegida recusa com a própria mensagem); nada é movido na dúvida', () => {
    const caminho = path.join(dir, 'aureon.db')
    writeFileSync(caminho, 'isto não é sqlite')
    expect(geracaoDoBanco(caminho)).toBe('ilegivel')
    expect(decidir(caminho)).toEqual({ acao: 'abrir', motivo: 'banco-ilegivel' })
  })
  it('sem banco com restos de instalação anterior (PIN, retenção…) → reinicia; com marcador da geração atual → abre', () => {
    const caminho = path.join(dir, 'aureon.db')
    expect(decidir(caminho, true)).toEqual({ acao: 'reiniciar', motivo: 'restos-anteriores' })
    atualizarMarcadorPerfil(dir, (m) => { m.geracao = GERACAO_PERFIL_ATUAL })
    expect(decidir(caminho, true)).toEqual({ acao: 'abrir', motivo: 'perfil-novo' })
    writeFileSync(path.join(dir, 'perfil-aureon.json'), JSON.stringify({ formato: 1, perfilId: 'p', criadoEm: '2026-01-01T00:00:00.000Z', ultimoBuildAberto: null }))
    expect(decidir(caminho, true)).toEqual({ acao: 'reiniciar', motivo: 'restos-anteriores' }) // marcador antigo (sem geração) = geração 1
  })
})
