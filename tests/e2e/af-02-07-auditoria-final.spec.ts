import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { resolverCarteirasSemTitular } from './helpers-patrimonio.js'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/**
 *   (auditoria final independente, 10/11/2026) — Electron REAL, banco/perfil descartáveis e % SINTÉTICOS.
 * Reimportar documento com mês já declarado informa o mês e não pergunta de novo.: "Atualizar" do aviso global recupera Despesas depois do banco ocupado.
 * Orientação de categorias sem contradição.: sem siglas de arquitetura nos textos.: histórico em data/hora local. (está em `af-01-totais-apos-decisao`.)
 * Requer `npm run build`.
 */
let dir: string
let dbPath: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-af02-07-'))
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

const competencias = () => {
  const db = new Database(dbPath, { readonly: true })
  try {
    return {
      atuais: db.prepare('select ano, mes, versao from competencia_declarada').all() as Array<{ ano: number; mes: number; versao: number }>,
      historico: (db.prepare('select count(*) n from competencia_declarada_historico').get() as { n: number }).n
    }
  } finally {
    db.close()
  }
}

const extratoConta = () =>
  construirBancoASintetico([
    LINHA_SALDO_ANTERIOR,
    ['03/04/2026', 'Entrada sintetica', 'Origem sintetica', '50001', '10.500,00', 'Entrada'],
    ['10/04/2026', 'COMPRA LOTE SINTETICA', 'LOJA LOTE SINTETICA', '30000', '-300,00', 'Saída'],
    ['12/04/2026', 'Compra sintetica unica', 'Estabelecimento sintetico', '20001', '-812,41', 'Saída']
  ])

test('Reimportar documento com mês já declarado informa o mês vigente, não pergunta de novo e não regrava a decisão', async () => {
  test.setTimeout(240_000)
  const arquivo = path.join(dir, 'posicoes-sinteticas.xls')
  writeFileSync(arquivo, construirAtivosSintetico())

  const s1 = await lancar()
  try {
    const item = await importar(s1.w, arquivo)
    // primeira vez: o documento não informa o mês, então a pergunta é legítima
    const formulario = item.locator('[data-testid^="declarar-competencia-"]')
    await expect(formulario).toBeVisible()
    await formulario.getByLabel('Ano do documento').selectOption('2026')
    await formulario.getByLabel('Mês do documento').selectOption('4')
    await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(item.getByTestId('competencia-declarada-confirmacao')).toBeVisible({ timeout: 15_000 })
  } finally {
    await s1.app.close()
  }
  expect(competencias()).toEqual({ atuais: [{ ano: 2026, mes: 4, versao: 1 }], historico: 1 })

  // reiniciou e reapresentou os MESMOS bytes
  const s2 = await lancar()
  try {
    const w = s2.w
    const item = await importar(w, arquivo)
    await expect(item.getByTestId('documento-estado')).toContainText('já na base')
    await expect(item.getByTestId('competencia-ja-registrada')).toContainText('Mês deste documento: Abril de 2026')
    await expect(item.locator('[data-testid^="declarar-competencia-"]')).toHaveCount(0)
    await expect(item.getByRole('button', { name: 'Confirmar mês' })).toHaveCount(0)
    await expect(item).not.toContainText('este documento se refere a qual mês')
    // nada foi regravado só por reapresentar
    expect(competencias()).toEqual({ atuais: [{ ano: 2026, mes: 4, versao: 1 }], historico: 1 })
    // a edição é explícita e leva à seção própria
    await item.getByTestId('competencia-ja-registrada-alterar').click()
    await expect(w.getByTestId('docs-painel-mes')).toBeVisible()
    await expect(w.getByTestId('documentos-mes-titular')).toContainText('Abril de 2026')
    expect(competencias()).toEqual({ atuais: [{ ano: 2026, mes: 4, versao: 1 }], historico: 1 })
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveText('1') // Resta só a carteira sem titular
    await resolverCarteirasSemTitular(w)
    await expect(w.getByTestId('nav-selo-pendencias')).toHaveCount(0) // nenhuma pendência de mês reapareceu
  } finally {
    await s2.app.close()
  }
})

