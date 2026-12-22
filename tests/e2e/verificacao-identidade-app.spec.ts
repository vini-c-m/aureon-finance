import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'

/**
 * Prova (banco descartável, NUNCA o real) do fechamento do incidente de rollout (2026-09-28) — e da CORREÇÃO de um segundo incidente causado por uma versão anterior deste
 * mesmo arquivo: sobrescrever `process.env.APPDATA` na hora de lançar o Electron NÃO isola de verdade (o
 * Electron, neste ambiente, resolve `app.getPath('appData')`/`userData` por outro caminho que ignora essa
 * variável sobrescrita no processo filho) — um teste anterior que dependia disso abriu, migrou e criou backup
 * no banco de PRODUÇÃO real sem querer. NENHUM teste deste arquivo lança o Electron em modo produção
 * dependendo de isolar `appData`/`userData` por variável de ambiente nunca mais.
 *
 * Isolamento aqui é feito só de um jeito COMPROVADAMENTE confiável (`--user-data-dir`, um switch nativo do
 * Electron que sobrescreve `userData` diretamente, sem depender de nenhuma leitura de variável de ambiente) —
 * e só para cenários que são seguros POR CONSTRUÇÃO: a identidade OU o caminho já vêm deliberadamente errados,
 * então a verificação (`verificarIdentidadeAppAntesDeAbrir`) tem que recusar ANTES de qualquer
 * `abrirBancoProtegido`/leitura de disco — não importa para onde `app.getPath('appData')` resolva de verdade
 * neste ambiente, porque o caminho FALSO usado aqui nunca pode coincidir com o `%APPDATA%` real (comprovado
 * ANTES de cada lançamento, não só depois).
 *
 * Este arquivo NÃO tenta provar o caminho de SUCESSO (identidade e userData corretos, banco abre de verdade)
 * via Electron real — isso exigiria isolar `app.getPath('appData')` de verdade, o que não há mecanismo
 * confirmado confiável para fazer neste ambiente sem arriscar repetir o incidente. Esse caminho já está
 * coberto por `tests/unit/db-path.test.ts` (testes puros de `verificarIdentidadeAppAntesDeAbrir`/
 * `verificarHashEsperadoAntesDeAbrir`, sem Electron, sem risco de tocar dado real) — inclusive o caso
 * "caminho correto passa". Requer `npm run build`.
 */
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const projectDir = process.cwd()

/** Prova de isolamento ANTES de lançar qualquer processo: o caminho usado nunca pode estar dentro do %APPDATA% real deste usuário. */
function comprovarIsolamentoAntesDeLancar(caminho: string): void {
  const appDataReal = process.env['APPDATA']
  if (!appDataReal) return // ambiente sem APPDATA (não-Windows): nada a comprovar aqui
  const normalizar = (p: string) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '')
  const dentroDoReal = normalizar(caminho).startsWith(normalizar(appDataReal) + path.sep) || normalizar(caminho) === normalizar(appDataReal)
  if (dentroDoReal) {
    throw new Error(`Isolamento não comprovado: "${caminho}" está DENTRO do %APPDATA% real ("${appDataReal}"). Abortando o teste ANTES de lançar o Electron.`)
  }
}

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-identidade-'))
  comprovarIsolamentoAntesDeLancar(tempDir) // tmpdir() é %LOCALAPPDATA%\Temp no Windows — categoricamente fora de %APPDATA%\Roaming, mas provado, não só assumido
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

test('cenário 1 — lançamento igual ao dos outros 41 E2E deste projeto (arquivo .js + modo teste + banco disposable): abre normalmente, aponta para o caminho EXATO informado', async () => {
  const dbPath = path.join(tempDir, 'aureon.db')
  const app = await electron.launch({ args: [mainEntry], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath } })
  try {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await expect(window.getByTestId('nav-configuracoes')).toBeVisible({ timeout: 30_000 })
  } finally {
    await app.close()
  }
  expect(existsSync(dbPath)).toBe(true) // abriu EXATAMENTE o caminho disposable informado — nunca outro lugar
})

test('cenário 2 — lançamento em modo produção apontando DIRETO para dist-electron/main/index.js (o erro do incidente original): identidade errada, recusado ANTES de qualquer escrita — seguro por construção, o caminho usado nunca pode coincidir com o %APPDATA% real', async () => {
  const userDataFalso = path.join(tempDir, 'pasta-qualquer') // nome não importa: a identidade do app já vem errada, isso sozinho já basta para recusar
  comprovarIsolamentoAntesDeLancar(userDataFalso)
  const saiu = await iniciarERecusar([`--user-data-dir=${userDataFalso}`, mainEntry])
  expect(saiu).toBe(1) // encerrou com erro, nunca abriu janela funcional
  // Nada foi criado no caminho falso: nem banco, nem backup, nem chave — a recusa aconteceu ANTES de qualquer acesso a arquivo de dados.
  expect(existsSync(userDataFalso) ? buscarArquivosDeDados(userDataFalso) : []).toEqual([])
})

test('cenário 3 — identidade CORRETA (diretório do app) mas --user-data-dir é um caminho FALSO terminando em "aureon-finance-portfolio": recusado (comparação por caminho absoluto, nunca só o nome final) — seguro por construção, o caminho falso nunca pode coincidir com <APPDATA real>/aureon-finance-portfolio', async () => {
  const caminhoFalso = path.join(tempDir, 'pasta-de-outro-lugar', 'aureon-finance-portfolio') // termina no MESMO nome do app, mas fora de qualquer %APPDATA% real
  comprovarIsolamentoAntesDeLancar(caminhoFalso)
  const saiu = await iniciarERecusar([`--user-data-dir=${caminhoFalso}`, projectDir]) // identidade resolve CERTO (diretório do app) — só o CAMINHO é falso
  expect(saiu).toBe(1)
  expect(existsSync(caminhoFalso) ? buscarArquivosDeDados(caminhoFalso) : []).toEqual([]) // nada gravado no caminho falso
})

/**
 * Inicia o Electron DIRETO (sem a barreira do Playwright) em modo produção e devolve o código de saída. A recusa agora acontece tão cedo que o processo morre antes de o
 * Playwright conectar (`electron.launch` rejeitaria com "Process failed to launch"), então o `spawn` é a forma de observar o código de saída. Sem diálogo bloqueante (só UX).
 */
async function iniciarERecusar(args: string[]): Promise<number | null | 'timeout'> {
  const { spawn } = await import('node:child_process')
  const electronBinario = (await import('electron')).default as unknown as string
  const env: Record<string, string | undefined> = { ...process.env, AUREON_TEST_MODE: '', AUREON_SEM_DIALOGO_DE_RECUSA: 'true' }
  delete env['ELECTRON_RUN_AS_NODE']
  const filho = spawn(electronBinario, args, { env: env as NodeJS.ProcessEnv, stdio: 'ignore', windowsHide: true })
  const codigo = await new Promise<number | null | 'timeout'>((resolve) => { filho.once('exit', (c) => resolve(c)); setTimeout(() => resolve('timeout'), 30_000) })
  if (codigo === 'timeout') filho.kill()
  return codigo
}

function buscarArquivosDeDados(dir: string): string[] {
  return readdirSync(dir).filter((n) => n === 'aureon.db' || n.startsWith('backups-') || n === 'identidade-conta.chave')
}
