import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * PIN de privacidade + Tilt Card no Electron REAL. Perfil, banco e LOCALAPPDATA (onde o DPAPI guarda o verificador) descartáveis e compartilhados entre
 * as aberturas de um teste (reabrir = reabrir o aplicativo do usuário). Nunca toca dado real. O PIN usado aqui é sintético e só existe em memória do teste.
 */
const PIN = '482915'
const NOVO = '73019284'
const SAIDA = process.env['AUREON_CAPTURA_SAIDA']
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-pin-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const lancar = (extra: Record<string, string> = {}): Promise<ElectronApplication> => electron.launch({
  args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_BOAS_VINDAS: 'sim', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'a.db'), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json'), ...extra }
})
const abrir = async (app: ElectronApplication): Promise<Page> => {
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 800 })
  return page
}
const card = (p: Page) => p.getByTestId('abertura-entrar')
const campo = (p: Page) => p.getByTestId('abertura-pin-campo')
const homeVisivel = (p: Page) => p.locator('.app-content__corpo[data-tela="home"]')
const arquivoPin = () => path.join(base, 'local', 'AureonFinancePortfolioDev', 'secrets', 'pin-privacidade.dpapi')
const sentinelaPin = () => path.join(base, 'local', 'AureonFinancePortfolioDev', 'secrets', 'pin-privacidade.ativo')

/** Entra pelo card (sem PIN) e ativa o PIN em Configurações (anotando o código de recuperação, mostrado uma única vez); fecha o app e devolve o código. */
async function ativarPin(pin = PIN): Promise<string> {
  let codigo = ''
  const app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })
    await card(page).click()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    await page.getByTestId('pin-ativar').click()
    await page.getByTestId('pin-novo').fill(pin)
    await page.getByTestId('pin-confirmar').fill(pin)
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-codigo')).toBeVisible()
    codigo = (await page.getByTestId('pin-codigo').innerText()).trim()
    expect(codigo).toMatch(/^[A-HJ-NP-Z2-9]{5}(-[A-HJ-NP-Z2-9]{5}){3}$/)
    await expect(page.getByTestId('pin-codigo-concluir')).toBeDisabled() // só sai depois de confirmar que guardou
    await page.getByTestId('pin-codigo-guardei').check()
    await page.getByTestId('pin-codigo-concluir').click()
    await expect(page.getByTestId('pin-estado')).toHaveText('PIN ativo')
    await expect(page.getByTestId('pin-codigo')).toHaveCount(0)
    await semVazioEntreEstadoEAcoes(page)
  } finally { await app.close() }
  expect(existsSync(arquivoPin())).toBe(true)
  expect(existsSync(arquivoPin() + '.bak')).toBe(true) // cópia de segurança junto
  return codigo
}

/**
 * , medido no layout REAL a 1366×768 (a resolução do notebook de teste): o estado "PIN ativo" ocupa só a sua linha e os botões vêm logo abaixo. Antes da
 * correção o parágrafo media 192 px de altura (a base flex de 12rem virava altura dentro da coluna).
 */
async function semVazioEntreEstadoEAcoes(page: Page) {
  const tamanho = page.viewportSize()
  await page.setViewportSize({ width: 1366, height: 768 })
  const m = await page.getByTestId('configuracoes-pin').evaluate((el) => {
    const estado = el.querySelector('[data-testid="pin-estado"]')!.getBoundingClientRect()
    const acoes = el.querySelector('.pin-config__acoes')!.getBoundingClientRect()
    return { altura: estado.height, vao: acoes.top - estado.bottom }
  })
  expect(m.altura, 'altura do estado do PIN').toBeLessThan(48)
  expect(m.vao, 'vão entre o estado e os botões').toBeLessThan(24)
  if (tamanho) await page.setViewportSize(tamanho)
}

/** Digita o PIN e confirma. */
async function digitarPin(page: Page, pin: string, como: 'enter' | 'botao' = 'botao') {
  await campo(page).fill(pin)
  if (como === 'enter') await campo(page).press('Enter')
  else await page.getByTestId('abertura-pin-entrar').click()
}

