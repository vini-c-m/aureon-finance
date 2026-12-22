import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { construirAtivosQuantidadeSintetico } from '../unit/ingestion/ativos/fixtures'

test('F1.2 — declaração em Adicionar documentos atualiza selo sem navegar', async () => {
  const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-f1-2-e2e-'))
  const env = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(pasta, 'teste.db'), APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'referencias-inexistentes.json') }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env, timeout: 20_000 })
  try {
    const page = await app.firstWindow()
    await page.getByTestId('nav-adicionar-documentos').click()
    const bytes = await construirAtivosQuantidadeSintetico('-0.01', 'html')
    await page.locator('input[type="file"]').setInputFiles({ name: 'ativos-sinteticos.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from(bytes) })
    const formulario = page.locator('[data-testid^="declarar-competencia-"]')
    await expect(formulario).toHaveCount(1)
    // Estabelece o selo inicial a partir da fonte persistida; o resultado do upload permanece na sessão.
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-decisao-competencia')).toContainText('1 documento')
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1')
    await page.getByTestId('nav-adicionar-documentos').click()
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1')
    const posicoes = () => page.evaluate(async () => (await window.aureon.patrimonio.listarPosicoes()).map((p) => ({ id: p.id, quantidade: p.quantidade, saldo: p.saldoBruto, investimento: p.valorAplicado, ganho: p.ganho })))
    const antes = await posicoes()
    await formulario.getByLabel('Ano do documento').selectOption('2026')
    await formulario.getByLabel('Mês do documento').selectOption('4')
    await app.evaluate(({ ipcMain }) => {
      const canal = 'patrimonio:declararCompetencia'
      const original = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers.get(canal)!
      ipcMain.removeHandler(canal)
      let chamadas = 0
      ipcMain.handle(canal, (evento, ...args) => {
        if (++chamadas === 1) return { sucesso: false, motivo: 'conflito_versao' }
        if (chamadas === 2) throw new Error('Falha sintética F1.2')
        return original(evento, ...args)
      })
    })
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
      await expect(formulario).toContainText('Não foi possível salvar')
      await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1')
      expect(await page.evaluate(() => window.aureon.patrimonio.documentosComCompetenciaPendente())).toHaveLength(1)
      expect(await posicoes()).toEqual(antes)
    }
    await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(page.getByTestId('competencia-declarada-confirmacao')).toBeVisible()
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    await expect(page.getByTestId('nav-adicionar-documentos')).toHaveAttribute('aria-current', 'page')
    expect(await page.evaluate(() => window.aureon.patrimonio.documentosComCompetenciaPendente())).toHaveLength(0)
    expect(await posicoes()).toEqual(antes)
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pendencias-vazio')).toContainText('Tudo certo')
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-sem-pendencias')).toBeVisible()
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveCount(0)
    const evidencia = path.join(pasta, 'evidencia-f1-2.json')
    writeFileSync(evidencia, JSON.stringify({ baseline: '606b256', tela: 'Adicionar documentos', conflitoEFalha: 'selo 1 e IPC 1', sucesso: 'selo 0 sem navegar e IPC 0', homeMenuPendenciasConsistentes: true, valoresPreservados: true, bancoEPerfil: 'descartáveis' }, null, 2))
    console.log(`Evidência F1.2: ${evidencia}`)
  } finally { await app.close() }
})
