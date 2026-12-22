import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { criarBackupVerificadoDoBanco, versaoMigrationsDe, type BackupBanco, type OpcoesBackupBanco } from './backup-banco.js'
import { VERSAO_ATUAL_MIGRATIONS, verificarCompatibilidadeSchema } from './migrations.js'
import { ErroSchemaIncompativel } from './erro-schema-incompativel.js'

/**
 * Proteção ANTERIOR às migrations. Roda em `openDatabase`, antes de qualquer conexão de
 * escrita e portanto antes de `runMigrations`: se o banco existente está numa versão anterior à do código, cria um
 * backup verificável da versão ORIGINAL. Sem backup verificado, lança e nenhuma migration começa. A origem é aberta
 * SOMENTE LEITURA — o arquivo original não é alterado por este passo. Antes do backup, `verificarCompatibilidadeSchema` recusa (ErroSchemaIncompativel) banco de versão futura
 * ou desconhecida, ilegível ou que não seja do Aureon.
 */
export interface ProtecaoPreMigracao {
  diretorioBackup: string
  /** Arquivo selado da chave da instalação (copiado junto quando existir). */
  arquivoChave?: string
  agora?: () => Date
  aposCopiar?: OpcoesBackupBanco['aposCopiar']
}

export type ResultadoProtecaoPreMigracao =
  | { acao: 'nao-necessaria'; motivo: 'banco-novo' | 'ja-atualizado'; versao: number }
  | { acao: 'backup-criado'; versaoOrigem: number; versaoAlvo: number; backup: BackupBanco }

export function protegerAntesDasMigrations(caminhoBanco: string, protecao: ProtecaoPreMigracao): Promise<ResultadoProtecaoPreMigracao> {
  return protegerAntesDasMigrationsImpl(caminhoBanco, protecao)
}

async function protegerAntesDasMigrationsImpl(caminhoBanco: string, protecao: ProtecaoPreMigracao): Promise<ResultadoProtecaoPreMigracao> {
  if (!existsSync(caminhoBanco) || statSync(caminhoBanco).size === 0) return { acao: 'nao-necessaria', motivo: 'banco-novo', versao: 0 }
  let origem: BetterSqlite3.Database
  try {
    origem = new BetterSqlite3(caminhoBanco, { readonly: true, fileMustExist: true })
  } catch {
    throw new ErroSchemaIncompativel('banco-ilegivel') // erro de leitura nunca vale como banco vazio
  }
  try {
    // Versão futura/desconhecida, ilegível ou de outro programa: recusa ANTES de qualquer backup, migration ou escrita (a origem é somente leitura).
    verificarCompatibilidadeSchema(origem)
    const versaoOrigem = versaoMigrationsDe(origem)
    if (versaoOrigem >= VERSAO_ATUAL_MIGRATIONS) return { acao: 'nao-necessaria', motivo: 'ja-atualizado', versao: versaoOrigem }
    const backup = await criarBackupVerificadoDoBanco(origem, {
      diretorio: protecao.diretorioBackup,
      prefixo: `aureon-v${versaoOrigem}-antes-das-migrations`,
      arquivoChave: protecao.arquivoChave,
      agora: protecao.agora,
      aposCopiar: protecao.aposCopiar
    })
    return { acao: 'backup-criado', versaoOrigem, versaoAlvo: VERSAO_ATUAL_MIGRATIONS, backup }
  } finally {
    origem.close()
  }
}

/** Pasta padrão do backup pré-migração: ao lado do banco. */
export const pastaBackupPreMigracao = (caminhoBanco: string) => path.join(path.dirname(caminhoBanco), 'backups-pre-migracao')
