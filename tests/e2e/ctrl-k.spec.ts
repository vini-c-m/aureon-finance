import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomInt } from 'node:crypto'

/** Navegação real, sem corpus/PII/importação. Cada caso tem banco, perfil e cofre descartáveis. */
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-ctrlk-e2e-')); mkdirSync(path.join(base, 'dados')) })

function lancar(abertura = false) {
  const bootstrap = path.join(base, 'principal.cjs')
  writeFileSync(bootstrap, [
    "const { ipcMain } = require('electron')",
    'const original = ipcMain.handle.bind(ipcMain)',
    'globalThis.__ctrlKContagens = {}',
    'ipcMain.handle = (canal, fn) => original(canal, (...args) => { globalThis.__ctrlKContagens[canal] = (globalThis.__ctrlKContagens[canal] || 0) + 1; return fn(...args) })',
    `globalThis.__ctrlKDB = require(${JSON.stringify(path.resolve('node_modules/better-sqlite3'))})`,
    `require(${JSON.stringify(path.resolve('dist-electron/main/index.js'))})`
  ].join('\n'))
  const env = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_BOAS_VINDAS: abertura ? 'sim' : 'nao', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados/teste.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ausente.json'), ELECTRON_RENDERER_URL: '' }
  delete env.ELECTRON_RUN_AS_NODE
  return electron.launch({ args: [bootstrap, `--user-data-dir=${path.join(base, 'perfil')}`], env })
}
const contagens = (app: ElectronApplication) => app.evaluate(() => ({ ...(globalThis as unknown as { __ctrlKContagens: Record<string, number> }).__ctrlKContagens }))
async function estabilizar(app: ElectronApplication) {
  let anteriores = '', estaveis = 0
  for (let i = 0; i < 30; i++) {
    const atuais = JSON.stringify(await contagens(app))
    estaveis = atuais === anteriores ? estaveis + 1 : 0
    if (estaveis >= 3) return
    anteriores = atuais
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Leituras iniciais não estabilizaram')
}
async function abrir(page: Page, busca = '') {
  await page.getByTestId('botao-ir-para').click()
  await expect(page.getByTestId('paleta-navegacao')).toBeVisible()
  if (busca) await page.getByRole('combobox', { name: 'Pesquisar telas' }).fill(busca)
}
async function escolher(page: Page, id: string) {
  await abrir(page)
  await page.locator(`[data-destino="${id}"]`).click()
  await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
  await expect(page.locator('.app-content__corpo')).toHaveAttribute('data-tela', id)
}

test('11 destinos, teclado real, zero IPC ao pesquisar/cancelar/selecionar atual e layout 900–3440', async () => {
  test.setTimeout(150_000)
  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home-primeiro-passo')).toBeVisible()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await estabilizar(app)
    const antes = await contagens(app)
    await page.keyboard.press('Control+k')
    await expect(page.getByRole('combobox')).toBeFocused()
    await expect(page.getByRole('option')).toHaveCount(11)
    await page.keyboard.press('Tab'); await expect(page.getByRole('button', { name: 'Fechar navegação rápida' })).toBeFocused()
    await page.keyboard.press('Shift+Tab'); await expect(page.getByRole('combobox')).toBeFocused()
    await page.getByRole('combobox').fill('RECEITAS')
    await expect(page.getByRole('option')).toHaveText(/Resumo do mês/)
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape')
    await abrir(page, 'zzzz')
    await expect(page.locator('.paleta__estado')).toHaveText('Nenhuma tela encontrada.')
    await page.keyboard.press('Enter'); await expect(page.getByTestId('paleta-navegacao')).toBeVisible()
    await page.keyboard.press('Escape')
    const corpo = page.locator('.app-content__corpo')
    const mesmo = await corpo.elementHandle()
    await abrir(page); await page.keyboard.press('Enter')
    expect(await mesmo!.evaluate((el) => el === document.querySelector('.app-content__corpo'))).toBe(true)
    expect(await contagens(app)).toEqual(antes)

    for (const destino of ['adicionar-documentos', 'financeiro', 'movimentacoes', 'patrimonio', 'patrimonio-carteira', 'performance', 'patrimonio-proventos', 'patrimonio-fluxo-renda', 'pendencias', 'configuracoes', 'home']) await escolher(page, destino)
    await escolher(page, 'configuracoes') // cabeçalho com CTA, caso mais apertado
    for (const [w, h] of [[900, 600], [1240, 850], [1440, 900], [1920, 1080], [2560, 1440], [3440, 1440]]) {
      await app.evaluate(({ BrowserWindow }, [largura, altura]) => BrowserWindow.getAllWindows()[0]!.setContentSize(largura!, altura!), [w!, h!])
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(w)
      const cabecalho = await page.locator('.app-header').boundingBox()
      expect(cabecalho!.height).toBe(68)
      await expect(page.getByTestId('botao-ir-para')).toBeInViewport()
      await expect(page.getByTestId('botao-ocultar-valores')).toBeInViewport()
      await expect(page.getByTestId('app-header-adicionar-documentos')).toBeInViewport()
      await abrir(page)
      const dialogo = await page.getByTestId('paleta-navegacao').boundingBox()
      expect(dialogo!.x).toBeGreaterThanOrEqual(0); expect(dialogo!.x + dialogo!.width).toBeLessThanOrEqual(w!)
      expect(dialogo!.y + dialogo!.height).toBeLessThanOrEqual(h!)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      const evidencias = process.env.AUREON_CTRLK_EVIDENCIAS
      if (evidencias && [900, 1440, 3440].includes(w!)) {
        mkdirSync(evidencias, { recursive: true })
        await page.screenshot({ path: path.join(evidencias, `paleta-${w}.png`) }) // perfil vazio, somente nomes públicos
      }
      await page.keyboard.press('Escape')
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900))
    for (const zoom of [1.25, 1.5]) {
      await app.evaluate(({ BrowserWindow }, fator) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(fator), zoom)
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(Math.round(1440 / zoom))
      // Configurações já tem largura intrínseca maior a 125%, mesmo sem o novo botão.
      // A paleta deve caber no viewport sem ampliar esse layout preexistente.
      const larguraAntes = await page.evaluate(() => document.documentElement.scrollWidth)
      await abrir(page)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(larguraAntes)
      const limites = await page.getByTestId('paleta-navegacao').boundingBox()
      const viewport = await page.evaluate(() => ({ largura: innerWidth, altura: innerHeight }))
      expect(limites!.x).toBeGreaterThanOrEqual(0)
      expect(limites!.x + limites!.width).toBeLessThanOrEqual(viewport.largura)
      expect(limites!.y + limites!.height).toBeLessThanOrEqual(viewport.altura)
      await expect(page.getByRole('combobox', { name: 'Pesquisar telas' })).toBeInViewport()
      await expect(page.getByRole('button', { name: 'Fechar navegação rápida' })).toBeInViewport()
      await page.keyboard.press('Escape')
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1))
  } finally { await app.close() }
})

