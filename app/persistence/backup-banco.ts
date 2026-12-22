import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'

/**
 * Backup VERIFICÁVEL do banco. Cópia consistente pela API de backup do SQLite; a cópia só
 * vale se (1) `integrity_check` = ok, (2) contagem e impressão de TODAS as tabelas são iguais às da origem e (3) a
 * versão de migrations coincide. O arquivo da chave da instalação (já SELADA pelo cofre do SO — nunca plaintext) é
 * copiado byte a byte ao lado do backup quando existe; seu conteúdo nunca é lido como texto, logado nem reportado.
 * Falhas viram `BackupBancoError` com um CÓDIGO (sem caminho, sem conteúdo). Nunca sobrescreve um backup existente.
 */

export type CodigoBackupBanco = 'diretorio' | 'ja-existe' | 'copia' | 'integridade' | 'conteudo' | 'versao' | 'chave'

export class BackupBancoError extends Error {
  constructor(readonly codigo: CodigoBackupBanco) {
    super(`backup do banco falhou (${codigo})`)
    this.name = 'BackupBancoError'
  }
}

export interface OpcoesBackupBanco {
  diretorio: string
  /** Prefixo do nome do arquivo (ex.: `aureon-v14-antes-das-migrations`). */
  prefixo: string
  /** Arquivo SELADO da chave da instalação (ao lado do banco), copiado junto quando existe. */
  arquivoChave?: string
  agora?: () => Date
  /** Ponto de injeção de falha para testes: chamado com o caminho da cópia recém-criada, antes da verificação. */
  aposCopiar?: (caminhoCopia: string) => void
}

export interface BackupBanco {
  caminho: string
  arquivo: string
  sha256: string
  versaoMigrations: number
  tabelas: Record<string, number>
  chaveInstalacao: 'copiada' | 'ausente'
}

const sha = (dado: string | Buffer) => createHash('sha256').update(dado).digest('hex')

function nomesTabelas(sqlite: BetterSqlite3.Database): string[] {
  return (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
}

/** Contagem + impressão de todas as tabelas (todas as colunas), na ordem física. */
export function impressaoTabelas(sqlite: BetterSqlite3.Database): Record<string, { n: number; fp: string }> {
  const saida: Record<string, { n: number; fp: string }> = {}
  for (const t of nomesTabelas(sqlite)) {
    const linhas = sqlite.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()
    saida[t] = { n: linhas.length, fp: sha(JSON.stringify(linhas)) }
  }
  return saida
}

export function versaoMigrationsDe(sqlite: BetterSqlite3.Database): number {
  try {
    return (sqlite.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0
  } catch {
    return 0
  }
}

export async function criarBackupVerificadoDoBanco(origem: BetterSqlite3.Database, opcoes: OpcoesBackupBanco): Promise<BackupBanco> {
  try {
    mkdirSync(opcoes.diretorio, { recursive: true })
  } catch {
    throw new BackupBancoError('diretorio')
  }
  const carimbo = (opcoes.agora?.() ?? new Date()).toISOString().replace(/[:.]/g, '-')
  const caminho = path.join(opcoes.diretorio, `${opcoes.prefixo}-${carimbo}.db`)
  if (existsSync(caminho) || existsSync(`${caminho}.json`)) throw new BackupBancoError('ja-existe')
  try {
    await origem.backup(caminho)
  } catch {
    throw new BackupBancoError('copia')
  }
  try {
    return await verificarECompletar(origem, opcoes, caminho)
  } catch (erro) {
    // Cópia que não passou na verificação nunca fica com cara de backup válido: é renomeada (não apagada) para .rejeitado.
    try {
      if (existsSync(caminho)) renameSync(caminho, `${caminho}.rejeitado`)
    } catch {
      // melhor esforço
    }
    throw erro
  }
}

async function verificarECompletar(origem: BetterSqlite3.Database, opcoes: OpcoesBackupBanco, caminho: string): Promise<BackupBanco> {
  opcoes.aposCopiar?.(caminho)

  let copia: BetterSqlite3.Database
  try {
    copia = new BetterSqlite3(caminho, { readonly: true, fileMustExist: true })
  } catch {
    throw new BackupBancoError('integridade')
  }
  let tabelas: Record<string, number>
  let versaoMigrations: number
  try {
    let integro = false
    try {
      integro = (copia.pragma('integrity_check', { simple: true }) as string) === 'ok'
    } catch {
      integro = false
    }
    if (!integro) throw new BackupBancoError('integridade')
    let a: ReturnType<typeof impressaoTabelas>
    let b: ReturnType<typeof impressaoTabelas>
    try {
      a = impressaoTabelas(origem)
      b = impressaoTabelas(copia)
    } catch {
      throw new BackupBancoError('conteudo')
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new BackupBancoError('conteudo')
    versaoMigrations = versaoMigrationsDe(copia)
    if (versaoMigrations !== versaoMigrationsDe(origem)) throw new BackupBancoError('versao')
    tabelas = Object.fromEntries(Object.entries(a).map(([t, v]) => [t, v.n]))
  } finally {
    copia.close()
  }

  let chaveInstalacao: BackupBanco['chaveInstalacao'] = 'ausente'
  if (opcoes.arquivoChave !== undefined) {
    // Backup operacional: preserva os dois blobs selados, sem afirmar
    // portabilidade para outro SO/perfil (isso pertence ao backup cifrado).
    const arquivos = [opcoes.arquivoChave, path.join(path.dirname(opcoes.arquivoChave), 'identidade-conta.rotacao.chave')]
    for (const origemChave of arquivos) {
      if (!existsSync(origemChave)) continue
      const destino = `${caminho}.${origemChave === opcoes.arquivoChave ? 'identidade-conta.chave' : 'identidade-conta.rotacao.chave'}`
      try {
        copyFileSync(origemChave, destino)
        if (!readFileSync(destino).equals(readFileSync(origemChave))) throw new Error('divergente')
      } catch { throw new BackupBancoError('chave') }
      chaveInstalacao = 'copiada'
    }
  }

  const sha256 = sha(readFileSync(caminho))
  // Manifesto: só metadados não sensíveis (versão, contagens, hash do backup, presença da chave — nunca o conteúdo dela).
  writeFileSync(`${caminho}.json`, JSON.stringify({ formato: 1, criadoEm: (opcoes.agora?.() ?? new Date()).toISOString(), versaoMigrations, sha256, tabelas, chaveInstalacao }, null, 2))
  return { caminho, arquivo: path.basename(caminho), sha256, versaoMigrations, tabelas, chaveInstalacao }
}
