#!/usr/bin/env node
/**
 * Executa `scripts/base-conhecimento.ts` (ferramenta do publicador da base de conhecimento, E1) sem gravar nada em disco:
 * o TypeScript é empacotado em memória pelo esbuild (já presente via vite/electron-vite) e entregue ao Node pela entrada padrão.
 * Uso: `npm run base-conhecimento -- <comando> [--opção valor ...]` — ver o cabeçalho de `scripts/base-conhecimento.ts`.

 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const resultado = await build({
  entryPoints: [path.join(raiz, 'scripts', 'base-conhecimento.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  write: false,
  logLevel: 'error'
})
const codigo = resultado.outputFiles[0].text
const argumentos = process.argv.slice(2)
const env = { ...process.env, AUREON_BASE_ARGS: JSON.stringify(argumentos) }
const execucao = spawnSync(process.execPath, ['--input-type=module', '-'], { input: codigo, cwd: raiz, stdio: ['pipe', 'inherit', 'inherit'], env })
process.exit(execucao.status ?? 1)
