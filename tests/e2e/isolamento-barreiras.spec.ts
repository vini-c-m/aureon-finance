import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { existsSync as fsExiste, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

/**
 * Prova, no Playwright real, de que a barreira de isolamento (`instalar-guarda.ts` → `tests/helpers/isolamento-e2e.ts`) está ATIVA em todo `_electron.launch`.
 *
 * Desenho SEGURO por construção: os casos de recusa usam um `executablePath` que NÃO existe (sob o temporário). Se a barreira estivesse inativa, o Playwright
 * falharia ao iniciar um binário inexistente — com outra mensagem — e nenhum processo, perfil ou arquivo seria criado. Os caminhos "reais" usados são apenas
 * strings inventadas (inexistentes); nunca é apontado o perfil real. O único lançamento de verdade é do build atual de desenvolvimento, com perfil e banco
 * descartáveis; os testes unitários (`tests/unit/e2e-isolamento.test.ts`) cobrem a lógica sem iniciar nada. Nenhum executável empacotado é iniciado.
 */
let dir: string
test.beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-barreiras-')) })
test.afterEach(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* handle do SQLite no Windows */ } })

const main = path.resolve('dist-electron/main/index.js')
const INEXISTENTE = 'C:\\aureon-caminho-inventado-que-nao-existe\\perfil' // nunca criado nem aberto: a recusa vem antes
const naoExiste = () => path.join(dir, 'nao-existe', 'Aureon Finance.exe')
const base = () => ({ AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'a.db') })

test('barreira ativa: recusa perfil/banco fora do temporário, sem banco explícito e executável sem identificação ou inexistente — antes de iniciar qualquer processo', async () => {
  const tentar = (args: string[], env: Record<string, string | undefined>, executablePath = naoExiste()) => electron.launch({ args, executablePath, env: { ...process.env, ...env } })
  await expect(tentar([main, `--user-data-dir=${INEXISTENTE}`], base())).rejects.toThrow(/isolamento E2E.*--user-data-dir fora/)
  await expect(tentar([main, `--user-data-dir=${path.join(dir, 'p')}`], { ...base(), AUREON_DISPOSABLE_DB_PATH: path.join(INEXISTENTE, 'aureon.db') })).rejects.toThrow(/isolamento E2E.*AUREON_DISPOSABLE_DB_PATH fora/)
  await expect(tentar([main, `--user-data-dir=${path.join(dir, 'p')}`], { AUREON_TEST_MODE: 'true' })).rejects.toThrow(/isolamento E2E.*sem AUREON_DISPOSABLE_DB_PATH/)
  await expect(tentar([main], { ...process.env, AUREON_DISPOSABLE_DB_PATH: undefined, AUREON_TEST_MODE: undefined })).rejects.toThrow(/isolamento E2E.*sem --user-data-dir e sem banco/)
  await expect(tentar([`--user-data-dir=${path.join(dir, 'p')}`], base(), '')).rejects.toThrow(/isolamento E2E.*AUREON_PACKAGED_EXE/)
  await expect(tentar([`--user-data-dir=${path.join(dir, 'p')}`], base())).rejects.toThrow(/isolamento E2E.*inexistente/)
})

test('mesmo herdando o ambiente real, o app só enxerga áreas descartáveis (APPDATA, LOCALAPPDATA, referências, segredos)', async () => {
  test.setTimeout(90_000)
  const app = await electron.launch({
    args: [main, `--user-data-dir=${path.join(dir, 'perfil')}`],
    env: { ...process.env, ...base() } // propositalmente SEM sobrescrever LOCALAPPDATA/APPDATA/referências: a barreira é quem isola
  })
  try {
    const visto = await app.evaluate(() => ({
      local: process.env['LOCALAPPDATA'], roaming: process.env['APPDATA'], refs: process.env['AUREON_REFERENCIAS_LOCAIS'],
      semConfig: process.env['AUREON_SEM_CONFIG_PROJETO'], marca: process.env['AUREON_E2E_ISOLAMENTO']
    }))
    const tmp = tmpdir().toLowerCase()
    expect(visto.marca).toBe('comprovado')
    expect(visto.semConfig).toBe('true')
    for (const v of [visto.local, visto.roaming, visto.refs]) expect(path.resolve(v!).toLowerCase().startsWith(tmp), `fora do temporário: ${v}`).toBe(true)
    if (process.env['LOCALAPPDATA']) expect(path.resolve(visto.local!).toLowerCase()).not.toBe(path.resolve(process.env['LOCALAPPDATA']).toLowerCase())
    // a pasta de segredos de desenvolvimento só existiria sob a área descartável, nunca no LOCALAPPDATA real
    expect(path.join(visto.local!, 'AureonFinancePortfolioDev').toLowerCase().startsWith(tmp)).toBe(true)
  } finally {
    await app.close()
  }
})

