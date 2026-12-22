import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import { irParaPatrimonio, irParaProventos } from './helpers-patrimonio.js'

/**
 *  (auditoria independente de 11/11/2026) — Electron REAL, banco/perfil descartáveis e % SINTÉTICOS.
 * Provento (JCP) confirmado na gaveta de Patrimônio aparece em "Meus Proventos" na hora, sem fechar a gaveta nem trocar de aba.
 * Ativo classificado na gaveta aparece na composição na hora, com a gaveta aberta. Requer `npm run build`.
 */
const JCP = 'JUROS S/ CAPITAL S/ EMPRESA TESTE ON      NM - TEST3'
const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

let dir: string
let dbPath: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-ai01-02-'))
  dbPath = path.join(dir, 'aureon.db')
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // handle do SQLite no Windows; pasta temporária descartável
  }
})

async function lancar(): Promise<{ app: ElectronApplication; w: Page }> {
  const env: Record<string, string | undefined> = {
    ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
    AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json'), AUREON_SEM_CONFIG_PROJETO: 'true'
  }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`], env })
  const w = await app.firstWindow()
  await w.waitForLoadState('domcontentloaded')
  await w.setViewportSize({ width: 1600, height: 1000 })
  return { app, w }
}

async function importar(w: Page, arquivo: string) {
  await w.getByTestId('nav-adicionar-documentos').click()
  await w.getByTestId('input-arquivo').setInputFiles(arquivo)
  const item = w.getByTestId('documento-item').filter({ hasText: path.basename(arquivo) }).last()
  await expect(item.getByTestId('documento-estado')).not.toContainText(/Aguardando|Organizando/, { timeout: 60_000 })
  return item
}

test('JCP confirmado na gaveta aparece em Meus Proventos na hora, com a gaveta aberta, e concorda com a tabela anual', async () => {
  test.setTimeout(240_000)
  const bytes = await construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [{ data: '2026-05-10', descricao: JCP, valor: 12.53 }]),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: br('2026-05-01'), periodoFim: br('2026-05-31'), emitidoEm: '01/06/26 10:00' }
  })
  const arquivo = path.join(dir, 'btg-jcp.xlsx')
  writeFileSync(arquivo, bytes)

  const { app, w } = await lancar()
  try {
    await importar(w, arquivo)
    await irParaProventos(w)
    await expect(w.getByTestId('meus-proventos-sem-creditos')).toBeVisible({ timeout: 20_000 })
    await expect(w.getByTestId('faixa-jcp')).toBeVisible({ timeout: 20_000 })
    // Com o JCP aguardando qualificação a tela NÃO pode afirmar que os extratos não trazem créditos.
    await expect(w.getByTestId('meus-proventos-sem-creditos')).toHaveAttribute('data-estado', 'aguardando-qualificacao', { timeout: 20_000 })
    await expect(w.getByTestId('meus-proventos-aguardando-qualificacao')).toContainText('1 crédito de JCP identificado')
    await expect(w.getByTestId('meus-proventos')).not.toContainText('não trazem créditos')
    if (process.env['AUREON_CAPTURAS_QF']) await w.screenshot({ path: path.join(process.env['AUREON_CAPTURAS_QF'], '20-rf02-proventos-aguardando-qualificacao.png') })

    // decisão tomada DENTRO da gaveta, que permanece aberta até o fim das conferências
    await w.getByTestId('faixa-jcp').click()
    const gaveta = w.locator('aside.gaveta')
    await expect(gaveta).toBeVisible()
    const confirmar = gaveta.locator('[data-testid^="renda-pendente-qualificacao-"][data-testid$="-confirmar"]')
    const ref = (await confirmar.getAttribute('data-testid'))!.replace('renda-pendente-qualificacao-', '').replace('-confirmar', '')
    await gaveta.getByTestId(`renda-pendente-qualificacao-${ref}-aluguel`).check()
    await gaveta.getByTestId(`renda-pendente-qualificacao-${ref}-motivo`).selectOption('emprestadas')
    await confirmar.click()

    // com a gaveta ABERTA: a pendência some, a faixa zera e Meus Proventos já mostra o crédito
    await expect(gaveta.getByTestId('renda-pendente-qualificacao')).toHaveCount(0, { timeout: 15_000 })
    await expect(w.getByTestId('meus-proventos-total')).toContainText('12,53', { timeout: 10_000 })
    await expect(w.getByTestId('meus-proventos-sem-creditos')).toHaveCount(0)
    await expect(w.getByTestId('meus-proventos-grupo-Dividendos-natureza-JurosSobreCapital')).toContainText('JCP')
    await expect(w.getByTestId('faixa-jcp')).toHaveCount(0)

    // fechar não perde a decisão; a tela concorda
    await w.keyboard.press('Escape')
    await expect(gaveta).toHaveCount(0)
    await expect(w.getByTestId('meus-proventos-total')).toContainText('12,53')
    await expect(w.getByTestId('proventos-resultado')).toContainText('12,53')
  } finally {
    await app.close()
  }

  const s2 = await lancar()
  try {
    await irParaProventos(s2.w)
    await expect(s2.w.getByTestId('meus-proventos-total')).toContainText('12,53', { timeout: 20_000 })
  } finally {
    await s2.app.close()
  }
})

test('Ativo classificado na gaveta aparece na composição na hora, com a gaveta aberta; fila e faixa concordam', async () => {
  test.setTimeout(240_000)
  const arquivo = path.join(dir, 'posicoes-sinteticas.xls')
  writeFileSync(arquivo, construirAtivosSintetico())

  const { app, w } = await lancar()
  try {
    const item = await importar(w, arquivo)
    const formulario = item.locator('[data-testid^="declarar-competencia-"]')
    await formulario.getByLabel('Ano do documento').selectOption('2026')
    await formulario.getByLabel('Mês do documento').selectOption('4')
    await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(item.getByTestId('competencia-declarada-confirmacao')).toBeVisible({ timeout: 15_000 })

    await irParaPatrimonio(w)
    const legenda = w.getByTestId('patrimonio-composicao-legenda')
    await expect(legenda).toContainText('Sem classificação', { timeout: 20_000 })
    await expect(legenda).not.toContainText('Crédito Privado')
    await expect(w.getByTestId('faixa-semclass')).toContainText('3 ativos')

    await w.getByTestId('faixa-semclass').click()
    const gaveta = w.locator('aside.gaveta')
    await expect(gaveta).toBeVisible()
    const linha = gaveta.locator('[data-testid^="fila-ativo-"]').filter({ hasText: 'CRA Pré Teste' })
    await linha.locator('[data-testid^="classificacao-patrimonial-editar-"]').click()
    await linha.locator('[data-testid^="classificacao-patrimonial-categoria-"]').selectOption({ label: 'Renda Fixa' })
    await linha.locator('[data-testid^="classificacao-patrimonial-subcategoria-"]').selectOption({ label: 'Crédito Privado' })
    await linha.locator('[data-testid^="classificacao-patrimonial-salvar-"]').click()

    // com a gaveta ABERTA: fila, faixa e composição já refletem a decisão
    await expect(w.getByTestId('faixa-semclass')).toContainText('2 ativos', { timeout: 15_000 })
    await expect(gaveta.locator('[data-testid^="fila-ativo-"]')).toHaveCount(2)
    await expect(legenda).toContainText('Crédito Privado', { timeout: 10_000 })
    await expect(legenda).toContainText('5.100,00')
    await expect(legenda).toContainText('26.929,47')
    await expect(gaveta).toBeVisible()

    await w.keyboard.press('Escape')
    await expect(gaveta).toHaveCount(0)
    await expect(legenda).toContainText('Crédito Privado')
    await expect(legenda).toContainText('26.929,47')
  } finally {
    await app.close()
  }

  const s2 = await lancar()
  try {
    await irParaPatrimonio(s2.w)
    await expect(s2.w.getByTestId('patrimonio-composicao-legenda')).toContainText('Crédito Privado', { timeout: 20_000 })
    await expect(s2.w.getByTestId('faixa-semclass')).toContainText('2 ativos')
  } finally {
    await s2.app.close()
  }
})