test('SEM PIN: a tela inicial tem "Clique no card", o botão ENTRAR fixo saiu e o clique entra direto, sem pedir nada', async () => {
  const app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })
    await expect(page.getByTestId('abertura-estado')).toHaveText('Pronto para começar')
    await expect(page.getByTestId('abertura-dica')).toHaveText('Clique no card')
    expect(await page.getByRole('button', { name: /^ENTRAR$/ }).count()).toBe(0)
    await card(page).click()
    await expect(page.getByTestId('abertura-pin-campo')).toHaveCount(0)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    await expect(page.getByTestId('pin-estado')).toHaveText('PIN desativado')
  } finally { await app.close() }
})

test('PIN ativo: reiniciar pede o PIN; ANTES do desbloqueio o IPC é recusado; PIN errado não abre; espera progressiva; o certo abre; recarregar depois não pede de novo', async () => {
  test.setTimeout(180_000)
  await ativarPin()
  const app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })

    // IPC bloqueado no processo principal antes do desbloqueio (não depende da tela)
    const recusas = await page.evaluate(async () => {
      const w = window as unknown as { aureon: { db: { health: () => Promise<unknown> }; documentos: { listarOrganizados: (i: unknown) => Promise<unknown> } } }
      const tentar = async (f: () => Promise<unknown>) => { try { await f(); return 'executou' } catch (e) { return (e as Error).message } }
      return [await tentar(() => w.aureon.db.health()), await tentar(() => w.aureon.documentos.listarOrganizados({}))]
    })
    for (const r of recusas) expect(r).toContain('app-bloqueado')

    // card → transição → "DIGITE SEU PIN"
    await card(page).click()
    await expect(page.getByTestId('abertura-card')).toHaveAttribute('data-etapa', 'pin', { timeout: 5000 })
    await expect(page.getByTestId('abertura-pin-titulo')).toHaveText('DIGITE SEU PIN')
    await expect(campo(page)).toHaveAttribute('type', 'password')
    await expect(campo(page)).toBeFocused()
    await expect(homeVisivel(page)).toHaveCount(0)
    if (SAIDA) { mkdirSync(SAIDA, { recursive: true }); await page.waitForTimeout(600); await page.screenshot({ path: path.join(SAIDA, 'depois-2-pin.png') }) }

    // PIN errado ×3: incorreto, incorreto, incorreto + espera; o app não abre
    await digitarPin(page, '111111')
    await expect(page.getByTestId('abertura-pin-erro')).toHaveText('PIN incorreto.')
    await digitarPin(page, '111112', 'enter')
    await expect(page.getByTestId('abertura-pin-erro')).toHaveText('PIN incorreto.')
    await digitarPin(page, '111113')
    await expect(page.getByTestId('abertura-pin-erro')).toContainText('Aguarde')
    await expect(page.getByTestId('abertura-pin-entrar')).toBeDisabled()
    await expect(homeVisivel(page)).toHaveCount(0)

    // recarregar antes de desbloquear NÃO é atalho
    await page.reload()
    await expect(card(page)).toBeVisible({ timeout: 20_000 })
    await expect(homeVisivel(page)).toHaveCount(0)
    await card(page).click()
    await expect(campo(page)).toBeVisible({ timeout: 5000 })

    // durante a espera até o PIN certo é recusado; depois dela, o certo abre (Enter confirma)
    await page.waitForTimeout(6000)
    await digitarPin(page, PIN, 'enter')
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('abertura')).toHaveCount(0)

    // IPC liberado e recarregar depois de desbloquear não pede o PIN
    expect(await page.evaluate(() => (window as unknown as { aureon: { db: { health: () => Promise<{ ok?: boolean }> } } }).aureon.db.health().then(() => 'ok'))).toBe('ok')
    await page.reload()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('abertura')).toHaveCount(0)
  } finally { await app.close() }
})

test('espera por tentativas SOBREVIVE a reiniciar o aplicativo; teclado: Enter no card abre o campo e Enter confirma', async () => {
  test.setTimeout(180_000)
  await ativarPin()
  let app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeFocused({ timeout: 20_000 })
    await page.keyboard.press('Enter')
    await expect(campo(page)).toBeFocused({ timeout: 5000 })
    for (const errado of ['100001', '100002', '100003']) { await campo(page).fill(errado); await page.keyboard.press('Enter'); await page.waitForTimeout(250) }
    await expect(page.getByTestId('abertura-pin-erro')).toContainText('Aguarde')
  } finally { await app.close() }
  app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeVisible({ timeout: 20_000 })
    await card(page).click()
    await campo(page).fill(PIN)
    await campo(page).press('Enter')
    await expect(page.getByTestId('abertura-pin-erro')).toContainText(/Aguarde|Muitas tentativas/) // reiniciar não zerou a espera
    await expect(homeVisivel(page)).toHaveCount(0)
    await page.waitForTimeout(6500)
    await campo(page).fill(PIN)
    await campo(page).press('Enter')
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
  } finally { await app.close() }
})

