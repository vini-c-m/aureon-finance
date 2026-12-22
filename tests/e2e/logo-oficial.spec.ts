import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Logo oficial no Electron REAL: carregado na barra lateral (imagem real, não o losango provisório), sem caminho da máquina de
 * desenvolvimento. Com AUREON_PACKAGED_EXE roda no executável empacotado e confere o ícone no pacote (resources/icone) e a ausência de caminhos
 * locais no app.asar. Itens que dependem do instalador final (atalhos, Menu Iniciar, instalador NSIS) ficam
 */
const EXE = process.env['AUREON_PACKAGED_EXE']
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-logo-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

test('logo oficial: imagem real na barra lateral, nítida, sem losango provisório e sem caminho local', async () => {
  test.setTimeout(120_000)
  const app = await electron.launch({
    ...(EXE ? { executablePath: EXE } : {}),
    args: [...(EXE ? [] : [path.resolve(process.cwd(), 'dist-electron/main/index.js')]), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'aureon.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local') }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 860 })
    const logo = page.locator('img.app-nav__logo')
    await expect(logo).toBeVisible()
    const info = await logo.evaluate((i) => {
      const img = i as HTMLImageElement
      const r = img.getBoundingClientRect()
      return { completo: img.complete, naturalW: img.naturalWidth, naturalH: img.naturalHeight, w: Math.round(r.width), h: Math.round(r.height), alt: img.getAttribute('alt'), src: img.currentSrc, transform: getComputedStyle(img).transform }
    })
    expect(info.completo && info.naturalW >= 64 && info.naturalH >= 64, 'imagem carregada').toBe(true)
    expect(info).toMatchObject({ w: 34, h: 34, alt: '', transform: 'none' }) // decorativa (o nome ao lado já é o texto); sem o losango rotacionado de antes
    expect(info.src).toMatch(/^file:\/\/\/.+\.png$/)
    expect(info.src).not.toMatch(/Pictures|Imagens|Desktop/i) // sem dependência da pasta do usuário
    expect(await page.locator('.app-nav__marca').innerText()).toMatch(/AUREON\s*FINANCE/) // textos preservados
    expect(await page.locator('.app-nav__marca span.app-nav__logo').count()).toBe(0) // o espaço reservado provisório não existe mais
    // a marca é única: nenhuma outra tela espalha logos
    for (const id of ['financeiro', 'patrimonio', 'configuracoes']) {
      await clicarNav(page, `nav-${id}`)
      expect(await page.locator('img.app-nav__logo').count()).toBe(1)
    }
    expect(await page.locator('img[src*="aureon-logo"]').count()).toBe(1)
    await page.screenshot({ path: process.env['AUREON_LOGO_CAPTURA'] ?? path.join(base, 'logo.png'), clip: { x: 0, y: 0, width: 420, height: 160 } })

    if (EXE) {
      const resources = path.join(path.dirname(EXE), 'resources')
      expect(existsSync(path.join(resources, 'icone', 'icon.ico')), 'ícone dentro do pacote').toBe(true)
      const ico = readFileSync(path.join(resources, 'icone', 'icon.ico'))
      expect(ico.readUInt16LE(2)).toBe(1)
      const asar = readFileSync(path.join(resources, 'app.asar')) // Buffer (o arquivo passa de 100 MB: nada de toString)
      // marcadores ESPECÍFICOS desta máquina e do arquivo do usuário (texto de bibliotecas de terceiros, como "Control Pictures", não conta)
      for (const marcador of ['Desenvolvimento', 'Ícone Financeiro Esmeralda', 'aureon-finance-portfolio\\']) {
        expect(asar.indexOf(marcador), `app.asar não contém "${marcador}"`).toBe(-1)
      }
    }
  } finally { await app.close() }
})