test('Tour, gavetas, PIN de configuração e rascunho após blur são exclusivos; cancelar não perde o recorte', async () => {
  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('botao-ir-para')).toBeEnabled()
    await page.getByTestId('botao-tour').click()
    await expect(page.getByTestId('tour-passo')).toBeVisible()
    await page.keyboard.press('Control+k'); await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await escolher(page, 'financeiro')
    await page.getByTestId('despesas-ajuda').click()
    await expect(page.getByTestId('gaveta-ajuda')).toBeVisible()
    await page.keyboard.press('Control+k'); await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await escolher(page, 'configuracoes')
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    await page.getByTestId('pin-ativar').click()
    await page.getByTestId('botao-ir-para').click()
    await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await page.getByTestId('pin-cancelar').click()
    await page.getByTestId('config-aba-categorias').click()
    await page.getByTestId('categorias-nova').click()
    const campo = page.getByTestId('categorias-nova-categoria')
    await campo.fill('Rascunho sintético')
    await page.getByRole('heading', { name: 'Configurações', exact: true }).click()
    await page.keyboard.press('Control+k')
    await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await page.getByTestId('botao-ir-para').click()
    await expect(campo).toHaveValue('Rascunho sintético')
    await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await campo.clear()
    await abrir(page); await page.keyboard.press('Escape')
  } finally { await app.close() }
})

