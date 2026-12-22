import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { abrirAppComDadosSinteticos } from './helpers-insights'

const CHAVE = 'aureon:home:cards-ocultos:v1'
const ids = ['retrospectiva', 'calendario', 'fluxo-dinheiro', 'tendencias']
let base: string, seed: string
test.beforeAll(async () => {
  test.setTimeout(150_000)
  base = mkdtempSync(path.join(tmpdir(), 'aureon-panorama-e2e-'))
  const origem = path.join(base, 'semente'); mkdirSync(origem)
  // Preparação única, inteiramente sintética, sem OCR/corpus real. Reutiliza a fixture existente.
  const { app } = await abrirAppComDadosSinteticos(origem)
  await app.close(); seed = path.join(origem, 'aureon.db')
})
async function lancar(nome: string) {
  const perfil = path.join(base, nome); mkdirSync(perfil, { recursive: true })
  const db = path.join(perfil, 'teste.db')
  if (!existsSync(db)) copyFileSync(seed, db)
  const bootstrap = path.join(perfil, 'principal.cjs')
  writeFileSync(bootstrap, `const {ipcMain}=require('electron');global.__panoramaCalls={};const orig=ipcMain.handle.bind(ipcMain);ipcMain.handle=(c,f)=>orig(c,(...a)=>{global.__panoramaCalls[c]=(global.__panoramaCalls[c]||0)+1;return f(...a)});require(${JSON.stringify(path.resolve('dist-electron/main/index.js'))})`)
  const env = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_BOAS_VINDAS: 'nao', AUREON_DISPOSABLE_DB_PATH: db, APPDATA: path.join(perfil, 'roaming'), LOCALAPPDATA: path.join(perfil, 'local'), ELECTRON_RENDERER_URL: '', AUREON_REFERENCIAS_LOCAIS: path.join(perfil, 'ausente.json') }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [bootstrap, '--user-data-dir=' + path.join(perfil, 'userData')], env })
  const page = await app.firstWindow(); await expect(page.getByTestId('personalizar-panorama')).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return { app, page }
}
const calls = (app: ElectronApplication) => app.evaluate(() => ({ ...(globalThis as unknown as { __panoramaCalls: Record<string, number> }).__panoramaCalls }))
async function estavel(app: ElectronApplication) {
  let anterior = '', repeticoes = 0
  for (let i = 0; i < 50; i++) {
    const atual = JSON.stringify(await calls(app)); repeticoes = atual === anterior ? repeticoes + 1 : 0
    if (repeticoes >= 4) return
    anterior = atual; await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('Carga não estabilizou')
}
async function configurar(page: Page, ocultos: string[]) {
  await page.getByTestId('personalizar-panorama').click()
  for (const id of ids) await page.getByTestId(`panorama-opcao-${id}`).setChecked(!ocultos.includes(id))
  await page.getByRole('button', { name: 'Aplicar alterações' }).click()
}
async function verificar(page: Page, ocultos: string[]) {
  for (const id of ids) {
    const wrapper = page.locator(`[data-card-panorama="${id}"]`)
    await expect(wrapper).toHaveCount(1)
    expect(await wrapper.evaluate(el => el.hasAttribute('hidden'))).toBe(ocultos.includes(id))
    if (ocultos.includes(id)) {
      await expect(wrapper).toBeHidden()
      await expect(wrapper.getByRole('button')).toHaveCount(0)
      expect(await wrapper.evaluate(el => { el.querySelector<HTMLElement>('button')?.focus(); return el.contains(document.activeElement) })).toBe(false)
    }
  }
  await expect(page.getByTestId('home-fluxo')).toBeVisible()
  await expect(page.getByTestId('home-hero-patrimonio')).toBeVisible()
  await expect(page.getByTestId('home-composicao')).toBeVisible()
  await expect(page.getByTestId('home-decisoes')).toBeVisible()
  await expect(page.getByTestId('cobertura')).toBeVisible()
}

test('persistência loadFile, isolamento A/B, restauração somente ao aplicar e reinício', async () => {
  test.setTimeout(100_000)
  let { app, page } = await lancar('A')
  try {
    await configurar(page, ['calendario', 'tendencias']); await verificar(page, ['calendario', 'tendencias'])
    await page.getByTestId('nav-configuracoes').click(); await page.getByTestId('nav-home').click()
    await verificar(page, ['calendario', 'tendencias'])
    await app.close(); ({ app, page } = await lancar('B')); await verificar(page, [])
    await app.close(); ({ app, page } = await lancar('A')); await verificar(page, ['calendario', 'tendencias'])
    await page.getByTestId('personalizar-panorama').click(); await page.getByText('Restaurar padrão').click()
    expect(await page.evaluate(k => localStorage.getItem(k), CHAVE)).toBe('["calendario","tendencias"]')
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click(); await verificar(page, ['calendario', 'tendencias'])
    await page.getByTestId('personalizar-panorama').click(); await page.getByText('Restaurar padrão').click(); await page.getByText('Aplicar alterações').click()
    await app.close(); ({ app, page } = await lancar('A')); await verificar(page, [])
  } finally { await app.close() }
})

test('zero IPC, instâncias estáveis, seis larguras, primeira dobra, spans, zoom e alternância repetida', async () => {
  test.setTimeout(150_000)
  const { app, page } = await lancar('layout')
  try {
    for (const [w, h] of [[900,600], [1240,850], [1440,900], [1920,1080], [2560,1440], [3440,1440]]) {
      await app.evaluate(({ BrowserWindow }, [w,h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!,h!), [w!,h!])
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(w)
      await configurar(page, []); await estavel(app)
      await page.locator('.app-content__corpo').evaluate(el => { el.scrollTop = 0 })
      const antes = await calls(app)
      const principal = page.getByTestId('home-hero-patrimonio'), fluxo = page.getByTestId('home-fluxo')
      const pos = await principal.boundingBox(), fluxoPos = await fluxo.boundingBox()
      const no = await page.getByTestId('calendario-gastos').elementHandle()
      for (const ocultos of [ids, ['calendario', 'fluxo-dinheiro'], []]) {
        await configurar(page, ocultos); await verificar(page, ocultos)
        // O botão fica depois dos dados. Restaurar a mesma rolagem permite comparar a primeira dobra.
        await page.locator('.app-content__corpo').evaluate(el => { el.scrollTop = 0 })
        const novas = await principal.boundingBox(), fluxoNovas = await fluxo.boundingBox()
        // comparar coordenadas de documento, independentemente do scroll usado para abrir o controle
        expect(novas!.height).toBe(pos!.height); expect(fluxoNovas!.height).toBe(fluxoPos!.height)
        expect(novas!.y).toBeCloseTo(pos!.y, 0); expect(fluxoNovas!.y).toBeCloseTo(fluxoPos!.y, 0)
        expect(await no!.evaluate(el => el === document.querySelector('[data-testid="calendario-gastos"]'))).toBe(true)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        expect((await page.locator('.app-header').boundingBox())!.height).toBe(68)
        if (['F4', 'F5', 'F6'].includes(await page.getByTestId('grade-home-visao-geral').getAttribute('data-faixa') ?? '')) await expect(page.getByTestId('radar')).toBeVisible()
      }
      expect(await calls(app)).toEqual(antes)
      await page.getByTestId('personalizar-panorama').click()
      for (let i = 0; i < 9; i++) {
        await page.keyboard.press('Tab')
        const foco = await page.locator(':focus').boundingBox(), dialogo = await page.getByTestId('panorama-dialogo').boundingBox()
        expect(foco!.y).toBeGreaterThanOrEqual(dialogo!.y)
        expect(foco!.y + foco!.height).toBeLessThanOrEqual(dialogo!.y + dialogo!.height + 1)
      }
      const evidencias = process.env.AUREON_PANORAMA_EVIDENCIAS
      if (evidencias && [900,1440,3440].includes(w!)) {
        mkdirSync(evidencias, { recursive: true })
        await page.getByTestId('panorama-dialogo').evaluate(el => { el.scrollTop = 0 })
        await page.screenshot({ path: path.join(evidencias, `panorama-${w}.png`) }) // dados inteiramente sintéticos
      }
      await page.keyboard.press('Escape')
      const span = await page.locator('[data-cartao="calendario"]').getAttribute('data-span')
      expect(Number(span)).toBeGreaterThan(0)
    }
    // Varia o contêiner nas transições entre as faixas, com a histerese da grade compartilhada.
    const grade = page.getByTestId('grade-home-visao-geral')
    for (const [alvo, faixa, colunas] of [[1400, 'F3', '2'], [1535, 'F3', '2'], [1550, 'F4', '4'], [2210, 'F4', '4'], [2250, 'F5', '6'], [3050, 'F6', '8']] as const) {
      const medida = await grade.evaluate(el => Math.round(el.getBoundingClientRect().width))
      const w = await page.evaluate(() => innerWidth)
      await app.evaluate(({ BrowserWindow }, largura) => BrowserWindow.getAllWindows()[0]!.setContentSize(largura,900), w + alvo - medida)
      await expect(grade).toHaveAttribute('data-faixa', faixa)
      await expect(grade).toHaveAttribute('data-colunas', colunas)
      await expect(page.getByTestId('cobertura')).toBeVisible()
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440,900))
    for (const zoom of [1.25,1.5]) {
      await app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(z), zoom)
      await page.getByTestId('personalizar-panorama').click()
      const b = await page.getByTestId('panorama-dialogo').boundingBox(), v = await page.evaluate(() => ({ w:innerWidth,h:innerHeight }))
      expect(b!.x).toBeGreaterThanOrEqual(0); expect(b!.x+b!.width).toBeLessThanOrEqual(v.w); expect(b!.y+b!.height).toBeLessThanOrEqual(v.h)
      await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1))
    await estavel(app); const antes = await calls(app)
    for (let i=0;i<12;i++) { await configurar(page, ids); await configurar(page, []) }
    expect(await calls(app)).toEqual(antes)
  } finally { await app.close() }
})