test('alterar e desativar exigem o PIN atual; o PIN antigo deixa de valer e, desativado, o app abre direto', async () => {
  test.setTimeout(240_000)
  await ativarPin()
  let app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })
    await card(page).click()
    await digitarPin(page, PIN)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    // alterar com PIN atual errado: recusado
    await page.getByTestId('pin-alterar').click()
    await page.getByTestId('pin-atual').fill('999999')
    await page.getByTestId('pin-novo').fill(NOVO)
    await page.getByTestId('pin-confirmar').fill(NOVO)
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-erro')).toContainText('PIN atual incorreto')
    await page.getByTestId('pin-cancelar').click()
    // alterar com o PIN atual certo
    await page.getByTestId('pin-alterar').click()
    await page.getByTestId('pin-atual').fill(PIN)
    await page.getByTestId('pin-novo').fill(NOVO)
    await page.getByTestId('pin-confirmar').fill(NOVO)
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-sucesso')).toContainText('PIN alterado')
  } finally { await app.close() }

  app = await lancar()
  try {
    const page = await abrir(app)
    await card(page).click()
    await digitarPin(page, PIN) // o antigo não vale mais
    await expect(page.getByTestId('abertura-pin-erro')).toHaveText('PIN incorreto.')
    await digitarPin(page, NOVO)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    await page.getByTestId('pin-desativar').click()
    await page.getByTestId('pin-atual').fill(NOVO)
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-estado')).toHaveText('PIN desativado')
  } finally { await app.close() }
  expect(existsSync(arquivoPin())).toBe(false)
  expect(existsSync(arquivoPin() + '.bak')).toBe(false)
  expect(existsSync(sentinelaPin())).toBe(false)

  app = await lancar() // sem PIN: reabre direto pelo card
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })
    await card(page).click()
    await expect(page.getByTestId('abertura-pin-campo')).toHaveCount(0)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
  } finally { await app.close() }
})

test('Tilt Card (evade): perto da borda o card AFUNDA na direção do cursor, volta ao repouso ao sair e NÃO inclina enquanto o PIN é digitado', async () => {
  test.setTimeout(180_000)
  await ativarPin()
  const app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })
    await page.waitForTimeout(2500) // entradas animadas concluídas
    const corpo = page.locator('.tilt-card__corpo')
    const ang = () => corpo.evaluate((el) => { const m = /rotateX\((-?[\d.]+)deg\) rotateY\((-?[\d.]+)deg\) scale\(([\d.]+)\)/.exec((el as HTMLElement).style.transform); return m ? { rx: +m[1]!, ry: +m[2]!, s: +m[3]! } : null })
    const caixa = (await card(page).boundingBox())!

    expect(await ang()).toBeNull() // repouso
    expect(await page.locator('.tilt-card').evaluate((el) => (el as HTMLElement).style.perspective)).toBe('1200px')
    await page.mouse.move(caixa.x + caixa.width * 0.96, caixa.y + caixa.height * 0.08, { steps: 8 })
    await page.waitForTimeout(700)
    const a = (await ang())!
    expect(a.rx, 'cursor no topo: o topo afunda (rotateX > 0)').toBeGreaterThan(4)
    expect(a.ry, 'cursor à direita: a direita afunda (rotateY > 0)').toBeGreaterThan(4)
    expect(Math.max(Math.abs(a.rx), Math.abs(a.ry)), 'inclinação contida (≤ 8°)').toBeLessThanOrEqual(8)
    expect(a.s).toBeGreaterThan(1)
    expect(await card(page).getAttribute('data-etapa')).toBe('cartao')
    if (SAIDA) { mkdirSync(SAIDA, { recursive: true }); await page.screenshot({ path: path.join(SAIDA, 'depois-3-inclinado.png') }) }

    await page.mouse.move(5, 5, { steps: 6 }) // sai do card
    await page.waitForTimeout(1200)
    expect(await ang(), 'volta suavemente ao repouso').toBeNull()

    // clicar no card leva ao PIN; ali a inclinação é desligada
    await card(page).click({ position: { x: caixa.width * 0.95, y: caixa.height * 0.1 } })
    await expect(campo(page)).toBeVisible({ timeout: 5000 })
    await page.mouse.move(caixa.x + caixa.width * 0.9, caixa.y + caixa.height * 0.1, { steps: 6 })
    await page.waitForTimeout(700)
    expect(await ang(), 'sem inclinação enquanto digita o PIN').toBeNull()
    await expect(page.locator('.tilt-card')).toHaveAttribute('data-ativo', 'nao')
  } finally { await app.close() }
})

