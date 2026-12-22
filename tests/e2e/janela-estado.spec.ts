import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

/**
 * H2 no Electron REAL: a janela volta com o tamanho e o estado "maximizada" da última execução; um estado inválido ou fora dos monitores abre no padrão
 * a janela só é mostrada depois da primeira pintura. Perfil, banco, APPDATA e LOCALAPPDATA DESCARTÁVEIS; nenhum dado financeiro.
 */
let base: string
test.beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-janela-'))
})
test.afterEach(() => {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  } catch {
    /* temporário */
  }
})

const arquivoEstado = () => path.join(base, 'perfil', 'janela-estado.json')
function abrir(antes: string[] = []): Promise<ElectronApplication> {
  return electron.launch({
    args: [...antes, path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: {
      ...(process.env as Record<string, string>),
      AUREON_TEST_MODE: 'true',
      AUREON_DISPOSABLE_DB_PATH: path.join(base, 'aureon.db'),
      APPDATA: path.join(base, 'roaming'),
      LOCALAPPDATA: path.join(base, 'local'),
      AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json')
    }
  })
}
const estadoDaJanela = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!
    const b = w.getNormalBounds()
    return { maximizada: w.isMaximized(), visivel: w.isVisible(), width: b.width, height: b.height }
  })
async function pronta(app: ElectronApplication) {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
  return page
}

test('sem estado guardado: abre no padrão (1200×800, não maximizada) e visível depois da primeira pintura', async () => {
  const app = await abrir()
  try {
    await pronta(app)
    const e = await estadoDaJanela(app)
    expect(e).toMatchObject({ maximizada: false, visivel: true, width: 1200, height: 800 })
  } finally {
    await app.close()
  }
})

test('maximizada na saída = maximizada na volta; e o tamanho restaurado também volta', async () => {
  test.setTimeout(120_000)
  let app = await abrir()
  try {
    await pronta(app)
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!
      w.setBounds({ x: 40, y: 40, width: 1040, height: 700 })
      w.maximize()
    })
    await expect.poll(async () => (await estadoDaJanela(app)).maximizada).toBe(true)
  } finally {
    await app.close()
  }
  expect(existsSync(arquivoEstado())).toBe(true)
  const gravado = JSON.parse(readFileSync(arquivoEstado(), 'utf8')) as Record<string, unknown>
  expect(Object.keys(gravado).sort()).toEqual(['height', 'maximizada', 'width', 'x', 'y']) // só apresentação: nada financeiro nem do perfil
  expect(gravado['maximizada']).toBe(true)

  app = await abrir()
  try {
    await pronta(app)
    const e = await estadoDaJanela(app)
    expect(e.maximizada).toBe(true)
    expect(e.visivel).toBe(true)
    expect(e.width).toBe(1040)
    expect(e.height).toBe(700)
  } finally {
    await app.close()
  }
})

test('Com "maximizada" guardada, a janela só fica visível depois da primeira pintura', async () => {
  const app0 = await abrir()
  await app0.close() // cria o perfil
  writeFileSync(arquivoEstado(), JSON.stringify({ width: 1100, height: 700, x: 60, y: 60, maximizada: true }))
  const app = await abrir(['-r', path.resolve(process.cwd(), 'tests/e2e/janela-gancho.cjs')])
  const saida: string[] = []
  app.process().stdout?.on('data', (d: Buffer) => saida.push(d.toString()))
  try {
    await pronta(app)
    await expect.poll(() => saida.join('')).toContain('[janela] ficou-visivel')
    // antes da correção: "ficou-visivel primeiraPintura=false" (maximize() exibia a janela ainda vazia)
    expect(saida.join('')).toContain('[janela] ficou-visivel primeiraPintura=true')
    expect(await estadoDaJanela(app)).toMatchObject({ maximizada: true, visivel: true, width: 1100, height: 700 })
  } finally {
    await app.close()
  }
})

test('estado corrompido ou com posição fora dos monitores: abre normalmente, sem posição inválida', async () => {
  writeFileSync(path.join(base, 'perfil-lixo.json'), 'x')
  const app0 = await abrir()
  await app0.close() // cria o perfil
  writeFileSync(arquivoEstado(), '{ nao e json')
  let app = await abrir()
  try {
    await pronta(app)
    expect(await estadoDaJanela(app)).toMatchObject({ maximizada: false, visivel: true, width: 1200, height: 800 })
  } finally {
    await app.close()
  }
  writeFileSync(arquivoEstado(), JSON.stringify({ width: 1100, height: 650, x: 90000, y: 90000, maximizada: false }))
  app = await abrir()
  try {
    await pronta(app)
    const dentro = await app.evaluate(({ BrowserWindow, screen }) => {
      const b = BrowserWindow.getAllWindows()[0]!.getBounds()
      return screen.getAllDisplays().some((d) => b.x < d.bounds.x + d.bounds.width && b.x + b.width > d.bounds.x && b.y < d.bounds.y + d.bounds.height && b.y + b.height > d.bounds.y)
    })
    expect(dentro).toBe(true)
  } finally {
    await app.close()
  }
})
