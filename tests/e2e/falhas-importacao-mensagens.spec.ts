import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import officeCrypto from 'officecrypto-tool'
import { construirFaturaC6Sintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import Database from 'better-sqlite3'

/**
 * E2E Electron real — falhas de importação distintas devem produzir mensagens DIFERENTES e úteis,
 * nunca uma movimentação parcial nem um total apresentado como confirmado na ausência de dado. LOCALAPPDATA
 * isolado (nunca a credencial real do desenvolvedor); documentos sintéticos, nenhum dado real.
 *
 * Limitação deliberada, fora do escopo desta fatia (nunca decidida silenciosamente): "formato totalmente
 * desconhecido" e "formato de uma instituição conhecida mas variante física não suportada" (ex.: o .xls
 * legado do C6, caracterizado à parte) hoje compartilham a MESMA mensagem (`Este tipo de documento ainda
 * não é suportado pelo Aureon.`) — ambas são honestas e concretas ("não consigo ler isto"), e diferenciá-las
 * exigiria o pipeline reconhecer estruturas PARCIAIS de cada formato (risco de "quase reconhecer" um formato
 * errado), o que estão faz. As duas mensagens realmente distintas e testadas aqui são as que mudam
 * a AÇÃO que o usuário precisa tomar. O caminho de senha incorreta é coberto diretamente no teste
 * unitário do desbloqueador; o E2E depende de DPAPI, que pode estar indisponível no runner gerenciado.
 */
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

let tempDir: string
let localAppData: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-falhas-'))
  localAppData = path.join(tempDir, 'AppData')
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
  }
})

