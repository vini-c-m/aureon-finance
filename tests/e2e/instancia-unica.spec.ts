import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import electronBinario from 'electron'

/**
 * Instância única (uma por instalação) no Electron REAL. A trava é a mesma do app normal, ligada em modo de teste por
 * AUREON_TEST_INSTANCIA_UNICA=true. Perfil do Electron, banco, APPDATA e LOCALAPPDATA descartáveis; dado nenhum real.
 * Prova: a 2ª instância (mesmo perfil) encerra sozinha SEM abrir banco nem janela; a 1ª continua com uma única janela;
 * depois que a 1ª fecha, uma nova instância abre normalmente (a trava é liberada).
 */
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-instancia-')) })
test.afterEach(() => {
  try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* handle transitório do Windows */ }
})

const ambiente = (db: string) => ({
  ...process.env, AUREON_TEST_MODE: 'true', AUREON_TEST_INSTANCIA_UNICA: 'true', AUREON_DISPOSABLE_DB_PATH: db,
  APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'),
  // contrato de teste do app (politica-ambiente-execucao): sem referências privadas; este spawn direto não passa pela barreira do Playwright
  AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_REFERENCIAS_LOCAIS: path.join(base, 'referencias-inexistentes.json')
}) as Record<string, string>

test('Electron real: a segunda instância encerra sem abrir banco nem janela; a primeira segue com uma janela; trava liberada ao fechar', async () => {
  test.setTimeout(120_000)
  const pastaA = path.join(base, 'a'); mkdirSync(pastaA)
  const dbA = path.join(pastaA, 'aureon.db')
  const perfil = path.join(base, 'perfil')
  const args = [mainEntry, `--user-data-dir=${perfil}`]

  const primeira = await electron.launch({ args, env: ambiente(dbA) })
  try {
    const janela = await primeira.firstWindow()
    await janela.waitForLoadState('domcontentloaded')
    expect(existsSync(dbA)).toBe(true)
    const tamanhoBanco = statSync(dbA).size

    // Segunda instância: MESMO perfil, mas aponta para OUTRO banco — se ela abrisse o banco, esse arquivo apareceria.
    const pastaB = path.join(base, 'b'); mkdirSync(pastaB)
    const dbB = path.join(pastaB, 'aureon.db')
    const filho = spawn(electronBinario as unknown as string, args, { env: ambiente(dbB), stdio: 'ignore', windowsHide: true })
    const codigo = await new Promise<number | null | 'timeout'>((resolve) => {
      filho.once('exit', (c) => resolve(c))
      setTimeout(() => resolve('timeout'), 30_000)
    })
    if (codigo === 'timeout') filho.kill()
    expect(codigo).toBe(0) // encerrou sozinha, sem erro
    expect(existsSync(dbB)).toBe(false) // nunca abriu banco
    expect(primeira.windows()).toHaveLength(1) // e não abriu janela na primeira
    expect(statSync(dbA).size).toBeGreaterThanOrEqual(tamanhoBanco)
  } finally {
    await primeira.close()
  }

  // Trava liberada: nova instância no mesmo perfil abre normalmente.
  const terceira = await electron.launch({ args, env: ambiente(dbA) })
  try {
    const janela = await terceira.firstWindow()
    await janela.waitForLoadState('domcontentloaded')
    expect(terceira.windows()).toHaveLength(1)
  } finally {
    await terceira.close()
  }
})

/**
 * PIDs dos processos PRINCIPAIS do Electron deste teste: executável `electron.exe` (nunca o PowerShell que faz a consulta, cuja linha de
 * comando também contém o caminho do perfil), com o perfil descartável na linha de comando e SEM `--type=` (que marca os processos
 * filhos: renderer, GPU, utility).
 */
