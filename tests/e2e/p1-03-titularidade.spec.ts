import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import { abrirGavetaFontes, abrirSecoesPatrimonio, fecharGavetaAberta, irParaPatrimonio } from './helpers-patrimonio.js'

/**
 *  No Electron REAL: duas contas BTG sem titular comprovado → o usuário vincula UMA a um titular pela interface (com confirmação)
 * a visão individual passa a mostrá-la, o Consolidado não muda, corrige o vínculo, remove, o histórico guarda tudo, as decisões sobrevivem
 * ao reinício e ao backup/restauração em outra instalação. % sintéticos (nomes de titular fictícios); banco/perfil descartáveis.
 */
const ALFA = 'Titular Alfa'
const BETA = 'Titular Beta'
const SENHA = 'senha-do-backup-e2e-123'
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-p103-')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const dbDe = (pc: string) => path.join(base, pc, 'aureon.db')
async function abrir(pc: string, arquivoBackup: string): Promise<{ app: ElectronApplication; page: Page }> {
  mkdirSync(path.join(base, pc), { recursive: true })
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${path.join(base, `${pc}-perfil`)}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbDe(pc), AUREON_TEST_BACKUP_ARQUIVO: arquivoBackup, APPDATA: path.join(base, `${pc}-roaming`), LOCALAPPDATA: path.join(base, `${pc}-local`) }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}
const consultar = <T>(pc: string, sql: string): T[] => { const d = new Database(dbDe(pc), { readonly: true }); try { return d.prepare(sql).all() as T[] } finally { d.close() } }

async function xlsxBtg(conta: typeof CONTA_SINTETICA_A, saldo: number): Promise<Uint8Array> {
  return construirBtgSintetico({
    incluirReceita: false, incluirContaCorrente: true,
    linhasPosicao: [{ codigo: 'TEST3', acao: 'ACAO TESTE ON', qtde: 10, precoFechamento: saldo / 10, precoMedio: saldo / 10, saldoBruto: saldo }],
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [{ data: '2026-05-01', descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 10 }]),
    capa: { ...conta, titular: 'Pessoa Sintetica', periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }
  })
}
async function importar(page: Page, arquivos: string[]) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivos)
  await expect(page.getByTestId('documento-item')).toHaveCount(arquivos.length)
  await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(arquivos.length)
}

/** Seleciona, na tela de titularidade, a fonte cujo rótulo é `rotulo`, e aplica a decisão (revisar → confirmar). */
/** Mes e titular dos documentos moram na gaveta Fontes e documentos; abre, executa e fecha (clicar em outros controles exige a gaveta fechada). */
async function comFontes(page: Page, fn: () => Promise<void>): Promise<void> {
  await abrirGavetaFontes(page)
  try { await fn() } finally { await fecharGavetaAberta(page) }
}
async function vincular(page: Page, rotulo: string, titular: string) {
  await comFontes(page, () => vincularNaGaveta(page, rotulo, titular))
}
async function vincularNaGaveta(page: Page, rotulo: string, titular: string) {
  const sec = page.getByTestId('titularidade')
  await sec.getByLabel(`Selecionar ${rotulo}`).check()
  const escolha = page.getByTestId('titularidade-escolha')
  const conhecido = await escolha.locator(`option[value="${titular}"]`).count()
  if (conhecido > 0) await escolha.selectOption(titular)
  else { await escolha.selectOption({ label: 'Outro nome…' }); await page.getByTestId('titularidade-outro-nome').fill(titular) }
  await page.getByTestId('titularidade-revisar').click()
  const conf = page.getByTestId('titularidade-confirmacao')
  await expect(conf).toContainText(rotulo)
  await expect(conf).toContainText(titular)
  await expect(conf).toContainText('Consolidado não muda de valor')
  await page.getByTestId('titularidade-confirmar').click()
  await expect(page.getByTestId('titularidade-aviso')).toContainText('Titularidade registrada')
}
const rotuloDoTitular = (page: Page, titular: string | null) =>
  page.locator(`[data-testid^="titularidade-fonte-"]${titular === null ? '[data-titular=""]' : `[data-titular="${titular}"]`}`)