async function abrir(dbPath: string): Promise<{ app: ElectronApplication; window: Page }> {
  const userData = path.join(tempDir, 'electron-user-data')
  const app = await electron.launch({
    // Switch nativo comprova o perfil efetivo fora do userData real; --no-sandbox/--disable-gpu são
    // exclusivos do processo E2E neste ambiente gerenciado, nunca do executável de produção.
    args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${userData}`, mainEntry],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, LOCALAPPDATA: localAppData }
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function numerosDaHome(window: Page) {
  await window.getByTestId('nav-home').click()
  await expect(window.locator('[data-testid="home-vazio"], [data-testid="home-decisoes"]').first()).toBeVisible({ timeout: 15_000 })
  // Nenhum documento aceito nesta prova: os contadores REAIS do processo principal ficam iguais antes/depois das rejeições (nunca movimentação
  // parcial, nunca zero confirmado).: a Home não fica mais muda — as recusas aparecem como decisão, sem nenhum número financeiro.
  const r = await window.evaluate(() => (globalThis as unknown as { aureon: { home: { resumo: () => Promise<{ movimentacoesConfirmadas: number; posicoesConfirmadas: number }> } } }).aureon.home.resumo())
  return { movimentacoes: r.movimentacoesConfirmadas, posicoes: r.posicoesConfirmadas }
}

async function importarEVerEstado(window: Page, caminho: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  // Filtra pelo nome do arquivo — a lista acumula um item por importação nesta sessão, `.first()` pegaria
  // sempre o primeiro já adicionado, nunca o desta chamada.
  const item = window.getByTestId('documento-item').filter({ hasText: path.basename(caminho) })
  await expect(item.getByTestId('documento-estado')).toBeVisible({ timeout: 15_000 })
  return item.getByTestId('documento-estado')
}

/** O lote terminou com recusa por senha, então o aviso central aparece e bloqueia a tela; a pessoa escolhe "Cadastrar depois" e segue. */
async function adiarAviso(alvo: Page) {
  await alvo.getByTestId('aviso-protegidos-depois').click({ timeout: 30_000 })
  await expect(alvo.getByTestId('aviso-protegidos')).toHaveCount(0)
}

test('Electron real: formato não suportado e credencial ausente têm mensagens distintas; nenhum número da Home muda e as recusas são avisadas', async () => {
  test.setTimeout(90_000)
  const dbPath = path.join(tempDir, 'e2e-falhas-mensagens.db')
  const { app, window } = await abrir(dbPath)
  try {
    const antesHome = await numerosDaHome(window)

    // 1) Formato totalmente desconhecido — nenhuma senha, nenhuma estrutura reconhecida.
    const arquivoDesconhecido = path.join(tempDir, 'desconhecido.txt')
    writeFileSync(arquivoDesconhecido, 'isto não é nenhum formato que o Aureon conhece')
    const estadoDesconhecido = await importarEVerEstado(window, arquivoDesconhecido)
    await expect(estadoDesconhecido).toHaveText('Este tipo de documento ainda não é suportado pelo Aureon.')
    const mensagemFormato = await estadoDesconhecido.innerText()

    // 2) Documento protegido (C6 Fatura sintética) SEM credencial cadastrada — mensagem sobre CREDENCIAL AUSENTE.
    const senhaCorreta = 'senha-correta-000'
    const bytesSemCifra = await construirFaturaC6Sintetica({ linhas: [] })
    const bytesCifrados = officeCrypto.encrypt(Buffer.from(bytesSemCifra), { password: senhaCorreta })
    const arquivoProtegidoSemCredencial = path.join(tempDir, 'protegido-sem-credencial.xlsx')
    writeFileSync(arquivoProtegidoSemCredencial, bytesCifrados)
    const estadoSemCredencial = await importarEVerEstado(window, arquivoProtegidoSemCredencial)
    await expect(estadoSemCredencial).toHaveText('Não foi possível acessar a credencial necessária para abrir este documento.')
    await adiarAviso(window)
    const mensagemCredencial = await estadoSemCredencial.innerText()
    expect(mensagemCredencial).not.toBe(mensagemFormato)

    // Nenhuma rejeição moveu qualquer número da Home — nunca movimentação parcial, nunca zero
    // confirmado no lugar de "nada aconteceu".
    const depoisHome = await numerosDaHome(window)
    expect(depoisHome).toEqual(antesHome)
    expect(antesHome).toEqual({ movimentacoes: 0, posicoes: 0 })
    await expect(window.getByTestId('home-decisao-documentosRecusados')).toContainText('2 documentos foram recusados')

    // Nenhuma rejeição vazou detalhe técnico para a tela.
    const textoTela = await window.locator('body').innerText()
    expect(textoTela).not.toMatch(/\[object Object\]|R\$\s*NaN/)
  } finally {
    await app.close()
  }
})

test('Electron real: lote é serial, falha isolada não interrompe o seguinte e reimportação não duplica', async () => {
  test.setTimeout(90_000)
  const dbPath = path.join(tempDir, 'e2e-lote-falha.db')
  const { app, window } = await abrir(dbPath)
  try {
    const invalido = path.join(tempDir, 'nao-suportado.txt')
    writeFileSync(invalido, 'formato deliberadamente não suportado')
    const valido = path.join(tempDir, 'extrato-valido.xlsx')
    const bytes = await construirBancoASintetico([
      LINHA_SALDO_ANTERIOR,
      ['02/03/2026', 'COMPRA TESTE LOTE', 'DETALHE', '123', '-50,00', 'Saída']
    ])
    writeFileSync(valido, bytes)

    await window.getByTestId('nav-adicionar-documentos').click()
    await window.getByTestId('input-arquivo').setInputFiles([invalido, valido])
    await expect(window.getByTestId('progresso-importacao')).toHaveText('Importação concluída · 2 de 2 arquivos com desfecho', { timeout: 30_000 })
    const itens = window.getByTestId('documento-item')
    await expect(itens.nth(0).getByTestId('documento-estado')).toHaveText('Este tipo de documento ainda não é suportado pelo Aureon.')
    await expect(itens.nth(1).getByTestId('documento-estado')).toContainText('Documento organizado')

    const antes = new Database(dbPath, { readonly: true })
    const snapshotAntes = {
      docs: (antes.prepare('SELECT COUNT(*) n FROM documento_fisico').get() as { n: number }).n,
      itens: (antes.prepare('SELECT COUNT(*) n FROM item_proposto').get() as { n: number }).n,
      entidades: (antes.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n,
      centavos: (antes.prepare('SELECT COALESCE(SUM(valor_principal_centavos), 0) n FROM entidade_definitiva').get() as { n: number }).n
    }
    antes.close()
    expect(snapshotAntes).toEqual({ docs: 1, itens: 1, entidades: 1, centavos: -5000 })

    await window.getByTestId('input-arquivo').setInputFiles(valido)
    await expect(window.getByTestId('progresso-importacao')).toHaveText('Importação concluída · 3 de 3 arquivos com desfecho', { timeout: 30_000 })
    await expect(itens.nth(2).getByTestId('documento-reaproveitado')).toBeVisible()

    const depois = new Database(dbPath, { readonly: true })
    const snapshotDepois = {
      docs: (depois.prepare('SELECT COUNT(*) n FROM documento_fisico').get() as { n: number }).n,
      itens: (depois.prepare('SELECT COUNT(*) n FROM item_proposto').get() as { n: number }).n,
      entidades: (depois.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n,
      centavos: (depois.prepare('SELECT COALESCE(SUM(valor_principal_centavos), 0) n FROM entidade_definitiva').get() as { n: number }).n
    }
    depois.close()
    expect(snapshotDepois).toEqual(snapshotAntes)
  } finally {
    await app.close()
  }
})
