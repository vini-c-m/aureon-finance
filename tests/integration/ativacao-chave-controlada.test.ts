import { afterEach, expect, test, vi } from 'vitest'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import BetterSqlite3 from 'better-sqlite3'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { assegurarReferenciaIdentidade } from '../../app/persistence/repositorio-identidade-conta.js'
import { impressaoTabelas } from '../../app/persistence/backup-banco.js'
import { resolverChaveIdentidadeConta } from '../../app/secrets/chave-identidade-conta.js'
import { prepararAtivacaoControlada, executarAtivacaoControlada, verificarAtivacaoAposReinicio, restaurarCheckpointEmCopia } from '../../app/application/ativacao-chave-controlada.js'
import { cofreAutenticado } from './helpers-cofre.js'

let banco: OpenedDatabase | undefined
afterEach(async () => { if (banco) { await closeDatabase(banco); if (banco.sqlite.open) banco.sqlite.close() }; banco = undefined; vi.unstubAllEnvs() })
async function ambiente(base?: string) {
  const raiz = mkdtempSync(path.join(tmpdir(), 'aureon-ativacao-controlada-'))
  const arquivo = path.join(raiz, 'aureon.db'), perfil = path.join(raiz, 'perfil-congelado')
  mkdirSync(perfil); writeFileSync(path.join(perfil, 'Local State'), '{}')
  if (base) copyFileSync(base, arquivo)
  vi.stubEnv('AUREON_TEST_MODE', 'true'); vi.stubEnv('AUREON_RECUPERACAO_HISTORICA', 'copia'); vi.stubEnv('AUREON_DISPOSABLE_DB_PATH', arquivo)
  banco = openDatabase(arquivo)
  const cofre = cofreAutenticado()
  if (!base) {
    const chave = resolverChaveIdentidadeConta({ diretorioDoBanco: raiz, permitirGerar: true, cofre })!
    try { await assegurarReferenciaIdentidade(banco.db, chave) } finally { chave.fill(0) }
  }
  return { banco, cofre, ambiente: 'homologacao' as const, perfilFechado: perfil, raiz }
}

