import BetterSqlite3 from 'better-sqlite3'
import { closeDatabase, openDatabase, type OpenedDatabase } from './database.js'
import { protegerAntesDasMigrations, type ProtecaoPreMigracao, type ResultadoProtecaoPreMigracao } from './backup-pre-migracao.js'

/**
 * Único caminho de produção para abrir (e migrar) o banco: primeiro a proteção pré-migração, depois `openDatabase`
 * (que roda as migrations). Se o backup verificado falhar, `protegerAntesDasMigrations` lança e `openDatabase` NÃO é
 * chamado — nenhuma migration começa.
 *
 * Quando houve migração (backup pré-migração criado), o banco migrado é VERIFICADO antes de ser usado — `integrity_check`, nenhuma violação de
 * chave estrangeira NOVA (comparada à origem) e nenhuma tabela com MENOS linhas que no backup (as migrations são aditivas; uma tabela que some ou encolhe
 * é perda de dados). Divergência → o banco é fechado e `ErroVerificacaoPosMigracao` é lançado: o app nunca segue em silêncio, e o backup pré-migração
 * continua íntegro para restauração.
 */
export type CodigoVerificacaoPosMigracao = 'integridade' | 'chave-estrangeira' | 'tabela-ausente' | 'linhas-a-menos'

export class ErroVerificacaoPosMigracao extends Error {
  constructor(readonly codigo: CodigoVerificacaoPosMigracao, readonly backupArquivo: string | null) {
    super(`verificação pós-migração falhou (${codigo})`)
    this.name = 'ErroVerificacaoPosMigracao'
  }
}

/**
 * Tabelas que uma migration recria ou remove POR DESENHO (lista explícita e fechada). Vazia hoje: as recriações existentes copiam todas as linhas
 * (`*_nova` + INSERT SELECT + RENAME), então a contagem se mantém.
 */
const TABELAS_ALTERADAS_POR_DESENHO: ReadonlySet<string> = new Set<string>()

export interface ResultadoVerificacaoPosMigracao {
  verificada: boolean
  tabelasConferidas: number
}

function contagens(sqlite: BetterSqlite3.Database): Record<string, number> {
  const nomes = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((t) => t.name)
  return Object.fromEntries(nomes.map((t) => [t, Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n)]))
}

function violacoesFk(sqlite: BetterSqlite3.Database): number {
  try {
    return (sqlite.pragma('foreign_key_check') as unknown[]).length
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/** Compara o banco migrado com a origem (o backup pré-migração, aberto só para leitura). Lança `ErroVerificacaoPosMigracao`. */
export function verificarPosMigracao(migrado: BetterSqlite3.Database, caminhoBackup: string): ResultadoVerificacaoPosMigracao {
  let integro = false
  try {
    integro = (migrado.pragma('integrity_check', { simple: true }) as string) === 'ok'
  } catch {
    integro = false
  }
  if (!integro) throw new ErroVerificacaoPosMigracao('integridade', caminhoBackup)
  const origem = new BetterSqlite3(caminhoBackup, { readonly: true, fileMustExist: true })
  try {
    if (violacoesFk(migrado) > violacoesFk(origem)) throw new ErroVerificacaoPosMigracao('chave-estrangeira', caminhoBackup)
    const antes = contagens(origem)
    const depois = contagens(migrado)
    let conferidas = 0
    for (const [tabela, n] of Object.entries(antes)) {
      if (TABELAS_ALTERADAS_POR_DESENHO.has(tabela)) continue
      if (!(tabela in depois)) throw new ErroVerificacaoPosMigracao('tabela-ausente', caminhoBackup)
      if ((depois[tabela] ?? 0) < n) throw new ErroVerificacaoPosMigracao('linhas-a-menos', caminhoBackup)
      conferidas += 1
    }
    return { verificada: true, tabelasConferidas: conferidas }
  } finally {
    origem.close()
  }
}

export interface BancoAbertoProtegido extends OpenedDatabase {
  protecao?: ResultadoProtecaoPreMigracao
  verificacao?: ResultadoVerificacaoPosMigracao
}

export async function abrirBancoProtegido(caminhoBanco: string, protecao: ProtecaoPreMigracao): Promise<BancoAbertoProtegido> {
  const resultado = await protegerAntesDasMigrations(caminhoBanco, protecao)
  const aberto: BancoAbertoProtegido = openDatabase(caminhoBanco)
  aberto.protecao = resultado
  if (resultado.acao === 'backup-criado') {
    try {
      aberto.verificacao = verificarPosMigracao(aberto.sqlite, resultado.backup.caminho)
    } catch (e) {
      await closeDatabase(aberto).catch(() => undefined)
      throw e instanceof ErroVerificacaoPosMigracao ? e : new ErroVerificacaoPosMigracao('integridade', resultado.backup.caminho)
    }
  }
  return aberto
}
