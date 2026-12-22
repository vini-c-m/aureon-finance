import { test, expect, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { assegurarReferenciaIdentidade, avaliarIdentidadeConta } from '../../app/persistence/repositorio-identidade-conta.js'
import { resolverChaveIdentidadeConta } from '../../app/secrets/chave-identidade-conta.js'
import { rotacionarComCofreEmCopia } from '../../app/application/rotacao-cofre-em-copia.js'
import { criarBackupCompleto, prepararRestauracao } from '../../app/persistence/backup-completo.js'
import { aplicarRestauracao, recuperarRestauracaoInterrompida } from '../../app/persistence/restauracao-backup.js'
import { cofreAutenticado } from './helpers-cofre.js'
import { criarBackupVerificadoDoBanco } from '../../app/persistence/backup-banco.js'

test('backup rotacionado: outro cofre, original preservado, falha/reversão retomável, corrupção e reabertura', async () => {
  const raiz = mkdtempSync(path.join(tmpdir(), 'aureon-rotacao-backup-')), origem = path.join(raiz, 'origem'), destino = path.join(raiz, 'destino')
  mkdirSync(origem); mkdirSync(destino)
  const a = openDatabase(path.join(origem, 'aureon.db')), b = openDatabase(path.join(destino, 'aureon.db'))
  const cofreA = cofreAutenticado(), cofreB = cofreAutenticado(), senha = randomBytes(32).toString('base64')
  const externos = { caminhoIdentidadesProprias: null, caminhoContrapartes: null }
  const arquivo = path.join(raiz, 'rotacionado.aureonbak')
  vi.stubEnv('AUREON_TEST_MODE', 'true'); vi.stubEnv('AUREON_RECUPERACAO_HISTORICA', 'copia'); vi.stubEnv('AUREON_DISPOSABLE_DB_PATH', a.path)
  try {
    const anterior = resolverChaveIdentidadeConta({ diretorioDoBanco: origem, permitirGerar: true, cofre: cofreA })!
    await assegurarReferenciaIdentidade(a.db, anterior); anterior.fill(0)
    await rotacionarComCofreEmCopia(a, cofreA)
    const antigoCifrado = readFileSync(path.join(origem, 'identidade-conta.chave'))
    const operacional = await criarBackupVerificadoDoBanco(a.sqlite, { diretorio: path.join(raiz, 'operacional'), prefixo: 'antes', arquivoChave: path.join(origem, 'identidade-conta.chave') })
    expect(readFileSync(`${operacional.caminho}.identidade-conta.chave`).equals(antigoCifrado)).toBe(true)
    expect(readFileSync(`${operacional.caminho}.identidade-conta.rotacao.chave`).equals(readFileSync(path.join(origem, 'identidade-conta.rotacao.chave')))).toBe(true)
    await criarBackupCompleto({ sqlite: a.sqlite, diretorioDados: origem, destino: arquivo, senha, cofre: cofreA, ...externos, container: { log2N: 14, tamanhoBloco: 4096 } })
    const propriaB = resolverChaveIdentidadeConta({ diretorioDoBanco: destino, permitirGerar: true, cofre: cofreB })!; propriaB.fill(0)
    // Também existia um arquivo preparado local: a reversão deve preservá-lo.
    writeFileSync(path.join(destino, 'identidade-conta.rotacao.chave'), randomBytes(64))
    await closeDatabase(b)
    if (b.sqlite.open) b.sqlite.close()
    const antesBanco = readFileSync(b.path), antesChave = readFileSync(path.join(destino, 'identidade-conta.chave')), antesPreparada = readFileSync(path.join(destino, 'identidade-conta.rotacao.chave'))
    const preparada = await prepararRestauracao({ arquivo, senha, diretorioDados: destino })
    const primeira: string[] = []
    await expect(aplicarRestauracao({ preparada, diretorioDados: destino, cofre: cofreB, ...externos, falhaInjetada: ponto => { primeira.push(ponto); if (ponto === 'apos-instalar-chaves' || ponto === 'reversao-inicio') throw new Error('falha-controlada') } })).rejects.toBeDefined()
    expect(primeira.includes('apos-instalar-chaves')).toBe(true)
    recuperarRestauracaoInterrompida(destino, externos)
    recuperarRestauracaoInterrompida(destino, externos)
    expect(readFileSync(b.path).equals(antesBanco)).toBe(true)
    expect(readFileSync(path.join(destino, 'identidade-conta.chave')).equals(antesChave)).toBe(true)
    expect(readFileSync(path.join(destino, 'identidade-conta.rotacao.chave')).equals(antesPreparada)).toBe(true)
    const pontos: string[] = []
    try { await aplicarRestauracao({ preparada: await prepararRestauracao({ arquivo, senha, diretorioDados: destino }), diretorioDados: destino, cofre: cofreB, ...externos, falhaInjetada: p => { pontos.push(p) } }) }
    catch { throw new Error(`falha-restauracao-etapas:${pontos.join(',')}`) }
    expect(readFileSync(path.join(destino, 'identidade-conta.chave')).equals(antigoCifrado)).toBe(true)
    expect(resolverChaveIdentidadeConta({ diretorioDoBanco: destino, permitirGerar: false, rotacaoAuditada: true, cofre: cofreA })).toBeUndefined()
    const restaurado = openDatabase(b.path)
    try {
      const ativa = resolverChaveIdentidadeConta({ diretorioDoBanco: destino, permitirGerar: false, rotacaoAuditada: true, cofre: cofreB })!
      expect(await avaliarIdentidadeConta(restaurado.db, ativa)).toBe('ok'); ativa.fill(0)
      expect(restaurado.sqlite.pragma('integrity_check', { simple: true }) === 'ok').toBe(true)
    } finally { await closeDatabase(restaurado) }
    const adulterado = path.join(raiz, 'adulterado.aureonbak'); copyFileSync(arquivo, adulterado)
    const bytes = readFileSync(adulterado); bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1; writeFileSync(adulterado, bytes)
    await expect(prepararRestauracao({ arquivo: adulterado, senha, diretorioDados: destino })).rejects.toBeDefined()
    const ativaOrigem = readFileSync(path.join(origem, 'identidade-conta.rotacao.chave'))
    writeFileSync(path.join(origem, 'identidade-conta.rotacao.chave'), randomBytes(64))
    const rejeitado = path.join(raiz, 'nao-publicado.aureonbak')
    await expect(criarBackupCompleto({ sqlite: a.sqlite, diretorioDados: origem, destino: rejeitado, senha, cofre: cofreA, ...externos })).rejects.toMatchObject({ codigo: 'chave-conta' })
    expect(existsSync(rejeitado)).toBe(false)
    // A cópia cifrada anterior continua guardada como artefato do ensaio.
    writeFileSync(path.join(raiz, 'chave-ativa-anterior.cifrada'), ativaOrigem, { flag: 'wx' })
  } finally { await closeDatabase(a); if (b.sqlite.open) await closeDatabase(b); vi.unstubAllEnvs() }
}, 60000)

const baseline = process.env['AUREON_HISTORICO_COPIA']
test.skipIf(!baseline)('histórico real isolado: retenção sem chave continua impedindo falso backup completo', async () => {
  if (!baseline || !path.resolve(baseline).toLowerCase().startsWith(path.resolve(tmpdir()).toLowerCase() + path.sep)) throw new Error('copia-temporaria-obrigatoria')
  const raiz = mkdtempSync(path.join(tmpdir(), 'aureon-backup-historico-')), dados = path.join(raiz, 'dados')
  mkdirSync(dados)
  const dbPath = path.join(dados, 'copia.db'); copyFileSync(baseline, dbPath)
  const b = openDatabase(dbPath), cofre = cofreAutenticado()
  vi.stubEnv('AUREON_TEST_MODE', 'true'); vi.stubEnv('AUREON_RECUPERACAO_HISTORICA', 'copia'); vi.stubEnv('AUREON_DISPOSABLE_DB_PATH', dbPath)
  try {
    const antes = JSON.stringify(b.sqlite.prepare('SELECT * FROM documento_retido ORDER BY rowid').all())
    expect((b.sqlite.prepare('SELECT COUNT(*) n FROM documento_retido').get() as { n: number }).n > 0).toBe(true)
    await rotacionarComCofreEmCopia(b, cofre)
    const destino = path.join(raiz, 'nao-publicado.aureonbak')
    await expect(criarBackupCompleto({ sqlite: b.sqlite, diretorioDados: dados, destino, senha: randomBytes(32).toString('base64'), cofre, caminhoIdentidadesProprias: null, caminhoContrapartes: null })).rejects.toMatchObject({ codigo: 'chave-retencao' })
    expect(existsSync(destino)).toBe(false)
    expect(JSON.stringify(b.sqlite.prepare('SELECT * FROM documento_retido ORDER BY rowid').all()) === antes).toBe(true)
  } finally { await closeDatabase(b); vi.unstubAllEnvs() }
}, 60000)

