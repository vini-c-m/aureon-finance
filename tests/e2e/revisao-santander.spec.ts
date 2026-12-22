import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { CARTAO_B, construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * Revisão assistida de fatura Santander retida, no Electron real (banco, perfil e LOCALAPPDATA descartáveis; fatura 100% sintética)
 * a fatura que não fecha com o resumo fica fora dos totais e aparece em Pendências; a soma fechar com uma linha ainda sem decisão NÃO incorpora;
 * decidir tudo + soma exata libera a incorporação; a revisão e a incorporação sobrevivem ao reinício; reimportar não duplica; o mesmo conteúdo em
 * bytes diferentes é reconhecido como equivalente depois da sua decisão. Requer `npm run build`.
 */
let pasta: string
let dbPath: string
test.beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-revisao-santander-'))
  dbPath = path.join(pasta, 'revisao.db')
})
test.afterEach(() => {
  try {
    rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (erro) {
    console.warn(`[teste] não foi possível limpar ${pasta}: ${(erro as Error).message}`)
  }
})

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string | undefined> = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'referencias-inexistentes.json') }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

const contagem = (tabela: string): number => {
  const db = new Database(dbPath, { readonly: true })
  try {
    return (db.prepare(`select count(*) n from ${tabela}`).get() as { n: number }).n
  } finally {
    db.close()
  }
}

async function importar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(path.join(pasta, arquivo))
  const item = page.getByTestId('documento-item').filter({ hasText: arquivo }).last()
  await expect(item.getByTestId('documento-estado')).toBeVisible({ timeout: 40_000 })
  await expect(item.getByTestId('documento-estado')).not.toHaveText(/Aguardando|Organizando/, { timeout: 40_000 })
  return item
}

async function abrirRevisao(page: Page) {
  await abrirPendencia(page, 'revisaoSantander')
  const secao = page.getByTestId('pendencias-revisao-santander')
  await expect(secao).toBeVisible({ timeout: 20_000 })
  await secao.locator('[data-testid^="pendencia-revisao-santander-abrir-"]').first().click()
  await expect(page.getByTestId('rev-san')).toBeVisible()
  return page.getByTestId('rev-san')
}

const linhaDe = (revisao: ReturnType<Page['locator']>, descricao: string) => revisao.locator('[data-testid^="rev-san-linha-"]').filter({ hasText: descricao }).first()