test('movimento reduzido: o card não inclina e a troca para o PIN é imediata', async () => {
  test.setTimeout(120_000)
  await ativarPin()
  const app = await lancar()
  try {
    const page = await abrir(app)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.reload()
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })
    await page.waitForTimeout(1500)
    const caixa = (await card(page).boundingBox())!
    await page.mouse.move(caixa.x + caixa.width * 0.96, caixa.y + caixa.height * 0.08, { steps: 8 })
    await page.waitForTimeout(600)
    expect(await page.locator('.tilt-card__corpo').evaluate((el) => (el as HTMLElement).style.transform)).toBe('')
    await card(page).click()
    await expect(campo(page)).toBeVisible({ timeout: 1500 })
  } finally { await app.close() }
})

// ───────────── privacidade ANTES do desbloqueio (revisão final) ─────────────

test('BLOQUEADO: TODA função da ponte window.aureon que chama o processo principal é recusada com "app-bloqueado" (enumeração completa)', async () => {
  test.setTimeout(180_000)
  await ativarPin()
  const app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })
    const varrer = () => page.evaluate(async () => {
      type Fn = (...a: unknown[]) => unknown
      const raiz = (window as unknown as { aureon: Record<string, Record<string, Fn>> }).aureon
      // Sem ativação nem portão, só a recepção e o PIN respondem antes do desbloqueio.
      const PERMITIDOS = new Set(['app.consumirAbertura', 'privacidade.estado', 'privacidade.desbloquear', 'privacidade.criarPin', 'privacidade.alterarPin', 'privacidade.desativarPin', 'privacidade.recuperarPin', 'privacidade.novoCodigoRecuperacao'])
      const saida: Array<{ chamada: string; resultado: string }> = []
      for (const [ns, grupo] of Object.entries(raiz)) {
        for (const [nome, fn] of Object.entries(grupo)) {
          const id = ns + '.' + nome
          if (typeof fn !== 'function' || PERMITIDOS.has(id)) continue
          try {
            const r = fn()
            if (r && typeof (r as Promise<unknown>).then === 'function') {
              try { await Promise.race([r as Promise<unknown>, new Promise((_, rej) => setTimeout(() => rej(new Error('pendente')), 3000))]); saida.push({ chamada: id, resultado: 'executou' }) }
              catch (e) { saida.push({ chamada: id, resultado: (e as Error).message.includes('app-bloqueado') ? 'bloqueado' : 'falhou:' + (e as Error).message.slice(0, 80) }) }
            } else saida.push({ chamada: id, resultado: 'sincrona' })
          } catch (e) { saida.push({ chamada: id, resultado: 'lancou:' + (e as Error).message.slice(0, 80) }) }
        }
      }
      return saida
    })
    const bloqueado = await varrer()
    expect(bloqueado.length, 'a enumeração encontrou a ponte').toBeGreaterThan(20)
    const naoBloqueadas = bloqueado.filter((x) => x.resultado !== 'bloqueado')
    // só funções que NÃO chamam o processo principal (assinatura de eventos) podem ser síncronas; qualquer outra coisa é vazamento
    expect(naoBloqueadas.filter((x) => x.resultado !== 'sincrona'), JSON.stringify(naoBloqueadas)).toEqual([])
    for (const s of naoBloqueadas) expect(s.chamada, 'função síncrona esperada: só assinatura de evento').toMatch(/^(ocrAssistido\.on[A-Z]|documentos\.on[A-Z]|baseConhecimento\.aoMudar$)/)
    expect(bloqueado.filter((x) => x.resultado === 'bloqueado').length).toBeGreaterThan(20)
  } finally { await app.close() }
})