const totalBtg = (page: Page) => page.getByTestId('resumo-carteira-fonte-BTG-total')

test('Vincular conta BTG a um titular pela interface, corrigir, remover, histórico, reinício e backup/restauração', async () => {
  test.setTimeout(420_000)
  const arqA = path.join(base, 'BTG conta A maio.xlsx'), arqB = path.join(base, 'BTG conta B maio.xlsx')
  writeFileSync(arqA, await xlsxBtg(CONTA_SINTETICA_A, 1000)); writeFileSync(arqB, await xlsxBtg(CONTA_SINTETICA_B, 500))
  const arquivoBackup = path.join(base, 'Aureon-p103.aureonbak')

  let { app, page } = await abrir('A', arquivoBackup)
  let totalConsolidado: string
  try {
    await importar(page, [arqA, arqB])
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await abrirGavetaFontes(page)
    const sec = page.getByTestId('titularidade')
    await expect(sec).toBeVisible()
    await expect(page.getByTestId('titularidade-nota')).toContainText('2 fontes estão sem titular comprovado')
    await expect(sec.locator('[data-testid^="titularidade-fonte-"]')).toHaveCount(2)
    // Nenhum titular é inferido: sem vínculo não existe visão individual alguma.
    await expect(page.getByTestId('patrimonio-abas-titular')).toHaveCount(0)
    await expect(totalBtg(page)).toBeVisible()
    totalConsolidado = (await totalBtg(page).innerText()).trim()

    // Sem confirmação nada acontece: revisa e volta.
    await sec.getByLabel('Selecionar Conta BTG 1').check()
    await page.getByTestId('titularidade-escolha').selectOption({ label: 'Outro nome…' })
    await page.getByTestId('titularidade-outro-nome').fill(ALFA)
    await page.getByTestId('titularidade-revisar').click()
    await expect(page.getByTestId('titularidade-confirmacao')).toBeVisible()
    expect(consultar('A', 'SELECT * FROM titularidade_vinculo')).toHaveLength(0)
    await page.getByRole('button', { name: 'Voltar' }).click()
    await sec.getByLabel('Selecionar Conta BTG 1').uncheck()
    await fecharGavetaAberta(page)

    // Vincula a Conta BTG 1 → Alfa (confirmado).
    await vincular(page, 'Conta BTG 1', ALFA)
    expect(consultar('A', 'SELECT * FROM titularidade_vinculo')).toHaveLength(1)
    await comFontes(page, async () => {
      await expect(rotuloDoTitular(page, ALFA)).toHaveCount(1)
      await expect(rotuloDoTitular(page, null)).toHaveCount(1) // a outra conta segue sem titular
      await expect(page.getByTestId('titularidade-nota')).toContainText('1 fonte está sem titular comprovado')
    })

    // Visão individual: só a conta vinculada; o Consolidado é idêntico ao de antes (sem dupla contagem).
    await expect(page.getByTestId(`filtro-titular-${ALFA}`)).toBeVisible()
    await page.getByTestId(`filtro-titular-${ALFA}`).click()
    await expect(totalBtg(page)).not.toHaveText(totalConsolidado)
    const totalAlfa = (await totalBtg(page).innerText()).trim()
    await page.getByTestId('filtro-titular-consolidado').click()
    await expect(totalBtg(page)).toHaveText(totalConsolidado)
    expect(totalAlfa).not.toBe(totalConsolidado)

    // Corrige o vínculo (Alfa → Beta): a visão de Alfa some, a de Beta recebe.
    await vincular(page, 'Conta BTG 1', BETA)
    await expect(page.getByTestId(`filtro-titular-${BETA}`)).toBeVisible()
    await expect(page.getByTestId(`filtro-titular-${ALFA}`)).toHaveCount(0)
    await page.getByTestId(`filtro-titular-${BETA}`).click()
    await expect(totalBtg(page)).toHaveText(totalAlfa)
    await page.getByTestId('filtro-titular-consolidado').click()
    await expect(totalBtg(page)).toHaveText(totalConsolidado)

    // Histórico: vínculo + correção, com o titular anterior.
    await comFontes(page, async () => {
      await page.getByTestId('titularidade-historico-toggle').click()
      const hist = page.getByTestId('titularidade-historico')
      await expect(hist).toContainText(`sem titular → ${ALFA}`)
      await expect(hist).toContainText(`${ALFA} → ${BETA}`)
    })
    expect(consultar('A', 'SELECT * FROM titularidade_vinculo_historico')).toHaveLength(2)
  } finally { await app.close() }

  // Reinício: a decisão persiste; remover devolve a "sem titular" e preserva o histórico.
  ;({ app, page } = await abrir('A', arquivoBackup))
  try {
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await expect(page.getByTestId(`filtro-titular-${BETA}`)).toBeVisible()
    await comFontes(page, async () => {
      await expect(rotuloDoTitular(page, BETA)).toHaveCount(1)
      await page.getByTestId('titularidade').getByLabel('Selecionar Conta BTG 1').check()
      await page.getByTestId('titularidade-revisar-remocao').click()
      await expect(page.getByTestId('titularidade-confirmacao')).toContainText('Sem titular comprovado')
      await page.getByTestId('titularidade-confirmar').click()
      await expect(page.getByTestId('titularidade-aviso')).toContainText('Vínculo removido')
      await expect(rotuloDoTitular(page, null)).toHaveCount(2)
    })
    await expect(page.getByTestId('patrimonio-abas-titular')).toHaveCount(0)
    await expect(totalBtg(page)).toHaveText(totalConsolidado)
    expect(consultar('A', 'SELECT * FROM titularidade_vinculo_historico')).toHaveLength(3)
    // Reaplica Alfa para levar uma decisão ativa ao backup.
    await vincular(page, 'Conta BTG 2', ALFA)
    // Backup pela interface.
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-backup').click() // Seções em abas
    await page.getByTestId('backup-senha').fill(SENHA)
    await page.getByTestId('backup-confirmacao').fill(SENHA)
    await page.getByTestId('backup-criar').click()
    await expect(page.getByTestId('backup-sucesso')).toContainText('Backup criado e verificado', { timeout: 60_000 })
  } finally { await app.close() }

  // Outra instalação (perfil/chave diferentes): restaura e confirma que a titularidade e o histórico vieram junto, sem alterar os totais.
  ;({ app, page } = await abrir('B', arquivoBackup))
  try {
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-backup').click() // Seções em abas
    await page.getByTestId('backup-restaurar-senha').fill(SENHA)
    await page.getByTestId('backup-restaurar-escolher').click()
    await expect(page.getByTestId('backup-aviso-substituicao')).toBeVisible({ timeout: 60_000 })
    const saiu = new Promise<void>((resolve) => app.process().once('exit', () => resolve()))
    await page.getByTestId('backup-confirmar-restauracao').click()
    await expect(page.getByTestId('backup-reiniciando')).toBeVisible({ timeout: 90_000 })
    await saiu
  } catch (e) { await app.close().catch(() => undefined); throw e }
  ;({ app, page } = await abrir('B', arquivoBackup))
  try {
    expect(consultar('B', 'SELECT * FROM titularidade_vinculo')).toHaveLength(2)
    expect(consultar('B', 'SELECT * FROM titularidade_vinculo_historico')).toHaveLength(4)
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await expect(page.getByTestId(`filtro-titular-${ALFA}`)).toBeVisible()
    await page.getByTestId('filtro-titular-consolidado').click()
    await expect(totalBtg(page)).toHaveText(totalConsolidado)
  } finally { await app.close() }
})