test('recorte e classificação no produto real: Esc preserva categoria e editor após blur; sem importação', async () => {
  const app = await lancar()
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home-primeiro-passo')).toBeVisible()
    // Preparação explícita de dados 100% sintéticos no banco descartável, sem parser/reimportação.
    await app.evaluate((_e, arquivo) => {
      const DB = (globalThis as unknown as { __ctrlKDB: typeof import('better-sqlite3') }).__ctrlKDB
      const db = new DB(arquivo)
      try {
        db.transaction(() => {
          const agora = '2026-03-01T00:00:00.000Z', doc = 'ctrl-k-documento-sintetico'
          db.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, 'Exemplo sintético')
          const proc = db.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'banco-a', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid
          const reg = db.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid
          const item = db.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid
          const payload = JSON.stringify({ data: '2026-03-10', descricaoLancamento: 'Consumo sintético', detalheLancamento: null, identificadorDocumentoBanco: null, direcaoDeclarada: null })
          const id = db.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', -5000, ?, ?, 2026, 3)").run(item, payload, agora).lastInsertRowid
          db.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, tipo_economico, categoria, subcategoria, atualizado_em, origem) VALUES (?, 'Despesa', 'Moradia', 'Aluguel', ?, 'manual')").run(id, agora)
        })()
      } finally { db.close() }
    }, path.join(base, 'dados/teste.db'))
    await escolher(page, 'financeiro')
    await expect(page.getByTestId('financeiro-resumo')).toBeVisible()
    await page.getByTestId('financeiro-despesas-categoria').getByRole('button', { name: /Moradia/ }).first().click()
    await expect(page.getByTestId('despesas-detalhe-categoria')).toBeVisible()
    await estabilizar(app)
    const antes = await contagens(app)
    await abrir(page); await page.keyboard.press('Escape')
    await expect(page.getByTestId('despesas-detalhe-categoria')).toBeVisible()
    await abrir(page, 'Resumo do mês'); await page.keyboard.press('Enter')
    await expect(page.getByTestId('despesas-detalhe-categoria')).toBeVisible()
    expect(await contagens(app)).toEqual(antes)
    await escolher(page, 'movimentacoes')
    await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
    await page.locator('[data-testid^="classificacao-editar-"]').first().click()
    const editor = page.locator('[data-testid^="classificacao-form-"]').first()
    await expect(editor).toBeVisible()
    await page.getByRole('heading', { name: 'Despesas', exact: true }).click()
    await page.keyboard.press('Control+k'); await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await page.getByTestId('botao-ir-para').click()
    await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await expect(editor).toBeVisible()
  } finally { await app.close() }
})

test('PIN e transição de abertura impedem Ctrl+K até a entrada concluída', async () => {
  test.setTimeout(90_000)
  let app = await lancar()
  let pin = randomInt(100000, 999999).toString()
  try {
    let page = await app.firstWindow()
    await expect(page.getByTestId('botao-ir-para')).toBeEnabled()
    // Só configura um PIN efêmero no cofre descartável, sem expor código/valor.
    expect(await page.evaluate(async (valor) => (await window.aureon.privacidade.criarPin(valor)).ok, pin)).toBe(true)
    await app.close()
    app = await lancar(true)
    page = await app.firstWindow()
    await expect(page.getByTestId('abertura-entrar')).toBeEnabled({ timeout: 20_000 })
    await page.keyboard.press('Control+k')
    await expect(page.getByTestId('paleta-navegacao')).toHaveCount(0)
    await page.getByTestId('abertura-entrar').click()
    await page.getByTestId('abertura-pin-campo').fill(pin)
    await page.keyboard.press('Enter')
    pin = ''
    // O gate de saindo também é provado diretamente no teste da Raiz.
    await expect(page.getByTestId('abertura')).toHaveCount(0, { timeout: 20_000 })
    await page.keyboard.press('Control+k')
    await expect(page.getByTestId('paleta-navegacao')).toBeVisible()
    await page.keyboard.press('Escape')
  } finally { pin = ''; await app.close() }
})