function processosPrincipaisDoElectron(perfil: string): number[] {
  const filtro = `$_.Name -eq 'electron.exe' -and $_.CommandLine -like '*${perfil.replace(/'/g, "''")}*' -and $_.CommandLine -notlike '*--type=*'`
  const saida = execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { ${filtro} } | ForEach-Object { $_.ProcessId }`], { encoding: 'utf8' })
  return saida.split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0)
}
const vivo = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

test('Electron real: restaurar um backup reinicia o app e a nova instância sobe com a trava de instância ativa', async () => {
  test.setTimeout(180_000)
  const pasta = path.join(base, 'dados'); mkdirSync(pasta)
  const db = path.join(pasta, 'aureon.db')
  const perfil = path.join(base, 'perfil-reinicio')
  const arquivoBackup = path.join(base, 'reinicio.aureonbak')
  const senha = 'senha-do-reinicio-123'
  const args = [mainEntry, `--user-data-dir=${perfil}`]
  const env = { ...ambiente(db), AUREON_TEST_BACKUP_ARQUIVO: arquivoBackup }

  const app = await electron.launch({ args, env })
  // `app.process().pid` é o do `cmd.exe` que o Playwright usa para lançar o Electron; o processo PRINCIPAL do app é filho dele.
  const principais = processosPrincipaisDoElectron(perfil)
  expect(principais, 'a consulta enxerga exatamente um Electron principal (nem o PowerShell da consulta, nem os filhos GPU/utility)').toHaveLength(1)
  const pidOriginal = principais[0]!
  const saiu = new Promise<void>((resolve) => app.process().once('exit', () => resolve()))
  try {
    const pagina = await app.firstWindow()
    await pagina.waitForLoadState('domcontentloaded')
    await pagina.getByTestId('nav-configuracoes').click()
    await pagina.getByTestId('config-aba-backup').click() // Seções em abas
    await pagina.getByTestId('backup-senha').fill(senha)
    await pagina.getByTestId('backup-confirmacao').fill(senha)
    await pagina.getByTestId('backup-criar').click()
    await expect(pagina.getByTestId('backup-sucesso')).toBeVisible({ timeout: 60_000 })
    await pagina.getByTestId('backup-restaurar-senha').fill(senha)
    await pagina.getByTestId('backup-restaurar-escolher').click()
    await expect(pagina.getByTestId('backup-confirmar')).toBeVisible({ timeout: 60_000 })
    await pagina.getByTestId('backup-confirmar-restauracao').click()
    await expect(pagina.getByTestId('backup-reiniciando')).toBeVisible({ timeout: 90_000 })
    await saiu
  } catch (e) {
    await app.close().catch(() => undefined)
    throw e
  }

  // Evidência real do relançamento: um processo PRINCIPAL de Electron NOVO (pid diferente do original, que já morreu) com o mesmo perfil.
  let relancados: number[] = []
  const limite = Date.now() + 40_000
  while (Date.now() < limite) {
    relancados = processosPrincipaisDoElectron(perfil).filter((pid) => pid !== pidOriginal)
    if (relancados.length > 0) break
    await new Promise((r) => setTimeout(r, 500))
  }
  try {
    expect(vivo(pidOriginal), 'o processo original terminou').toBe(false)
    expect(relancados, 'exatamente um Electron novo no mesmo perfil').toHaveLength(1)
    expect(relancados[0]).not.toBe(pidOriginal)

    // O novo processo é um Aureon de verdade, de pé e dono da trava: uma 3ª instância no mesmo perfil encerra sozinha (código 0) sem abrir o banco.
    const dbTerceira = path.join(base, 'terceira', 'aureon.db'); mkdirSync(path.dirname(dbTerceira))
    const terceira = spawn(electronBinario as unknown as string, args, { env: ambiente(dbTerceira), stdio: 'ignore', windowsHide: true })
    const codigo = await new Promise<number | null | 'timeout'>((resolve) => { terceira.once('exit', (c) => resolve(c)); setTimeout(() => resolve('timeout'), 30_000) })
    if (codigo === 'timeout') terceira.kill()
    expect(codigo).toBe(0)
    expect(existsSync(dbTerceira)).toBe(false)
    expect(vivo(relancados[0]!)).toBe(true) // e o relançado segue de pé depois disso
    expect(readdirSync(pasta).some((n) => n.startsWith('anterior-'))).toBe(true)
  } finally {
    for (const pid of processosPrincipaisDoElectron(perfil)) { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* já encerrado */ } }
  }
})
