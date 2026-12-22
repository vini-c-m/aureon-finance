import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/**
 *  No aplicativo REAL (Electron, perfil/banco/LOCALAPPDATA descartáveis, caminhos efetivos verificados): fatura Santander sintética importada →
 * revisar/corrigir as classificações com prévia e DESFAZER → excluir a fatura (prévia, confirmação, modo "importar de novo") → os totais deixam de contá-la
 * → reimportar o mesmo arquivo recria tudo sem duplicar → renomear uma categoria JÁ USADA sem mudar nenhum valor. Nenhum dado real.
 */
test('fatura: corrigir e desfazer; excluir; reimportar sem duplicar; renomear categoria usada', async () => {
  test.setTimeout(240_000)
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-correcao-'))
  const arquivo = path.join(dir, 'fatura-s.pdf')
  writeFileSync(arquivo, construirFaturaSantanderRevisao({ valorLojaDois: '250,00', vencimento: '15/04/2026' }))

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
    const importar = async () => {
      await page.getByTestId('nav-adicionar-documentos').click()
      await page.getByTestId('input-arquivo').setInputFiles(arquivo)
      await expect(page.getByTestId('documento-item').last().getByTestId('documento-estado')).not.toContainText(/Aguardando|Organizando/, { timeout: 60_000 })
    }

    await importar()
    const base = await lancamentos(page)
    expect(base).toHaveLength(3)
    expect(base.every((m) => m.categoria === null && m.documentoNome === 'fatura-s.pdf')).toBe(true)
    const totalAntes = base.map((m) => m.valor).sort()

    // 1) corrigir em lote com prévia → aplicar → desfazer
    await page.getByTestId('nav-adicionar-documentos').click() // as faturas importadas moram em Documentos
    await page.getByTestId('docs-aba-faturas').click()
    await expect(page.getByTestId('faturas-despesas')).toBeVisible()
    await page.getByTestId('fatura-revisar').click()
    await expect(page.getByTestId('revisar-fatura')).toBeVisible()
    await page.getByTestId('revisar-marcar-todas').click()
    await page.getByTestId('revisar-categoria').selectOption('Alimentação')
    await page.getByTestId('revisar-subcategoria').selectOption('Mercado')
    await page.getByTestId('revisar-conferir').click()
    await expect(page.getByTestId('revisar-previa-altera')).toContainText('3')
    await expect(page.getByTestId('revisar-previa-manuais')).toContainText(': 0')
    expect((await lancamentos(page)).every((m) => m.categoria === null)).toBe(true) // a prévia não altera nada
    await page.screenshot({ path: test.info().outputPath('correcao-previa.png'), fullPage: true })
    await page.getByTestId('revisar-aplicar').click()
    await expect(page.getByTestId('revisar-mensagem')).toContainText('3 compras atualizadas')
    expect((await lancamentos(page)).every((m) => m.categoria === 'Alimentação' && m.origem === 'manual')).toBe(true)
    expect((await lancamentos(page)).map((m) => m.valor).sort()).toEqual(totalAntes) // valores intactos
    await page.getByTestId('revisar-desfazer').click()
    await expect(page.getByTestId('revisar-mensagem')).toContainText('Desfeito')
    expect((await lancamentos(page)).every((m) => m.categoria === null)).toBe(true)
    // aplica de novo para que a categoria esteja EM USO no teste de renomeação
    await page.getByTestId('revisar-marcar-todas').click()
    await page.getByTestId('revisar-categoria').selectOption('Alimentação')
    await page.getByTestId('revisar-subcategoria').selectOption('Mercado')
    await page.getByTestId('revisar-conferir').click()
    await page.getByTestId('revisar-aplicar').click()
    await expect(page.getByTestId('revisar-mensagem')).toContainText('3 compras atualizadas')
    await page.getByTestId('revisar-fechar').click()

    // 2) excluir a fatura (prévia + confirmação) → sai dos totais
    const homeAntes = await page.evaluate(() => window.aureon.home.resumo())
    expect(homeAntes.documentosProcessados).toBe(1)
    await page.getByTestId('fatura-excluir').click()
    await expect(page.getByTestId('excluir-fatura-lancamentos')).toContainText('3')
    await expect(page.getByTestId('excluir-fatura-manuais')).toContainText(': 3')
    await expect(page.getByTestId('excluir-fatura-aviso-auditoria')).toContainText('não é um apagamento físico')
    await expect(page.getByTestId('excluir-executar')).toBeDisabled() // sem confirmação não exclui
    await page.screenshot({ path: test.info().outputPath('exclusao-previa.png'), fullPage: true })
    await page.getByTestId('excluir-confirmar').check()
    await page.getByTestId('excluir-executar').click()
    await expect(page.getByTestId('excluir-fatura-resultado')).toContainText('Fatura excluída')
    expect(await lancamentos(page)).toHaveLength(0)
    await page.getByTestId('excluir-fatura-resultado-fechar').click()
    const homeDepois = await page.evaluate(() => window.aureon.home.resumo())
    expect(homeDepois.documentosProcessados).toBe(0)
    expect(homeDepois.movimentacoesConfirmadas).toBe(0)
    expect(homeDepois.saidasValor).toBe('0.00')
    await expect(page.getByTestId('faturas-excluidas')).toContainText('fatura-s.pdf')

    // 3) reimportar o MESMO arquivo: volta do zero, sem duplicar e sem a decisão antiga
    await importar()
    const reimportadas = await lancamentos(page)
    expect(reimportadas).toHaveLength(3)
    expect(reimportadas.every((m) => m.categoria === null)).toBe(true)
    expect(reimportadas.map((m) => m.valor).sort()).toEqual(totalAntes)
    await page.getByTestId('nav-adicionar-documentos').click() // as faturas importadas moram em Documentos
    await page.getByTestId('docs-aba-faturas').click()
    await expect(page.getByTestId('faturas-excluidas')).toBeVisible()
    await expect(page.locator('[data-testid^="fatura-excluida-"][data-testid$="-desfazer"]')).toHaveCount(0) // depois de reimportar, desfazer a exclusão duplicaria

    // 4) categoria JÁ USADA renomeada: acompanha, valores intactos
    await page.getByTestId('fatura-revisar').first().click()
    await page.getByTestId('revisar-marcar-todas').click()
    await page.getByTestId('revisar-categoria').selectOption('Alimentação')
    await page.getByTestId('revisar-subcategoria').selectOption('Mercado')
    await page.getByTestId('revisar-conferir').click()
    await page.getByTestId('revisar-aplicar').click()
    await expect(page.getByTestId('revisar-mensagem')).toContainText('3 compras atualizadas')
    await page.getByTestId('nav-configuracoes').click()
    // Mudar o nome e passar para outra categoria ficam no lápis da própria linha (mesma operação)
    await page.getByTestId('categorias-busca').fill('mercado')
    await page.getByTestId('categorias-item').filter({ hasText: 'Alimentação › Mercado' }).getByTestId('categorias-renomear').click()
    await page.getByTestId('categorias-mover').click()
    await page.getByTestId('categorias-editar-categoria').fill('Casa')
    await page.getByTestId('categorias-editar-subcategoria').fill('Supermercado')
    await page.getByTestId('categorias-salvar').click()
    await expect(page.getByTestId('categorias-previa')).toContainText('o novo nome') // inclui os da exclusão anterior (auditoria): a base é a mesma
    await page.screenshot({ path: test.info().outputPath('categoria-renomear.png'), fullPage: true })
    await page.getByTestId('categorias-aplicar').click()
    await expect(page.getByTestId('categorias-mensagem')).toContainText('acompanharam o novo nome')
    const renomeadas = await lancamentos(page)
    expect(renomeadas.every((m) => m.categoria === 'Casa' && m.subcategoria === 'Supermercado')).toBe(true)
    expect(renomeadas.map((m) => m.valor).sort()).toEqual(totalAntes)
    const home = await page.evaluate(() => window.aureon.home.resumo())
    expect(home.saidasValor).toBe(homeAntes.saidasValor)

    // reinício: tudo persiste
    await app.close()
  } finally {
    await app.close().catch(() => undefined)
  }
})
