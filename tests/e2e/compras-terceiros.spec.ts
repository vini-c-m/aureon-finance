import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/**
 *  No aplicativo REAL (Electron, perfil/banco/LOCALAPPDATA descartáveis, caminhos efetivos verificados): compra para terceiros marcada em
 * Despesas com "lembrar para as próximas" → a fatura seguinte já chega marcada (mesma loja, mesmo cartão) e as outras compras não → o total pessoal
 * cai só pelo valor do terceiro e o valor/data da compra não mudam → a regra aparece em Regras aprendidas e pode ser esquecida.
 * Nenhum dado real.
 */
test('compra para terceiros: marcar e lembrar; fatura seguinte; total pessoal; esquecer a regra', async () => {
  test.setTimeout(240_000)
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-terceiros-'))
  const f1 = path.join(dir, 'fatura-1.pdf')
  const f2 = path.join(dir, 'fatura-2.pdf')
  writeFileSync(f1, construirFaturaSantanderRevisao({ valorLojaDois: '250,00', vencimento: '15/04/2026' }))
  writeFileSync(f2, construirFaturaSantanderRevisao({ outraTerceiraCompra: true, vencimento: '15/05/2026' }))
  const f3 = path.join(dir, 'fatura-3.pdf')
  writeFileSync(f3, construirFaturaSantanderRevisao({ terceiraDescricao: 'LOJA SEIS', vencimento: '15/06/2026' }))

  const app: ElectronApplication = await electron.launch({
    args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'profile')}`],
    env: {
      ...process.env,
      AUREON_TEST_MODE: 'true',
      AUREON_DISPOSABLE_DB_PATH: path.join(dir, 'teste.db'),
      AUREON_SEM_CONFIG_PROJETO: 'true',
      AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'inexistente.json'),
      LOCALAPPDATA: path.join(dir, 'local'),
      APPDATA: path.join(dir, 'roaming')
    }
  })
  try {
    const info = await app.evaluate(({ app: a }) => ({ userData: a.getPath('userData'), db: process.env['AUREON_DISPOSABLE_DB_PATH'], local: process.env['LOCALAPPDATA'], roaming: process.env['APPDATA'] }))
    const raiz = path.resolve(dir).toLowerCase() + path.sep
    for (const [k, v] of Object.entries(info)) expect(`${k}:${(path.resolve(v ?? '/fora').toLowerCase() + path.sep).startsWith(raiz)}`).toBe(`${k}:true`)
    const page = await app.firstWindow()
    const lancamentos = (p: Page) => p.evaluate(() => window.aureon.movimentacoes.listar())
    const importar = async (arquivo: string, n: number) => {
      await page.getByTestId('nav-adicionar-documentos').click()
      await page.getByTestId('input-arquivo').setInputFiles(arquivo)
      await expect(page.getByTestId('documento-item')).toHaveCount(n, { timeout: 30_000 })
      await expect(page.getByTestId('documento-item').last().getByTestId('documento-estado')).not.toContainText(/Aguardando|Organizando/, { timeout: 60_000 })
    }

    await importar(f1, 1)
    const base = await lancamentos(page)
    const lojaDois = base.find((m) => m.descricao === 'LOJA DOIS')!
    const valoresAntes = base.map((m) => `${m.data}|${m.valor}`).sort()
    const homeAntes = await page.evaluate(() => window.aureon.home.resumo())
    expect(homeAntes.saidasValor).toBe('380.00')

    // 1) marcar a compra como de terceiros e pedir para lembrar (em Despesas, no editor da própria linha)
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await page.getByTestId(`classificacao-editar-${lojaDois.id}`).click()
    await page.getByTestId(`classificacao-campo-${lojaDois.id}-tipoEconomico-valor`).selectOption('CompraTerceiros')
    await expect(page.getByTestId(`classificacao-terceiros-${lojaDois.id}`)).toBeVisible()
    await page.getByTestId(`classificacao-salvar-${lojaDois.id}`).click()
    await expect(page.getByTestId(`classificacao-erro-${lojaDois.id}`)).toContainText('nome da pessoa') // sem nome não salva
    await page.getByTestId(`classificacao-terceiro-nome-${lojaDois.id}`).fill('João')
    await page.getByTestId(`classificacao-terceiro-ensinar-${lojaDois.id}`).check()
    await page.screenshot({ path: test.info().outputPath('terceiros-editor.png'), fullPage: true })
    await page.getByTestId(`classificacao-salvar-${lojaDois.id}`).click()
    await expect(page.getByTestId(`classificacao-terceiro-${lojaDois.id}`)).toContainText('Compra para terceiros: João', { timeout: 15_000 })
    const depois1 = await lancamentos(page)
    expect(depois1.map((m) => `${m.data}|${m.valor}`).sort()).toEqual(valoresAntes) // valor e data intactos
    expect(depois1.find((m) => m.id === lojaDois.id)).toMatchObject({ tipoEconomico: 'CompraTerceiros', terceiro: 'João' })
    const home1 = await page.evaluate(() => window.aureon.home.resumo())
    expect(home1.saidasValor).toBe('130.00') // R$ 250,00 fora das despesas pessoais; a fatura segue com as 3 compras

    // 2) uma decisão só (mesma loja e cartão) NÃO classifica sozinha: a fatura 2 chega sem marca; ao confirmar a segunda compra igual, a regra ativa
    await importar(f2, 2)
    const fat2 = (await lancamentos(page)).filter((m) => m.descricao === 'LOJA DOIS' && m.id !== lojaDois.id)
    expect(fat2).toHaveLength(1)
    expect(fat2[0]!.tipoEconomico ?? null).toBe(null)
    const dois2 = fat2[0]!
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await page.getByTestId(`classificacao-editar-${dois2.id}`).click()
    await page.getByTestId(`classificacao-campo-${dois2.id}-tipoEconomico-valor`).selectOption('CompraTerceiros')
    await page.getByTestId(`classificacao-terceiro-nome-${dois2.id}`).fill('João')
    await page.getByTestId(`classificacao-terceiro-ensinar-${dois2.id}`).check()
    await page.getByTestId(`classificacao-salvar-${dois2.id}`).click()
    await expect(page.getByTestId(`classificacao-terceiro-${dois2.id}`)).toContainText('Compra para terceiros: João', { timeout: 15_000 })

    // 3) a fatura seguinte já chega marcada só para a MESMA loja/cartão confirmada duas vezes; as outras compras ficam como estavam
    await importar(f3, 3)
    const todas = await lancamentos(page)
    const marcadas = todas.filter((m) => m.tipoEconomico === 'CompraTerceiros')
    expect(marcadas).toHaveLength(3)
    expect(marcadas.every((m) => m.descricao === 'LOJA DOIS' && m.terceiro === 'João')).toBe(true)
    expect(todas.filter((m) => m.tipoEconomico !== 'CompraTerceiros').every((m) => m.descricao !== 'LOJA DOIS')).toBe(true)

    // 4) a regra aparece em Regras aprendidas e pode ser esquecida (o passado não muda)
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-regras').click() // Seções em abas
    const regra = page.locator('[data-testid="regra-aprendida"]', { hasText: 'Compra para João' })
    await expect(regra).toBeVisible({ timeout: 15_000 })
    await expect(regra.getByTestId('regra-aprendida-dominio')).toHaveText('Compras de terceiros')
    await page.screenshot({ path: test.info().outputPath('terceiros-regra.png'), fullPage: true })
    await regra.getByTestId('regra-aprendida-esquecer').click()
    await expect(regra.getByTestId('regra-aprendida-estado')).not.toHaveText('Ativa', { timeout: 15_000 })
    expect((await lancamentos(page)).filter((m) => m.tipoEconomico === 'CompraTerceiros')).toHaveLength(3)
  } finally {
    await app.close().catch(() => undefined)
  }
})