test('BLOQUEADO: a janela não sai do aplicativo (arrastar/navegar para arquivo local é impedido, nenhuma janela nova) e sem a variável de boas-vindas a tela de PIN AINDA aparece', async () => {
  test.setTimeout(120_000)
  await ativarPin()
  const app = await lancar({ AUREON_BOAS_VINDAS: '' }) // sem "sim": só o PIN pode exigir a tela
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeVisible({ timeout: 20_000 })
    await expect(homeVisivel(page)).toHaveCount(0)
    // lê o estado direto no processo principal (a navegação cancelada deixa o rastreamento de navegação do Playwright em espera)
    const estado = () => app.evaluate(async ({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      return { url: wc.getURL(), cartao: await wc.executeJavaScript('!!document.querySelector("[data-testid=abertura-entrar]")'), janelas: BrowserWindow.getAllWindows().length }
    })
    const antes = await estado()
    expect(antes.cartao).toBe(true)
    void page.evaluate(() => { window.location.href = 'file:///C:/Windows/win.ini' }).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 1500))
    const aposNavegar = await estado()
    expect(aposNavegar.url).toBe(antes.url) // o arquivo local NÃO foi carregado
    expect(aposNavegar.cartao).toBe(true) // a tela de PIN continua
    void page.evaluate(() => { window.open('about:blank') }).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 800))
    expect((await estado()).janelas).toBe(1) // nenhuma janela nova
    await page.reload() // recarregar continua permitido
    await expect(card(page)).toBeVisible({ timeout: 20_000 })
  } finally { await app.close() }
})

// ───────────── recuperação por código e integridade do arquivo (ajustes finais) ─────────────

const esqueci = (p: Page) => p.getByTestId('abertura-esqueci')
async function preencherRecuperacao(page: Page, codigo: string, pin: string, repetir = pin) {
  await page.getByTestId('abertura-codigo-campo').fill(codigo)
  await page.getByTestId('abertura-novo-pin').fill(pin)
  await page.getByTestId('abertura-novo-pin2').fill(repetir)
  await page.getByTestId('abertura-recuperar-enviar').click()
}

test('"Esqueci meu PIN": código errado não abre; código certo define PIN novo, mostra o NOVO código uma vez e entra; o PIN antigo e o código antigo deixam de valer', async () => {
  test.setTimeout(240_000)
  const codigoOriginal = await ativarPin()
  let app = await lancar()
  let codigoNovo = ''
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeEnabled({ timeout: 20_000 })
    await card(page).click()
    await expect(campo(page)).toBeVisible({ timeout: 5000 })
    await esqueci(page).click()
    await expect(page.getByTestId('abertura-recuperar-titulo')).toHaveText('RECUPERAR PIN')
    await expect(page.getByTestId('abertura-card')).toHaveAttribute('data-etapa', 'recuperar')
    if (SAIDA) { mkdirSync(SAIDA, { recursive: true }); await page.waitForTimeout(600); await page.screenshot({ path: path.join(SAIDA, 'final-2-recuperar.png') }) }
    // código errado: não abre
    await preencherRecuperacao(page, 'AAAAA-BBBBB-CCCCC-DDDDD', NOVO)
    await expect(page.getByTestId('abertura-pin-erro')).toContainText('Código incorreto')
    await expect(homeVisivel(page)).toHaveCount(0)
    // código certo (digitado em minúsculas e sem hífens): redefine
    await preencherRecuperacao(page, codigoOriginal.toLowerCase().replace(/-/g, ''), NOVO)
    await expect(page.getByTestId('abertura-codigo-novo')).toBeVisible({ timeout: 10_000 })
    codigoNovo = (await page.getByTestId('abertura-codigo-novo').innerText()).trim()
    expect(codigoNovo).toMatch(/^[A-HJ-NP-Z2-9]{5}(-[A-HJ-NP-Z2-9]{5}){3}$/)
    expect(codigoNovo).not.toBe(codigoOriginal)
    await expect(homeVisivel(page)).toHaveCount(0) // ainda não entrou: falta confirmar que guardou o código
    if (SAIDA) { await page.waitForTimeout(700); await page.screenshot({ path: path.join(SAIDA, 'final-3-codigo-novo.png') }) }
    await expect(page.getByTestId('abertura-codigo-continuar')).toBeDisabled()
    await page.getByTestId('abertura-codigo-guardei').check()
    await page.getByTestId('abertura-codigo-continuar').click()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
  } finally { await app.close() }

  app = await lancar()
  try {
    const page = await abrir(app)
    await card(page).click()
    await digitarPin(page, PIN) // o PIN antigo não vale
    await expect(page.getByTestId('abertura-pin-erro')).toHaveText('PIN incorreto.')
    await esqueci(page).click()
    await preencherRecuperacao(page, codigoOriginal, '11112222') // o código antigo foi invalidado
    await expect(page.getByTestId('abertura-pin-erro')).toContainText('Código incorreto')
    await page.waitForTimeout(100)
    await page.getByTestId('abertura-recuperar-voltar').click()
    await digitarPin(page, NOVO) // o PIN novo vale (a espera ainda não começou: 2 falhas)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
  } finally { await app.close() }
})

