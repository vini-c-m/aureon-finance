import { test, expect, _electron as electron } from '@playwright/test'
import { copyFileSync, mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { irParaFinanceiro } from './helpers-navegacao.js'

const relatorio = process.env['AUREON_RELATORIO_CONTINUIDADE']
test('Electron: continuidade BTG indeterminada declara cobertura parcial por IPC e persiste após reinício', async () => {
  test.skip(!relatorio, 'exige relatório operacional explícito de uma cópia; nunca usa produção')
  if (!relatorio || !path.resolve(relatorio).toLowerCase().startsWith(path.resolve(tmpdir()).toLowerCase() + path.sep)) throw new Error('relatorio-de-copia-obrigatorio')
  const { bancoCopia } = JSON.parse(readFileSync(relatorio, 'utf8')) as { bancoCopia: string }
  if (!path.resolve(bancoCopia).toLowerCase().startsWith(path.resolve(tmpdir()).toLowerCase() + path.sep)) throw new Error('banco-de-copia-obrigatorio')
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-continuidade-')), destino = path.join(dir, 'copia.db')
  copyFileSync(bancoCopia, destino)
  for (const etapa of ['primeira', 'reinicio']) {
    const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: destino, AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json') } })
    try {
      const pagina = await app.firstWindow()
      await pagina.waitForLoadState('domcontentloaded')
      const retorno = await pagina.evaluate(async () => {
        const api = (globalThis as unknown as { aureon: { rendasRecebidas: { periodosDisponiveis(): Promise<{ estado: string; coberturaBtg?: { estado: string; contasSuspensas: string[] } }> }; db: { health(): Promise<{ migrationVersion: number; integrityOk: boolean }> } } }).aureon
        return { rendas: await api.rendasRecebidas.periodosDisponiveis(), banco: await api.db.health() }
      })
      expect(retorno.rendas.estado, etapa).not.toBe('identidade-bloqueada')
      expect(retorno.rendas.coberturaBtg?.estado).toBe('parcial')
      expect(retorno.rendas.coberturaBtg!.contasSuspensas.length).toBeGreaterThan(0)
      expect(retorno.banco.migrationVersion).toBe(41)
      expect(retorno.banco.integrityOk).toBe(true)
      await pagina.getByTestId('nav-home').click()
      await expect(pagina.locator('[data-tela="home"]')).toBeVisible()
      await irParaFinanceiro(pagina)
      await expect(pagina.locator('[data-tela="financeiro"]')).toBeVisible()
    } finally { await app.close() }
  }
  expect(existsSync(path.join(dir, 'identidade-conta.chave'))).toBe(false)
})
