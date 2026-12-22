import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { abrirGavetaCompetencia, abrirGavetaFontes, abrirSecoesPatrimonio, fecharGavetaPatrimonio, irParaPatrimonio } from './helpers-patrimonio.js'

/**
 *  No Electron REAL: o usuário declara a competência, vê a competência declarada, corrige pela interface com confirmação das
 * consequências, o histórico é preservado, os totais são recalculados, a correção sobrevive ao reinício, um conflito de versão é recusado
 * e dois snapshots Ativos na mesma competência não são somados. % sintéticos; banco/perfil descartáveis.
 */
let tempDir: string
test.beforeEach(() => { tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-p101-')); mkdirSync(path.join(tempDir, 'dados')) })
test.afterEach(() => { try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* temporário */ } })

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const dbPath = () => path.join(tempDir, 'dados', 'p101.db')
async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'profile')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(tempDir, 'roaming'), LOCALAPPDATA: path.join(tempDir, 'local') }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}
const consultar = <T>(sql: string): T[] => { const d = new Database(dbPath(), { readonly: true }); try { return d.prepare(sql).all() as T[] } finally { d.close() } }

async function importar(page: Page, arquivos: string[]) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivos)
  await expect(page.getByTestId('documento-item')).toHaveCount(arquivos.length)
  await expect.poll(async () => (await page.getByTestId('documento-estado').allInnerTexts()).filter((t) => /organizado|competência|mês/i.test(t)).length, { timeout: 60_000 }).toBe(arquivos.length)
}

test('Declarar, corrigir pela interface (confirmação, histórico, totais, reinício, conflito) e proteção contra snapshots repetidos', async () => {
  test.setTimeout(240_000)
  const bytesA = construirAtivosSintetico(), bytesB = construirAtivosSintetico({ comColunasInes: true })
  const arqA = path.join(tempDir, 'Ativos A 31-03.xls'), arqB = path.join(tempDir, 'Ativos B 31-03.xls')
  writeFileSync(arqA, bytesA); writeFileSync(arqB, bytesB)
  const idB = identificarDocumentoFisico(bytesB).id

  let { app, page } = await abrir()
  try {
    await importar(page, [arqA, arqB])
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    // O mês não informado abre na gaveta da faixa de pendências.
    await abrirGavetaCompetencia(page)
    // Declara MARÇO para os dois (a mesma competência, sem titular comprovado) pelos formulários de "Competência não informada".
    for (const nome of ['Ativos A 31-03.xls', 'Ativos B 31-03.xls']) {
      const cartao = page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').filter({ hasText: nome })
      await cartao.getByLabel('Ano do documento').selectOption('2026')
      await cartao.getByLabel('Mês do documento').selectOption('3')
      await cartao.getByRole('button', { name: 'Confirmar mês' }).click()
      await expect(cartao).toHaveCount(0)
    }
    await fecharGavetaPatrimonio(page)
    // Dois snapshots Ativos na mesma competência, sem titular: o total NÃO é somado.
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('resumo-carteira-snapshots-repetidos')).toBeVisible()
    await expect(page.getByTestId('resumo-carteira-patrimonio-total')).toHaveCount(0)

    // A competência declarada fica visível e corrigível (gaveta Fontes e documentos).
    await abrirGavetaFontes(page)
    const secao = page.getByTestId('competencias-declaradas')
    await expect(secao).toContainText('Ativos B 31-03.xls')
    await expect(page.getByTestId(`competencia-declarada-${idB}-mes`)).toHaveText('Março de 2026')

    // Corrige B para Abril: seleção → revisão com as consequências → confirmação (nada acontece antes de confirmar).
    await page.getByTestId(`competencia-declarada-${idB}-corrigir`).click()
    await page.getByTestId('competencia-editor-mes').selectOption('4')
    await expect(page.getByTestId('competencia-editor-revisar')).toBeEnabled()
    await page.getByTestId('competencia-editor-revisar').click()
    const confirmacao = page.getByTestId('competencia-editor-confirmacao')
    await expect(confirmacao).toContainText('Março de 2026')
    await expect(confirmacao).toContainText('Abril de 2026')
    await expect(confirmacao).toContainText('Nenhum dado é apagado')
    expect(consultar<{ mes: number }>(`SELECT mes FROM competencia_declarada WHERE documento_fisico_id='${idB}'`)[0]!.mes).toBe(3) // ainda não aplicou
    const entidadesAntes = consultar<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo='posicao-observada'")[0]!.n
    await page.getByTestId('competencia-editor-confirmar').click()

    await expect(page.getByTestId(`competencia-declarada-${idB}-mes`)).toHaveText('Abril de 2026')
    await expect(page.getByTestId('resumo-carteira-snapshots-repetidos')).toHaveCount(0) // cada mês voltou a ter um único snapshot
    await expect(page.getByTestId('resumo-carteira-patrimonio-total')).toBeVisible()
    expect(consultar<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo='posicao-observada'")[0]!.n).toBe(entidadesAntes) // nenhuma duplicação
    // Histórico preservado (decisão anterior + nova).
    await page.getByTestId(`competencia-declarada-${idB}-historico-toggle`).click()
    await expect(page.getByTestId(`competencia-declarada-${idB}-historico`)).toContainText('Março de 2026 → Abril de 2026')
    expect(consultar<{ n: number }>(`SELECT COUNT(*) n FROM competencia_declarada_historico WHERE documento_fisico_id='${idB}'`)[0]!.n).toBe(2)
  } finally { await app.close() }

  // Reinício: a correção persiste.
  ;({ app, page } = await abrir())
  try {
    await irParaPatrimonio(page)
    await abrirSecoesPatrimonio(page)
    await abrirGavetaFontes(page)
    await expect(page.getByTestId(`competencia-declarada-${idB}-mes`)).toHaveText('Abril de 2026')
    // Conflito de versão: outra ação altera a competência depois que o usuário abriu o editor → a confirmação é recusada, sem sobrescrever.
    await page.getByTestId(`competencia-declarada-${idB}-corrigir`).click()
    await page.getByTestId('competencia-editor-mes').selectOption('6')
    await page.getByTestId('competencia-editor-revisar').click()
    await page.evaluate(async (id) => window.aureon.patrimonio.declararCompetencia({ documentoFisicoId: id, versaoEsperada: 2, periodo: { ano: 2026, mes: 5 } }), idB)
    await page.getByTestId('competencia-editor-confirmar').click()
    await expect(page.getByTestId('competencia-editor-aviso').or(page.getByTestId(`competencia-declarada-${idB}-mes`))).toBeVisible()
    await expect(page.getByTestId(`competencia-declarada-${idB}-mes`)).toHaveText('Maio de 2026') // vale a decisão mais recente; a do conflito NÃO foi aplicada
    expect(consultar<{ mes: number; versao: number }>(`SELECT mes, versao FROM competencia_declarada WHERE documento_fisico_id='${idB}'`)[0]).toEqual({ mes: 5, versao: 3 })
  } finally { await app.close() }
})