test('espera por tentativas na recuperação sobrevive a reiniciar; o app continua bloqueado', async () => {
  test.setTimeout(180_000)
  const codigo = await ativarPin()
  let app = await lancar()
  try {
    const page = await abrir(app)
    await card(page).click()
    await esqueci(page).click()
    for (const errado of ['AAAAA-AAAAA-AAAAA-AAAAA', 'BBBBB-BBBBB-BBBBB-BBBBB', 'CCCCC-CCCCC-CCCCC-CCCCC']) {
      await preencherRecuperacao(page, errado, NOVO)
      await expect(page.getByTestId('abertura-pin-erro')).toContainText(/Código incorreto|Muitas tentativas/)
      await page.waitForTimeout(250)
    }
    await expect(page.getByTestId('abertura-pin-erro')).toContainText('Aguarde')
    await expect(page.getByTestId('abertura-recuperar-enviar')).toBeDisabled()
  } finally { await app.close() }
  app = await lancar()
  try {
    const page = await abrir(app)
    await card(page).click()
    await esqueci(page).click()
    await preencherRecuperacao(page, codigo, NOVO) // o código CERTO, mas ainda em espera
    await expect(page.getByTestId('abertura-pin-erro')).toContainText(/Aguarde|Muitas tentativas/)
    await expect(homeVisivel(page)).toHaveCount(0)
    await page.waitForTimeout(6500)
    await preencherRecuperacao(page, codigo, NOVO)
    await expect(page.getByTestId('abertura-codigo-novo')).toBeVisible({ timeout: 10_000 })
  } finally { await app.close() }
})

