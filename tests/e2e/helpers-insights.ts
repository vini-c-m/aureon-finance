import { resolverCarteirasSemTitular } from './helpers-patrimonio.js'
import { expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'

/** Capturas opcionais (só com AUREON_INSIGHTS_CAPTURAS apontando para uma pasta FORA do repositório; dados sintéticos). */
export async function capturar(page: Page, nome: string) {
  const pasta = process.env.AUREON_INSIGHTS_CAPTURAS
  if (pasta) await page.screenshot({ path: path.join(pasta, `${nome}.png`) })
}

async function importar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  const item = page.getByTestId('documento-item').filter({ hasText: path.basename(arquivo) })
  await expect(item.getByTestId('documento-estado')).toContainText('organizado', { timeout: 60_000 })
}

/**
 * Abre o Electron real com banco descartável e import% sintéticos (nenhum dado real, corpus ou credencial): conta com 3 meses
 * (Alimentação em mar/abr e Transporte em mai, classificadas pela UI como o usuário faz) e posições "Ativos" com o mês declarado (maio).
 * O chamador fecha o app.
 */
export async function abrirAppComDadosSinteticos(
  dir: string,
  /** `false`: deixa a carteira sem titular (maio fica incompleto) e PARA depois de importar — para provar o mês de abertura. */
  opcoes: { prepararMeses?: boolean } = {}
): Promise<{ app: ElectronApplication; page: Page; erros: string[] }> {
  const conta = path.join(dir, 'conta-sintetica.xlsx')
  const ativos = path.join(dir, 'posicoes-sinteticas.xls')
  writeFileSync(
    conta,
    await construirBancoASintetico([
      ['02/03/2026', 'Compra sintetica A', 'Estabelecimento sintetico', '', '-50,00', 'Saída'],
      ['03/03/2026', 'Entrada sintetica', 'Origem sintetica', '', '1.200,00', 'Entrada'],
      ['02/04/2026', 'Compra sintetica B', 'Estabelecimento sintetico', '', '-80,00', 'Saída'],
      ['03/04/2026', 'Entrada sintetica', 'Origem sintetica', '', '1.500,00', 'Entrada'],
      ['02/05/2026', 'Compra sintetica C', 'Estabelecimento sintetico', '', '-30,00', 'Saída'],
      ['03/05/2026', 'Entrada sintetica', 'Origem sintetica', '', '1.300,00', 'Entrada']
    ])
  )
  writeFileSync(ativos, construirAtivosSintetico())
  const app = await electron.launch({
    args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'profile')}`],
    env: {
      ...process.env,
      AUREON_TEST_MODE: 'true',
      AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'aureon.db'),
      APPDATA: path.join(dir, 'roaming'),
      LOCALAPPDATA: path.join(dir, 'local'),
      AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json'),
      AUREON_FILTRO_VIGENCIA_SANTANDER: '',
      AUREON_FILTRO_VIGENCIA_ITAU: '',
      AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: ''
    }
  })
  const erros: string[] = []
  const page = await app.firstWindow()
  page.on('console', (m) => m.type() === 'error' && erros.push(m.text()))
  page.on('pageerror', (e) => erros.push(e.message))
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 1000 })

  await importar(page, conta)
  await importar(page, ativos)
  const declarar = page.locator('[data-testid^="declarar-competencia-"]').first()
  await declarar.getByLabel('Ano do documento').selectOption('2026')
  await declarar.getByLabel('Mês do documento').selectOption('5')
  await declarar.getByRole('button', { name: 'Confirmar mês' }).click()
  await expect(declarar).not.toBeVisible()
  if (opcoes.prepararMeses === false) return { app, page, erros }
  // A Home e Despesas abrem no último mês COMPLETO; com a carteira sem titular, maio teria uma pendência do mês e a abertura seria em abril.
  // O cenário continua o mesmo (maio é o mês mais recente) resolvendo essa decisão como a pessoa faria.
  await resolverCarteirasSemTitular(page)

  await page.getByTestId('nav-movimentacoes').click()
  await page.getByTestId('aba-movimentacoes').click()
  await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
  // O mês é único no grupo Despesas: abre no mais recente (maio) e volta com ‹ para abril e março.
  for (const [mesRotulo, compraTexto, categoria] of [['Maio de 2026', 'Compra sintetica C', 'Transporte'], ['Abril de 2026', 'Compra sintetica B', 'Alimentacao'], ['Março de 2026', 'Compra sintetica A', 'Alimentacao']] as const) {
    await expect(page.getByTestId('financeiro-mes-atual')).toContainText(mesRotulo)
    const compra = page.locator('[data-testid^="movimentacao-"]').filter({ hasText: compraTexto }).filter({ has: page.locator('.movimentacoes__linha-principal') }).first()
    const id = (await compra.getAttribute('data-testid'))!.replace('movimentacao-', '')
    await page.getByTestId(`classificacao-editar-${id}`).click()
    await page.getByTestId(`classificacao-campo-${id}-categoria-valor`).fill(categoria)
    await page.getByTestId(`classificacao-salvar-${id}`).click()
    await expect(page.getByTestId(`classificacao-form-${id}`)).not.toBeVisible()
    if (mesRotulo !== 'Março de 2026') await page.getByTestId('financeiro-mes-anterior').click()
  }
  return { app, page, erros }
}
