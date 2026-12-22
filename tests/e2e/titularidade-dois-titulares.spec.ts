import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import { abrirGavetaFontes, abrirSecoesPatrimonio, fecharGavetaAberta, irParaPatrimonio } from './helpers-patrimonio.js'

/**
 * Titularidade titulares A e B (teste curto, banco/perfil DESCARTÁVEIS, % sintéticos): duas fontes sem titular → o usuário declara
 * titulares A e B (nunca inferido) → totais individuais corretos → Consolidado = titular A + titular B e idêntico ao de antes (sem dupla contagem) → persiste após reiniciar.
 */
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-rt-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })
const abrir = () => electron.launch({
  args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(base, 'dados', 'a.db'), APPDATA: path.join(base, 'r'), LOCALAPPDATA: path.join(base, 'l'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'x.json') }
})
const xlsx = (conta: typeof CONTA_SINTETICA_A, saldo: number) => construirBtgSintetico({
  incluirReceita: false, incluirContaCorrente: true,
  linhasPosicao: [{ codigo: 'TEST3', acao: 'ACAO TESTE ON', qtde: 10, precoFechamento: saldo / 10, precoMedio: saldo / 10, saldoBruto: saldo }],
  linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [{ data: '2026-05-01', descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 10 }]),
  capa: { ...conta, titular: 'Pessoa Sintetica', periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }
})
const total = (p: Page) => p.getByTestId('resumo-carteira-fonte-BTG-total')
const num = (t: string) => Number(t.replace(/[^\d,]/g, '').replace(',', '.'))
async function vincular(page: Page, rotulo: string, titular: string) {
  await abrirGavetaFontes(page)
  try { await vincularNaGaveta(page, rotulo, titular) } finally { await fecharGavetaAberta(page) }
}
async function vincularNaGaveta(page: Page, rotulo: string, titular: string) {
  const sec = page.getByTestId('titularidade')
  await sec.getByLabel(`Selecionar ${rotulo}`).check()
  const escolha = page.getByTestId('titularidade-escolha')
  if ((await escolha.locator(`option[value="${titular}"]`).count()) > 0) await escolha.selectOption(titular)
  else { await escolha.selectOption({ label: 'Outro nome…' }); await page.getByTestId('titularidade-outro-nome').fill(titular) }
  await page.getByTestId('titularidade-revisar').click()
  await page.getByTestId('titularidade-confirmar').click()
  await expect(page.getByTestId('titularidade-aviso')).toContainText('Titularidade registrada')
}

test('titulares A e B: declaração pelo usuário, totais individuais, Consolidado sem dupla contagem e persistência após reiniciar', async () => {
  test.setTimeout(240_000)
  const a = path.join(base, 'BTG conta A maio.xlsx'), b = path.join(base, 'BTG conta B maio.xlsx')
  writeFileSync(a, await xlsx(CONTA_SINTETICA_A, 1000)); writeFileSync(b, await xlsx(CONTA_SINTETICA_B, 500))
  let app = await abrir()
  let consolidado = 0, eduardo = 0, ines = 0
  try {
    const page = await app.firstWindow(); await page.waitForLoadState('domcontentloaded')
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser = page.waitForEvent('filechooser'); await page.getByRole('button', { name: 'Selecionar documentos' }).click(); await (await chooser).setFiles([a, b])
    await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(2)
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    // titularidade desconhecida: nada é inferido — sem vínculo não existe visão por titular
    await abrirGavetaFontes(page)
    await expect(page.getByTestId('titularidade-nota')).toContainText('2 fontes estão sem titular comprovado')
    await fecharGavetaAberta(page)
    await expect(page.getByTestId('patrimonio-abas-titular')).toHaveCount(0)
    consolidado = num(await total(page).innerText())
    expect(consolidado).toBeGreaterThan(0)

    await vincular(page, 'Conta BTG 1', 'Eduardo')
    await vincular(page, 'Conta BTG 2', 'Ines')
    await abrirGavetaFontes(page)
    await expect(page.getByTestId('titularidade-nota')).not.toContainText('sem titular comprovado')
    await fecharGavetaAberta(page)
    await page.getByTestId('filtro-titular-Eduardo').click(); await expect(page.getByTestId('filtro-titular-Eduardo')).toHaveAttribute('aria-pressed', 'true'); await expect.poll(async () => num(await total(page).innerText())).not.toBe(consolidado); eduardo = num(await total(page).innerText())
    await page.getByTestId('filtro-titular-Ines').click(); await expect(page.getByTestId('filtro-titular-Ines')).toHaveAttribute('aria-pressed', 'true'); await expect.poll(async () => num(await total(page).innerText())).not.toBe(eduardo); ines = num(await total(page).innerText())
    await page.getByTestId('filtro-titular-consolidado').click()
    await expect.poll(async () => num(await total(page).innerText()), 'Consolidado idêntico ao de antes dos vínculos').toBe(consolidado)
    expect(eduardo, 'Eduardo ≠ Ines (valores distintos por titular)').not.toBe(ines)
    expect(Math.round((eduardo + ines) * 100) / 100, 'Consolidado = Eduardo + Ines (sem dupla contagem)').toBe(consolidado)
    console.log(`TITULARIDADE eduardo=${eduardo} ines=${ines} consolidado=${consolidado}`)
  } finally { await app.close() }

  app = await abrir() // reinício
  try {
    const page = await app.firstWindow(); await page.waitForLoadState('domcontentloaded')
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await expect(page.getByTestId('filtro-titular-Eduardo')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('filtro-titular-Eduardo').click(); await expect.poll(async () => num(await total(page).innerText())).toBe(eduardo)
    await page.getByTestId('filtro-titular-Ines').click(); await expect.poll(async () => num(await total(page).innerText())).toBe(ines)
    await page.getByTestId('filtro-titular-consolidado').click(); await expect.poll(async () => num(await total(page).innerText())).toBe(consolidado)
  } finally { await app.close() }
})