test('INTEGRIDADE: principal corrompido ou ausente é reparado pela cópia válida; sem cópia válida o PIN continua configurado e o app BLOQUEADO (nunca abre)', async () => {
  test.setTimeout(240_000)
  await ativarPin()
  const { writeFileSync, readFileSync, rmSync: rm } = await import('node:fs')
  const tentarEntrarComPin = async (app: ElectronApplication, pin: string) => {
    const page = await abrir(app)
    await card(page).click()
    await digitarPin(page, pin)
    return page
  }

  // 1) principal corrompido + cópia válida → repara e o PIN valida
  writeFileSync(arquivoPin(), Buffer.from('corrompido de verdade'))
  let app = await lancar()
  try {
    const page = await tentarEntrarComPin(app, PIN)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
  } finally { await app.close() }
  expect(readFileSync(arquivoPin()).equals(readFileSync(arquivoPin() + '.bak'))).toBe(true) // principal reconstituído

  // 2) principal ausente + cópia válida → PIN segue ativo (não desativa) e o principal volta
  rm(arquivoPin())
  app = await lancar()
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeVisible({ timeout: 20_000 }) // pede o PIN mesmo sem o arquivo principal
    await card(page).click()
    await expect(campo(page)).toBeVisible({ timeout: 5000 })
    await digitarPin(page, PIN)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
  } finally { await app.close() }
  expect(existsSync(arquivoPin())).toBe(true)

  // 3) principal E cópia corrompidos → bloqueado, mensagem clara, nada abre (nem o PIN certo), nada é sobrescrito
  writeFileSync(arquivoPin(), Buffer.from('lixo 1'))
  writeFileSync(arquivoPin() + '.bak', Buffer.from('lixo 2'))
  app = await lancar()
  try {
    const page = await tentarEntrarComPin(app, PIN)
    await expect(page.getByTestId('abertura-pin-erro')).toHaveText('Não foi possível verificar o PIN neste perfil do Windows.')
    await expect(homeVisivel(page)).toHaveCount(0)
    const recusa = await page.evaluate(async () => { try { await (window as unknown as { aureon: { db: { health: () => Promise<unknown> } } }).aureon.db.health(); return 'executou' } catch (e) { return (e as Error).message } })
    expect(recusa).toContain('app-bloqueado')
  } finally { await app.close() }
  expect(readFileSync(arquivoPin()).toString()).toBe('lixo 1')

  // 4) os dois arquivos APAGADOS (a sentinela fica): continua bloqueado; só a sentinela sozinha não desbloqueia
  rm(arquivoPin()); rm(arquivoPin() + '.bak')
  expect(existsSync(sentinelaPin())).toBe(true)
  app = await lancar({ AUREON_BOAS_VINDAS: '' })
  try {
    const page = await abrir(app)
    await expect(card(page)).toBeVisible({ timeout: 20_000 })
    await expect(homeVisivel(page)).toHaveCount(0)
    await card(page).click()
    await digitarPin(page, PIN)
    await expect(page.getByTestId('abertura-pin-erro')).toHaveText('Não foi possível verificar o PIN neste perfil do Windows.')
  } finally { await app.close() }
})

test('"Gerar novo código de recuperação" (Configurações): exige o PIN atual; mostra o código uma vez; o código anterior morre na hora e o novo recupera depois de reiniciar', async () => {
  test.setTimeout(240_000)
  const codigoAntigo = await ativarPin()
  let app = await lancar()
  let codigoNovo = ''
  try {
    const page = await abrir(app)
    await card(page).click()
    await digitarPin(page, PIN)
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    await page.getByTestId('pin-novo-codigo').click()
    // PIN atual errado: recusado, nenhum código aparece
    await page.getByTestId('pin-atual').fill('999999')
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-erro')).toContainText('PIN atual incorreto')
    await expect(page.getByTestId('pin-codigo')).toHaveCount(0)
    // PIN certo: código novo, exibido uma vez
    await page.getByTestId('pin-atual').fill(PIN)
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-codigo')).toBeVisible()
    codigoNovo = (await page.getByTestId('pin-codigo').innerText()).trim()
    expect(codigoNovo).toMatch(/^[A-HJ-NP-Z2-9]{5}(-[A-HJ-NP-Z2-9]{5}){3}$/)
    expect(codigoNovo).not.toBe(codigoAntigo)
    await expect(page.getByTestId('pin-codigo-concluir')).toBeDisabled()
    if (SAIDA) { mkdirSync(SAIDA, { recursive: true }); await page.screenshot({ path: path.join(SAIDA, 'final-9-novo-codigo.png') }) }
    await page.getByTestId('pin-codigo-guardei').check()
    await page.getByTestId('pin-codigo-concluir').click()
    await expect(page.getByTestId('pin-sucesso')).toContainText('Novo código de recuperação gerado')
    await expect(page.getByTestId('pin-codigo')).toHaveCount(0) // nunca mais é mostrado
    await expect(page.getByTestId('pin-estado')).toHaveText('PIN ativo')
  } finally { await app.close() }

  app = await lancar()
  try {
    const page = await abrir(app)
    await card(page).click()
    await esqueci(page).click()
    await preencherRecuperacao(page, codigoAntigo, NOVO) // o código anterior foi invalidado
    await expect(page.getByTestId('abertura-pin-erro')).toContainText('Código incorreto')
    await expect(homeVisivel(page)).toHaveCount(0)
    await preencherRecuperacao(page, codigoNovo, NOVO) // o novo recupera
    await expect(page.getByTestId('abertura-codigo-novo')).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('abertura-codigo-guardei').check()
    await page.getByTestId('abertura-codigo-continuar').click()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 20_000 })
  } finally { await app.close() }
})
