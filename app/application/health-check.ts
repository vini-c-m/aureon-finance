import type { OpenedDatabase } from '../persistence/database.js'
import { checkIntegrity, checkForeignKeys } from '../persistence/database.js'
import { runSelfTest } from '../secrets/secure-store.js'
import type { DbHealthResult, SecretsSelfTestResult } from './ipc-contract.js'

export function getDatabaseHealth(opened: OpenedDatabase): DbHealthResult {
  const integrity = checkIntegrity(opened.sqlite)
  const foreignKeys = checkForeignKeys(opened.sqlite)
  return {
    integrityOk: integrity.ok,
    integrityDetail: integrity.detail,
    foreignKeysOk: foreignKeys.ok,
    foreignKeysDetail: foreignKeys.detail,
    migrationVersion: opened.migrationVersion
  }
}

export function runSecretsSelfTest(): SecretsSelfTestResult {
  return { ok: runSelfTest() }
}
