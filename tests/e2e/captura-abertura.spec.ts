import { test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * Captura da tela inicial para REVISÃO VISUAL (não é teste de regressão): só roda com AUREON_CAPTURA_SAIDA apontando uma pasta.
 * Perfil, banco e LOCALAPPDATA descartáveis; o PIN é sintético, ativado pela própria interface e apagado junto com a pasta temporária.
 * AUREON_CAPTURA_PREFIXO nomeia os arquivos; AUREON_CAPTURA_COMPLETA=1 inclui PIN, erro, inclinação e outros tamanhos de janela.
 */
const SAIDA = process.env['AUREON_CAPTURA_SAIDA']
const PREFIXO = process.env['AUREON_CAPTURA_PREFIXO'] ?? 'tela'
const COMPLETA = process.env['AUREON_CAPTURA_COMPLETA'] === '1'
test.skip(!SAIDA, 'captura manual: defina AUREON_CAPTURA_SAIDA')

test('captura da tela inicial', async () => {
  test.setTimeout(240_000)
  const base = mkdtempSync(path.join(tmpdir(), 'aureon-captura-'))
  mkdirSync(path.join(base, 'dados'))
  const lancar = (): Promise<ElectronApplication> => electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_BOAS_VINDAS: 'sim', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'a.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json') }
  })
  mkdirSync(SAIDA!, { recursive: true })
  const foto = (page: import('@playwright/test').Page, nome: string) => page.screenshot({ path: path.join(SAIDA!, `${PREFIXO}-${nome}.png`) })
  try {
    let app = await lancar()
    let page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByTestId('abertura-secundario').waitFor()
    await page.waitForTimeout(3500) // animações de entrada concluídas
    await foto(page, '1-inicial')
    if (!COMPLETA) { await app.close(); return }

    // ativa um PIN sintético pela interface (sem PIN o card entra direto)
    await page.getByTestId('abertura-entrar').click()
    await page.locator('.app-content__corpo[data-tela="home"]').waitFor({ timeout: 20_000 })
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    await foto(page, '6-configuracoes-pin-inativo')
    await page.getByTestId('pin-ativar').click()
    await page.getByTestId('pin-novo').fill('482915')
    await page.getByTestId('pin-confirmar').fill('482915')
    await foto(page, '7-configuracoes-ativar')
    await page.getByTestId('pin-confirmar-acao').click()
    await page.getByTestId('pin-codigo').waitFor()
    await foto(page, '7b-configuracoes-codigo-recuperacao')
    await page.getByTestId('pin-codigo-guardei').check()
    await page.getByTestId('pin-codigo-concluir').click()
    await page.getByTestId('pin-estado').waitFor()
    await foto(page, '8-configuracoes-pin-ativo')
    await app.close()

    app = await lancar()
    page = await app.firstWindow()
    for (const [w, h] of [[1280, 800], [900, 600], [1920, 1080]] as const) {
      await page.setViewportSize({ width: w, height: h })
      await page.reload()
      await page.getByTestId('abertura-entrar').waitFor({ timeout: 20_000 })
      await page.waitForTimeout(3200)
      if (w === 1280) {
        const caixa = (await page.getByTestId('abertura-entrar').boundingBox())!
        await page.mouse.move(caixa.x + caixa.width * 0.94, caixa.y + caixa.height * 0.1, { steps: 8 })
        await page.waitForTimeout(800)
        await foto(page, '3-gravitate-topo-direita')
        await page.mouse.move(caixa.x + caixa.width * 0.06, caixa.y + caixa.height * 0.9, { steps: 8 })
        await page.waitForTimeout(800)
        await foto(page, '3b-gravitate-baixo-esquerda')
        await page.mouse.move(5, 5, { steps: 6 })
        await page.waitForTimeout(900)
      }
      await foto(page, `2-inicial-com-pin-${w}x${h}`)
      await page.getByTestId('abertura-entrar').click()
      await page.getByTestId('abertura-pin-campo').waitFor()
      await page.waitForTimeout(700)
      await foto(page, `4a-pin-vazio-${w}x${h}`)
      if (w === 1280) {
        await page.getByTestId('abertura-pin-campo').fill('4829')
        await foto(page, '4b-pin-4-digitos')
        await page.getByTestId('abertura-pin-campo').fill('482915')
        await foto(page, '4c-pin-6-digitos')
        await page.getByTestId('abertura-pin-campo').fill('111111')
        await page.getByTestId('abertura-pin-entrar').click()
        await page.getByTestId('abertura-pin-erro').filter({ hasText: 'incorreto' }).waitFor()
        await page.waitForTimeout(400)
        await foto(page, '5-pin-incorreto')
        await page.getByTestId('abertura-pin-campo').fill('111112'); await page.getByTestId('abertura-pin-entrar').click(); await page.waitForTimeout(500)
        await page.getByTestId('abertura-pin-campo').fill('111113'); await page.getByTestId('abertura-pin-entrar').click()
        await page.getByTestId('abertura-pin-erro').filter({ hasText: 'Aguarde' }).waitFor()
        await foto(page, '5b-pin-espera')
      }
    }
    await app.close()
  } finally {
    try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ }
  }
})