test('Depois do banco ocupado, "Atualizar" do aviso global recupera Despesas sem o segundo comando local', async () => {
  test.setTimeout(240_000)
  const arquivo = path.join(dir, 'conta-sintetica.xlsx')
  writeFileSync(arquivo, await extratoConta())
  const { app, w } = await lancar()
  try {
    await importar(w, arquivo)
    await w.getByTestId('nav-home').click()
    await expect(w.getByTestId('aviso-banco-ocupado')).toHaveCount(0)

    const trava = new Database(dbPath)
    trava.exec('BEGIN EXCLUSIVE')
    try {
      await w.getByTestId('nav-movimentacoes').click({ timeout: 60_000 })
      await w.getByTestId('aba-movimentacoes').click({ timeout: 60_000 })
      await expect(w.getByTestId('aviso-banco-ocupado')).toBeVisible({ timeout: 40_000 })
      await expect(w.getByTestId('despesas-meses-erro')).toBeVisible({ timeout: 40_000 })
    } finally {
      trava.exec('ROLLBACK')
      trava.close()
    }
    await w.waitForTimeout(300)
    // UM comando: o aviso some E o módulo volta — sem clicar em "Tentar novamente"
    await w.getByTestId('aviso-banco-ocupado-atualizar').click()
    await expect(w.getByTestId('aviso-banco-ocupado')).toHaveCount(0)
    await expect(w.getByTestId('despesas-meses-erro')).toHaveCount(0, { timeout: 20_000 })
    await expect(w.getByTestId('despesas-resumo')).toContainText('3 movimentações', { timeout: 20_000 })
    await expect(w.getByTestId('despesas-kpi-saidas')).toContainText('R$ 1.112,41')
    // e o Resumo do mês também está de pé
    await w.getByTestId('aba-financeiro').click()
    await expect(w.getByTestId('financeiro-saidas')).toContainText('R$ 1.112,41', { timeout: 20_000 })
    await expect(w.getByTestId('financeiro-erro')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('Orientação de categorias coerente, textos sem siglas de arquitetura e histórico em horário local', async () => {
  test.setTimeout(300_000)
  const conta = path.join(dir, 'conta-sintetica.xlsx')
  const btg = path.join(dir, 'btg-sintetico.xlsx')
  writeFileSync(conta, await extratoConta())
  writeFileSync(btg, await construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-04-01', fim: '2026-04-30' }, 100, [{ data: '2026-04-10', descricao: 'DIVIDENDOS S/ EMPRESA TESTE ON      NM - TEST3', valor: 12.53 }]),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/04/26', periodoFim: '30/04/26', emitidoEm: '01/05/26 10:00' }
  }))
  const { app, w } = await lancar()
  const SIGLAS = /\b(D[1-9]|P[1-9])\b|doc\.? ?\d{2}|can[oô]nic|contratos de sempre/i
  try {
    await importar(w, conta)
    await importar(w, btg)

    // =====: classifica uma compra pela mesma API da tela e lê o histórico =====
    const movs = await w.evaluate(() => window.aureon.movimentacoes.listar())
    const unica = movs.find((m) => m.descricao.includes('unica'))!
    const taxonomia = await w.evaluate(() => window.aureon.taxonomia.listar())
    const par = taxonomia[0]!
    const corrigido = await w.evaluate(({ id, versao, par }) => window.aureon.classificacao.corrigir({ entidadeDefinitivaId: id, versaoEsperada: versao, categoria: { acao: 'definir', valor: par.categoria }, subcategoria: { acao: 'definir', valor: par.subcategoria } } as never), { id: unica.id, versao: unica.versao, par })
    expect(corrigido).toMatchObject({ sucesso: true })
    const bruto = await w.evaluate((id) => window.aureon.classificacao.historico(id), unica.id)
    expect(bruto.length).toBeGreaterThan(0)
    expect(bruto[0]!.alteradoEm).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) // o armazenamento continua com o instante técnico
    const local = new Date(bruto[0]!.alteradoEm)
    const dois = (n: number) => String(n).padStart(2, '0')
    const esperado = `${dois(local.getDate())}/${dois(local.getMonth() + 1)}/${local.getFullYear()} às ${dois(local.getHours())}:${dois(local.getMinutes())}`

    await w.getByTestId('nav-movimentacoes').click()
    await w.getByTestId('aba-movimentacoes').click()
    await w.getByTestId(`classificacao-historico-toggle-${unica.id}`).click({ timeout: 20_000 })
    const historico = w.getByTestId(`classificacao-historico-${unica.id}`)
    await expect(historico.locator('li').first()).toContainText(`em ${esperado}`, { timeout: 15_000 })
    await expect(historico).not.toContainText(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)
    await expect(historico).not.toContainText('Z')

    // =====: Configurações → Categorias =====
    await w.getByTestId('nav-configuracoes').click()
    const categorias = w.getByTestId('configuracoes-categorias')
    await categorias.scrollIntoViewIfNeeded()
    await expect(categorias.getByTestId('categorias-orientacao')).toContainText('Excluir só é possível para as que você criou e ainda não usou', { timeout: 15_000 })
    await expect(categorias.getByTestId('categorias-orientacao')).toContainText('Mudar o nome é possível para qualquer categoria desta lista, inclusive as já usadas')
    await expect(categorias.getByTestId('categorias-orientacao')).not.toContainText('Você só pode renomear ou excluir as que criou')
    // a operação oferecida bate com o texto: uma categoria que NÃO foi criada pelo usuário (padrão do Aureon) e acabou de ser usada está no seletor de mudança de nome
    const naLista = (await w.evaluate(() => window.aureon.categorias.listar('despesas'))).find((c) => c.categoria === par.categoria && c.subcategoria === par.subcategoria)!
    expect(naLista.origem).not.toBe('usuario')
    await categorias.getByTestId('categorias-busca').fill(par.subcategoria)
    const linhaDoPar = categorias.getByTestId('categorias-item').filter({ hasText: `${par.categoria} › ${par.subcategoria}` })
    await expect(linhaDoPar.getByTestId('categorias-renomear')).toHaveCount(1) // O lápis da linha é a mesma mudança de nome
    // e ela não oferece Excluir (só as criadas por você e sem uso oferecem), como o texto diz
    await expect(linhaDoPar.getByTestId('categorias-excluir')).toHaveCount(0)
    // em Investimentos a regra é outra, e o texto diz qual
    await categorias.getByTestId('categorias-dominio-patrimonial').click()
    await expect(categorias.getByTestId('categorias-orientacao')).toContainText('A mudança de nome de categorias já usadas existe apenas em Despesas e receitas')
    await expect(categorias.getByTestId('categorias-renomear')).toHaveCount(0)

    // =====: Fluxo de Renda, Proventos e resultado, retrospectiva e Tour sem siglas de arquitetura =====
    await w.getByTestId('nav-patrimonio').click()
    await w.getByTestId('aba-patrimonio-fluxo-renda').click()
    const fora = w.getByTestId('fluxo-fora')
    await expect(fora).toBeVisible({ timeout: 30_000 })
    await expect(fora).toContainText('falta definir com você quais tipos de operação entram em cada um')
    await expect(fora).toContainText('ainda não têm um grupo de renda definido')
    await expect(fora).toContainText('isso não significa zero') // a ressalva financeira continua lá
    expect(await w.getByTestId('fluxo-renda').innerText()).not.toMatch(SIGLAS)

    await w.getByTestId('aba-patrimonio-proventos').click()
    await w.waitForTimeout(2500)
    const corpo = w.locator('.app-content__corpo')
    for (const d of await corpo.locator('details:not([open]) > summary').all()) await d.click().catch(() => undefined)
    await w.waitForTimeout(800)
    expect(await corpo.innerText()).not.toMatch(SIGLAS)

    await w.getByTestId('botao-tour').click()
    await expect(w.getByTestId('tour')).toContainText('são calculados a partir dos documentos que você importou', { timeout: 15_000 })
    expect(await w.getByTestId('tour').innerText()).not.toMatch(SIGLAS)
    await w.keyboard.press('Escape')
  } finally {
    await app.close()
  }
})
