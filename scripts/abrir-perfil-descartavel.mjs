#!/usr/bin/env node
/**
 * `npm run open:sandbox` — abre o aplicativo compilado (`dist-electron/`) em um perfil DESCARTÁVEL.
 *
 * Código não empacotado nunca abre o perfil real: `npm run dev` é recusado de propósito (ver
 * `app/application/politica-ambiente-execucao.ts`). Este script cumpre o contrato do modo de teste:
 * banco, `userData`, `APPDATA` e `LOCALAPPDATA` ficam dentro de uma pasta nova sob o diretório
 * temporário do SO, e as referências locais do projeto ficam desligadas. A pasta é apagada ao sair.
 *
 * Uso:  npm run build && npm run open:sandbox [-- --manter]
 *   --manter   não apaga a pasta temporária ao fechar (útil para inspecionar o resultado).
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const principal = path.join(raiz, 'dist-electron', 'main', 'index.js')
if (!existsSync(principal)) {
  console.error('[open:sandbox] dist-electron/ não existe. Rode `npm run build` primeiro.')
  process.exit(1)
}

const manter = process.argv.includes('--manter')
const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-sandbox-'))
for (const sub of ['perfil', 'roaming', 'local']) mkdirSync(path.join(pasta, sub))

const electron = createRequire(import.meta.url)('electron') // caminho do executável do Electron instalado
console.log(`[open:sandbox] perfil descartável: ${pasta}${manter ? ' (será mantido)' : ' (será apagado ao sair)'}`)

const filho = spawn(electron, [principal, `--user-data-dir=${path.join(pasta, 'perfil')}`], {
  stdio: 'inherit',
  env: {
    ...process.env,
    AUREON_TEST_MODE: 'true',
    AUREON_SEM_CONFIG_PROJETO: 'true',
    AUREON_DISPOSABLE_DB_PATH: path.join(pasta, 'aureon.db'),
    APPDATA: path.join(pasta, 'roaming'),
    LOCALAPPDATA: path.join(pasta, 'local')
  }
})

const encerrar = (codigo) => {
  if (!manter) {
    try {
      rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      console.warn(`[open:sandbox] não foi possível apagar ${pasta}; remova manualmente.`)
    }
  }
  process.exit(codigo ?? 0)
}
filho.on('exit', encerrar)
filho.on('error', (e) => {
  console.error(`[open:sandbox] falha ao iniciar o Electron: ${e.message}`)
  encerrar(1)
})
