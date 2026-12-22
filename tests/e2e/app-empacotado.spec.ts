import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2 } from '../unit/ingestion/banco-a/fixtures.js'
import { ARIAL_DISPONIVEL, construirFaturaItauRasterSintetica } from '../unit/ingestion/itau-ocr/pdf-raster-sintetico.js'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Aplicativo EMPACOTADO (electron-builder --dir → dist/win-unpacked): o mesmo produto, sem nenhum caminho de desenvolvimento.
 * Prova: inicia; identidade do app (nome/pacote); preload/IPC; assets; navegação nas 8 telas sem erro de página; banco descartável
 * criado; importação; credencial DPAPI nativa; OCR com os recursos EMPACOTADOS (worker, core e modelo fora do asar); reinício.
 * Modo de teste + banco/perfil/LOCALAPPDATA descartáveis: nunca toca dado real. Gere o pacote com `npx electron-builder --dir` após
 * `npm run build`; sem o executável o teste fica em skip explícito (ou aponte AUREON_PACKAGED_EXE).
 */
// Identificação EXPLÍCITA do binário: não há caminho padrão. Um `dist/win-unpacked` esquecido de outra versão nunca é escolhido sozinho; mesmo informado, a barreira
// `tests/helpers/isolamento-e2e.ts` só o aceita se o código dentro do seu app.asar for idêntico ao build atual (senão recusa como obsoleto).
const EXE = process.env['AUREON_PACKAGED_EXE'] ?? ''
test.skip(!EXE || !existsSync(EXE), 'defina AUREON_PACKAGED_EXE com o executável do pacote ATUAL (sem caminho padrão; skip explícito)')

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-pkg-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const dbPath = () => path.join(tempDir, 'pkg.db')

async function abrir(): Promise<{ app: ElectronApplication; page: Page; erros: string[] }> {
  const app = await electron.launch({
    executablePath: EXE,
    args: [`--user-data-dir=${path.join(tempDir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  const erros: string[] = []
  page.on('pageerror', (e) => erros.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') erros.push(m.text())
  })
  await page.waitForLoadState('domcontentloaded')
  return { app, page, erros }
}

const contar = (tabela: string): number => {
  const db = new Database(dbPath(), { readonly: true })
  try {
    return (db.prepare(`SELECT COUNT(*) c FROM ${tabela}`).get() as { c: number }).c
  } finally {
    db.close()
  }
}

test('Electron EMPACOTADO: inicia, preload/IPC, assets, 8 telas, banco, importação, credencial DPAPI, OCR com recursos empacotados e reinício', async () => {
  test.setTimeout(420_000)
  const extrato = path.join(tempDir, 'extrato-sintetico.xlsx')
  writeFileSync(extrato, await construirBancoASintetico([[...LINHA_MOVIMENTO_1], [...LINHA_MOVIMENTO_2]]))

  let { app, page, erros } = await abrir()
  try {
    // identidade e caminhos: é o app empacotado de verdade (não o Electron genérico) e a identidade esperada pelo guarda de produção
    const info = await app.evaluate(({ app: a }) => ({ empacotado: a.isPackaged, nome: a.getName(), recursos: process.resourcesPath }))
    expect(info.empacotado).toBe(true)
    expect(info.nome).toBe('aureon-finance-portfolio')
    expect(existsSync(path.join(info.recursos, 'ocr', 'lang', 'por.traineddata.gz'))).toBe(true)

    // preload/IPC e banco descartável criado pelo app empacotado
    expect(await page.evaluate(() => typeof (window as unknown as { aureon?: { documentos?: unknown } }).aureon?.documentos)).toBe('object')
    expect(existsSync(dbPath())).toBe(true)

    // navegação nas 8 telas: assets/estilos carregam e nenhuma tela quebra
    for (const id of ['home', 'financeiro', 'movimentacoes', 'patrimonio', 'performance', 'adicionar-documentos', 'pendencias', 'configuracoes']) {
      await clicarNav(page, `nav-${id}`)
      await expect(page.locator('.app-content__corpo')).toBeVisible()
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    }
    const fonte = await page.evaluate(() => getComputedStyle(document.body).fontFamily)
    expect(fonte).toMatch(/IBM Plex Sans/i)

    // importação real pelo app empacotado (parser + persistência + promoção)
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(extrato)
    await expect(page.getByTestId('documento-item').getByTestId('documento-estado')).toContainText(/organizado/i, { timeout: 40_000 })
    expect(contar('entidade_definitiva')).toBe(2)

    // credencial: DPAPI nativo funcionando no pacote (cadastrar, estado "Cadastrada"), isolada em LOCALAPPDATA descartável
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-senhas').click() // Seções em abas
    await page.getByTestId('credencial-c6Fatura-input').fill('senha-efemera-sintetica-pacote')
    await page.getByTestId('credencial-c6Fatura-salvar').click()
    await expect(page.getByTestId('credencial-c6Fatura-estado')).toContainText('Cadastrada')

    // OCR com os recursos EMPACOTADOS (worker, core e modelo fora do asar)
    if (ARIAL_DISPONIVEL) {
      const pdf = path.join(tempDir, 'fatura-raster-sintetica.pdf')
      writeFileSync(pdf, construirFaturaItauRasterSintetica())
      await page.getByTestId('nav-adicionar-documentos').click()
      const chooser2 = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Selecionar documentos' }).click()
      await (await chooser2).setFiles(pdf)
      await page.getByTestId('aviso-ocr-continuar').click() // aviso obrigatório antes do OCR
      await expect(page.getByTestId('ocr-revisao')).toBeVisible({ timeout: 300_000 })
      await expect(page.getByTestId('ocr-revisao')).toContainText('5 lançamentos atuais')
    }

    // reinício: mesmo banco, mesma credencial, documentos organizados persistidos
    await app.close()
    ;({ app, page, erros } = await abrir())
    await page.getByTestId('nav-adicionar-documentos').click()
    await expect(page.getByTestId('documentos-organizados')).toContainText('extrato-sintetico.xlsx')
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-senhas').click() // Seções em abas
    await expect(page.getByTestId('credencial-c6Fatura-estado')).toContainText('Cadastrada')
    expect(contar('entidade_definitiva')).toBe(2)

    expect(erros.filter((e) => !/DevTools|Autofill|favicon/i.test(e))).toEqual([])
  } finally {
    await app.close()
  }
})