test('Electron real: fatura Santander retida → revisão humana → incorporação só com tudo decidido e soma exata → reinício, reimportação e bytes diferentes sem duplicar', async () => {
  test.setTimeout(300_000)
  writeFileSync(path.join(pasta, 'master-retida.pdf'), construirFaturaSantanderRevisao({ valorLojaDois: '25,00' }))
  writeFileSync(path.join(pasta, 'master-reexportada.pdf'), construirFaturaSantanderRevisao({ valorLojaDois: '25,00', bytesDiferentes: true }))
  let { app, page } = await abrir()
  try {
    // 1) Retida: fora dos totais, nada contabilizado, e a revisão aparece em Pendências.
    const item = await importar(page, 'master-retida.pdf')
    await expect(item.getByTestId('documento-estado')).toContainText('Documento guardado, mas fora dos totais')
    await expect(item.getByTestId('documento-orientacao')).toContainText('Abra Pendências e revise esta fatura')
    // Política de incorporação individual por confiança (76ec6df): a linha cujo VALOR é provado individualmente (aqui, o VALOR TOTAL do cartão fecha) entra sozinha; o resto fica fora e aguarda a pessoa.
    expect(contagem('item_proposto')).toBe(1)
    expect(contagem('entidade_definitiva')).toBe(1)
    let revisao = await abrirRevisao(page)
    await expect(page.getByTestId('pendencias-revisao-santander-cabecalho')).toContainText('1 fatura Santander com partes para conferir precisa de você')
    await expect(revisao.getByTestId('rev-san-estado-documento')).toContainText('Em revisão — fora dos totais')
    await expect(revisao.getByTestId('rev-san-incorporar')).toBeDisabled()
    await expect(revisao.getByTestId('rev-san-conferencia')).toContainText('380,00')
    await expect(revisao.getByTestId('rev-san-aguardando')).toContainText('Linhas que aguardam sua decisão (2)')

    // 2) Corrigir o valor da LOJA DOIS (a camada de texto perdeu um dígito) faz a soma fechar — mas a linha do cartão ainda aguarda decisão.
    // Sem leitura de imagem nesta fatura sintética, nenhuma linha vem marcada: o Aureon avisa e deixa todas à vista.
    await expect(revisao.getByTestId('rev-san-sem-marcacao')).toBeVisible()
    const dois = linhaDe(revisao, 'LOJA DOIS')
    await dois.getByLabel('Valor').fill('250,00')
    await dois.getByRole('button', { name: 'Confirmar linha' }).click()
    await expect(revisao.getByTestId('rev-san-conferencia')).toContainText('Bate', { timeout: 15_000 })
    await expect(revisao.getByTestId('rev-san-incorporar')).toBeDisabled()
    await expect(revisao.getByTestId('rev-san-motivo')).toContainText('nunca são incorporadas só porque a soma fecha')
    expect(contagem('item_proposto')).toBe(2) // A linha de valor provado + a decidida entraram; a soma fechar NÃO incorporou a LOJA TRES

    // 3) Decidir a última linha pendente libera a incorporação, que cria os fatos pelo fluxo normal — sem duplicar. (O cartão nunca bloqueia: não há mais lote de cartões.)
    await linhaDe(revisao, 'LOJA TRES').getByRole('button', { name: 'Confirmar linha' }).click()
    // A revisão se encerra sozinha quando nada mais espera (76ec6df): a incorporação acontece ao decidir a última linha, sem passo extra.
    await expect(revisao.getByTestId('rev-san-estado-documento')).toContainText('Incorporada aos totais', { timeout: 15_000 })
    expect(contagem('item_proposto')).toBe(3)
    expect(contagem('entidade_definitiva')).toBe(3)
    const cartaoDaTres = JSON.parse(new Database(dbPath, { readonly: true }).prepare("SELECT payload_json FROM item_proposto WHERE payload_json LIKE '%LOJA TRES%'").pluck().get() as string) as { cartaoObservado: string }
    expect(cartaoDaTres.cartaoObservado).toBe(CARTAO_B) // o cartão DECIDIDO, não o da extração por coluna
  } finally {
    await app.close()
  }

  // 4) Reinício: revisão incorporada e durável; nada pendente; os fatos continuam três.
  ;({ app, page } = await abrir())
  try {
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pc-aba-documentos')).toBeVisible()
    await expect(page.getByTestId('pendencias-revisao-santander')).toHaveCount(0)
    expect(contagem('santander_revisao_promocao')).toBe(1)
    expect(contagem('entidade_definitiva')).toBe(3)

    // 5) Reimportar os mesmos bytes: reaproveitado, nada novo.
    const antes = { registros: contagem('registro_extraido'), itens: contagem('item_proposto') }
    await importar(page, 'master-retida.pdf')
    expect({ registros: contagem('registro_extraido'), itens: contagem('item_proposto') }).toEqual(antes)

    // 6) Mesmo conteúdo em bytes diferentes: é a MESMA fatura impressa, já nos totais — fica guardada como evidência, sem revisão própria e sem duplicar.
    await importar(page, 'master-reexportada.pdf')
    expect(contagem('item_proposto')).toBe(3)
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pc-aba-documentos')).toBeVisible()
    await expect(page.getByTestId('pendencias-revisao-santander')).toHaveCount(0)
    expect(contagem('entidade_definitiva')).toBe(3)
    expect(contagem('santander_revisao_promocao')).toBe(1)
  } finally {
    await app.close()
  }
})