test('modal acessível, Ctrl+K, cancelamento e falha/corrupção de storage sem sucesso falso', async () => {
  const { app, page } = await lancar('falhas')
  try {
    await page.evaluate(k => localStorage.setItem(k, '{'), CHAVE); await page.reload()
    await expect(page.getByTestId('panorama-status')).toContainText('recuperar')
    await page.getByTestId('personalizar-panorama').click()
    await expect(page.getByTestId('panorama-opcao-retrospectiva')).toBeFocused()
    await page.keyboard.press('Space'); await page.keyboard.press('Control+k')
    await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await page.keyboard.press('Shift+Tab'); await expect(page.getByRole('button',{name:'Fechar personalização'})).toBeFocused()
    await page.keyboard.press('Shift+Tab'); await expect(page.getByText('Aplicar alterações')).toBeFocused()
    await page.keyboard.press('Escape'); await expect(page.getByTestId('personalizar-panorama')).toBeFocused()
    expect(await page.evaluate(k => localStorage.getItem(k), CHAVE)).toBe('{')
    await page.keyboard.press('Control+k'); await expect(page.getByRole('option')).toHaveCount(11)
    await page.keyboard.press('Enter'); await expect(page.getByTestId('home-fluxo')).toBeVisible()
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('controlled') } })
    await configurar(page, ids)
    await expect(page.getByTestId('panorama-status')).toContainText('Não foi possível salvar')
    await expect(page.getByTestId('panorama-status')).not.toContainText('Panorama salvo')
    await verificar(page, ids)
    await page.getByTestId('nav-configuracoes').click(); await page.getByTestId('nav-home').click()
    await verificar(page, ids)
  } finally { await app.close() }
})