test('produção recusada antes de qualquer preparação, mesmo com env de homologação', async () => {
  const c = await ambiente(), antes = impressaoTabelas(c.banco.sqlite)
  await expect(prepararAtivacaoControlada({ ...c, ambiente: 'producao' })).rejects.toThrow('producao-desabilitada')
  expect(impressaoTabelas(c.banco.sqlite)).toEqual(antes)
  expect(existsSync(path.join(c.raiz, 'identidade-conta.rotacao.chave'))).toBe(false)
})
test('caminho de produção também é recusado quando rotulado como homologação', async () => {
  const c = await ambiente()
  vi.stubEnv('APPDATA', c.raiz)
  // Exerce a guarda com uma cópia local que simula o diretório reservado,
  // nunca o caminho real da instalação.
  const reservado = path.join(c.raiz, 'aureon-finance-portfolio'); mkdirSync(reservado)
  await closeDatabase(c.banco); if (c.banco.sqlite.open) c.banco.sqlite.close()
  copyFileSync(c.banco.path, path.join(reservado, 'aureon.db'))
  banco = openDatabase(path.join(reservado, 'aureon.db'))
  vi.stubEnv('AUREON_DISPOSABLE_DB_PATH', banco.path)
  await expect(prepararAtivacaoControlada({ ...c, banco })).rejects.toThrow('producao-proibida')
})
test('falha transacional, retomada, preservação da chave antiga e restauração do conjunto', async () => {
  const c = await ambiente(), antigo = readFileSync(path.join(c.raiz, 'identidade-conta.chave'))
  const { checkpoint } = await prepararAtivacaoControlada(c)
  c.banco.sqlite.exec("CREATE TRIGGER falha_ativacao BEFORE UPDATE ON identidade_conta_referencia BEGIN SELECT RAISE(ABORT, 'falha-controlada'); END")
  await expect(executarAtivacaoControlada({ ...c, checkpoint })).rejects.toThrow('falha-controlada')
  expect(c.banco.sqlite.prepare('SELECT COUNT(*) n FROM identidade_conta_referencia_historico').get()).toEqual({ n: 0 })
  const preparada = readFileSync(path.join(c.raiz, 'identidade-conta.rotacao.chave'))
  c.banco.sqlite.exec('DROP TRIGGER falha_ativacao')
  expect(await executarAtivacaoControlada({ ...c, checkpoint })).toEqual({ estado: 'aguardando-reinicio' })
  expect(readFileSync(path.join(c.raiz, 'identidade-conta.rotacao.chave')).equals(preparada)).toBe(true)
  expect(readFileSync(path.join(c.raiz, 'identidade-conta.chave')).equals(antigo)).toBe(true)
  await expect(verificarAtivacaoAposReinicio({ ...c, checkpoint })).rejects.toThrow('reinicio-obrigatorio')
  const retorno = await restaurarCheckpointEmCopia({ ...c, checkpoint })
  expect(readFileSync(path.join(path.dirname(retorno.banco), 'identidade-conta.chave')).equals(antigo)).toBe(true)
  expect(existsSync(path.join(path.dirname(retorno.banco), 'identidade-conta.rotacao.chave'))).toBe(false)
  expect(readFileSync(path.join(retorno.perfil, 'Local State'), 'utf8')).toBe('{}')
  expect(existsSync(c.banco.path)).toBe(true) // candidata preservada
})
test('checkpoint desatualizado interrompe antes de preparar a chave', async () => {
  const c = await ambiente(), { checkpoint } = await prepararAtivacaoControlada(c)
  c.banco.sqlite.prepare('UPDATE identidade_conta_referencia SET atualizado_em=? WHERE id=1').run('estado-externo-modificado')
  await expect(executarAtivacaoControlada({ ...c, checkpoint })).rejects.toThrow('historico-divergente')
  expect(existsSync(path.join(c.raiz, 'identidade-conta.rotacao.chave'))).toBe(false)
})
test('cofre indisponível e perfil ausente não iniciam ativação', async () => {
  const c = await ambiente()
  await expect(prepararAtivacaoControlada({ ...c, cofre: { ...c.cofre, disponivel: () => false } })).rejects.toThrow('cofre-indisponivel')
  await expect(prepararAtivacaoControlada({ ...c, perfilFechado: c.raiz })).rejects.toThrow('perfil-congelado-obrigatorio')
})
test('checkpoint adulterado é recusado antes de preparar chave', async () => {
  const c = await ambiente(), { checkpoint } = await prepararAtivacaoControlada(c)
  const m = JSON.parse(readFileSync(path.join(checkpoint, 'checkpoint.json'), 'utf8')) as { arquivo: string }
  appendFileSync(path.join(checkpoint, m.arquivo), Buffer.from([0]))
  await expect(executarAtivacaoControlada({ ...c, checkpoint })).rejects.toThrow('checkpoint-adulterado')
  expect(existsSync(path.join(c.raiz, 'identidade-conta.rotacao.chave'))).toBe(false)
})
test('divergência após commit interrompe e permite retorno sem apagar a candidata', async () => {
  const c = await ambiente()
  c.banco.sqlite.exec('CREATE TABLE interferencia (id INTEGER PRIMARY KEY)')
  const { checkpoint } = await prepararAtivacaoControlada(c)
  c.banco.sqlite.exec('CREATE TRIGGER interferencia_ativacao AFTER UPDATE ON identidade_conta_referencia BEGIN INSERT INTO interferencia VALUES (1); END')
  await expect(executarAtivacaoControlada({ ...c, checkpoint })).rejects.toThrow('historico-divergente')
  expect(c.banco.sqlite.prepare('SELECT COUNT(*) n FROM identidade_conta_referencia_historico').get()).toEqual({ n: 1 })
  const retorno = await restaurarCheckpointEmCopia({ ...c, checkpoint })
  const restaurado = new BetterSqlite3(retorno.banco, { readonly: true })
  try {
    expect(restaurado.prepare('SELECT COUNT(*) n FROM interferencia').get()).toEqual({ n: 0 })
    expect(restaurado.prepare('SELECT COUNT(*) n FROM identidade_conta_referencia_historico').get()).toEqual({ n: 0 })
  } finally { restaurado.close() }
  expect(c.banco.sqlite.prepare('SELECT COUNT(*) n FROM interferencia').get()).toEqual({ n: 1 })
})
test('recuperação valida o checkpoint sem depender da saúde da candidata', async () => {
  const c = await ambiente()
  c.banco.sqlite.exec('CREATE TABLE origem_teste (id INTEGER PRIMARY KEY); CREATE TABLE dependente_teste (origem INTEGER REFERENCES origem_teste(id))')
  const { checkpoint } = await prepararAtivacaoControlada(c)
  c.banco.sqlite.pragma('foreign_keys=OFF')
  c.banco.sqlite.exec('INSERT INTO dependente_teste VALUES (1)')
  await expect(executarAtivacaoControlada({ ...c, checkpoint })).rejects.toThrow('integridade')
  const retorno = await restaurarCheckpointEmCopia({ ...c, checkpoint })
  const restaurado = new BetterSqlite3(retorno.banco, { readonly: true })
  try { expect(restaurado.pragma('foreign_key_check')).toEqual([]) } finally { restaurado.close() }
})
test('perfil congelado não pode conter junction para outro diretório', async () => {
  const c = await ambiente(), outro = path.join(c.raiz, 'outro-perfil'); mkdirSync(outro)
  symlinkSync(outro, path.join(c.perfilFechado, 'vinculo'), process.platform === 'win32' ? 'junction' : 'dir')
  await expect(prepararAtivacaoControlada(c)).rejects.toThrow('perfil-com-vinculo-externo')
})
const base = process.env['AUREON_HISTORICO_COPIA']
test.skipIf(!base)('histórico descartável: dados, decisões, rendas e posições iguais; retorno restaura o banco anterior', async () => {
  if (!base || !path.resolve(base).toLowerCase().startsWith(path.resolve(tmpdir()).toLowerCase() + path.sep)) throw Error('baseline-descartavel-obrigatoria')
  const c = await ambiente(base), { checkpoint } = await prepararAtivacaoControlada(c)
  expect(await executarAtivacaoControlada({ ...c, checkpoint })).toEqual({ estado: 'aguardando-reinicio' })
  const retorno = await restaurarCheckpointEmCopia({ ...c, checkpoint })
  expect(existsSync(retorno.banco)).toBe(true)
  expect(existsSync(path.join(path.dirname(retorno.banco), 'identidade-conta.chave'))).toBe(false)
  expect(existsSync(path.join(checkpoint, 'perfil', 'Local State'))).toBe(true)
}, 60000)