/**
 * Trava no próprio `main` (politica-ambiente-execucao): vale para QUALQUER forma de iniciar o app, inclusive o `spawn` direto abaixo, que não passa pela barreira do
 * Playwright. Todos os casos usam perfil e banco em pasta temporária e caminhos de ambiente FICTÍCIOS; a recusa precisa ocorrer ANTES de abrir banco, ler segredos ou
 * criar qualquer arquivo de dados. Se a trava falhasse, o app ficaria de pé e o teste o encerra por tempo limite (sem tocar nada real).
 */
async function iniciarDireto(env: Record<string, string | undefined>, args: string[]): Promise<{ codigo: number | null | 'timeout' }> {
  const { spawn } = await import('node:child_process')
  const electronBinario = (await import('electron')).default as unknown as string
  const limpo: Record<string, string | undefined> = { ...process.env, ...env }
  delete limpo['ELECTRON_RUN_AS_NODE']
  const filho = spawn(electronBinario, args, { env: limpo as NodeJS.ProcessEnv, stdio: 'ignore', windowsHide: true })
  const codigo = await new Promise<number | null | 'timeout'>((resolve) => {
    filho.once('exit', (c) => resolve(c))
    setTimeout(() => resolve('timeout'), 30_000)
  })
  if (codigo === 'timeout') filho.kill()
  return { codigo }
}

test.describe('trava no main: inicialização recusada antes de abrir qualquer banco', () => {
  const raizApp = () => path.resolve('.')
  const semDados = (...pastas: string[]) => { for (const p of pastas) expect(existsSyncSeguro(p), `não pode existir: ${path.basename(p)}`).toBe(false) }

  test('código de desenvolvimento SEM modo de teste (como `electron .` / `npm run dev`) encerra com erro e não cria banco nem dados no perfil', async () => {
    test.setTimeout(60_000)
    const perfil = path.join(dir, 'perfil')
    const r = await iniciarDireto({ AUREON_SEM_DIALOGO_DE_RECUSA: 'true', AUREON_TEST_MODE: undefined, AUREON_DISPOSABLE_DB_PATH: undefined, APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local') }, [raizApp(), `--user-data-dir=${perfil}`])
    expect(r.codigo).toBe(1)
    semDados(path.join(perfil, 'aureon.db'), path.join(perfil, 'retencao'), path.join(dir, 'local', 'AureonFinancePortfolioDev'))
  })

  test('modo de teste com LOCALAPPDATA/APPDATA fora de área descartável (ambiente real herdado) e referências privadas ativas: encerra com erro e nenhum banco é criado', async () => {
    test.setTimeout(60_000)
    const banco = path.join(dir, 'a.db')
    const r = await iniciarDireto(
      { AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: banco, AUREON_SEM_CONFIG_PROJETO: undefined, AUREON_REFERENCIAS_LOCAIS: undefined, LOCALAPPDATA: 'C:\aureon-ambiente-ficticio\Local', APPDATA: 'C:\aureon-ambiente-ficticio\Roaming' },
      [main, `--user-data-dir=${path.join(dir, 'perfil')}`]
    )
    expect(r.codigo).toBe(1)
    semDados(banco)
  })

  test('modo de teste com o banco dentro de um perfil instalado (pelo APPDATA do ambiente), mesmo em pasta temporária: encerra com erro e nada é criado', async () => {
    test.setTimeout(60_000)
    const roaming = path.join(dir, 'roaming')
    const bancoNoPerfil = path.join(roaming, 'aureon-finance-portfolio', 'aureon.db')
    const r = await iniciarDireto(
      { AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: bancoNoPerfil, AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'x.json'), APPDATA: roaming, LOCALAPPDATA: path.join(dir, 'local') },
      [main, `--user-data-dir=${path.join(dir, 'perfil')}`]
    )
    expect(r.codigo).toBe(1)
    semDados(bancoNoPerfil)
  })
})

function existsSyncSeguro(p: string): boolean {
  return fsExiste(p)
}
