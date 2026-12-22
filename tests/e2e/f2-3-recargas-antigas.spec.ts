import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures'
import { ambienteClassificacao } from './helpers-classificacao'

for (const modo of ['snapshot-antigo', 'falha-antiga'] as const) {
  test(`F2.3 C — ${modo} da recarga não reverte versão 2 nem seu aviso`, async () => {
    const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-f2-3-recarga-'))
    const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env: ambienteClassificacao(pasta, path.join(pasta, 'teste.db')) })
    try {
      const page = await app.firstWindow()
      const bytes = await construirBancoASintetico([['02/03/2026', 'NETFLIX Assinatura', ' ', '11111', '-50,00', 'Saída']])
      expect((await page.evaluate((bytes) => window.aureon.documentos.processarArquivo({ nomeArquivo: 'recarga-sintetica.xlsx', bytes: new Uint8Array(bytes) }), [...bytes])).reconhecido).toBe(true)
      const id = (await page.evaluate(() => window.aureon.movimentacoes.listar()))[0]!.id
      await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
      await expect(page.getByTestId(`movimentacao-${id}`)).toBeVisible()
      await app.evaluate(({ ipcMain }, modo) => {
        const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers
        const listar = handlers.get('movimentacoes:listar')!
        const corrigir = handlers.get('classificacao:corrigir')!
        const estado = { retida: false, versaoRetida: 0, entregue: false, correcoes: 0, liberar: () => {} }
        ;(globalThis as typeof globalThis & { f23Leitura: typeof estado }).f23Leitura = estado
        ipcMain.removeHandler('movimentacoes:listar')
        ipcMain.handle('movimentacoes:listar', async (evento, ...args) => {
          const snapshot = await listar(evento, ...args)
          if (!args[0] && !estado.retida) {
            estado.retida = true
            estado.versaoRetida = snapshot[0].versao
            await new Promise<void>((resolve) => { estado.liberar = resolve })
            estado.entregue = true
            if (modo === 'falha-antiga') throw new Error('Falha sintética da recarga antiga')
          }
          return snapshot
        })
        ipcMain.removeHandler('classificacao:corrigir')
        ipcMain.handle('classificacao:corrigir', (evento, input) => { estado.correcoes++; return corrigir(evento, input) })
      }, modo)
      const abrir = () => page.getByTestId(`classificacao-editar-${id}`).click()
      const preencher = async (categoria: string, subcategoria: string) => {
        await page.getByTestId(`classificacao-campo-${id}-categoria-valor`).fill(categoria)
        await page.getByTestId(`classificacao-campo-${id}-subcategoria-valor`).fill(subcategoria)
      }
      const salvar = () => page.getByTestId(`classificacao-salvar-${id}`).click()
      await abrir()
      await preencher('Lazer', 'Assinaturas')
      await salvar()
      await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { f23Leitura: { retida: boolean } }).f23Leitura.retida)).toBe(true)
      expect(await app.evaluate(() => (globalThis as typeof globalThis & { f23Leitura: { versaoRetida: number } }).f23Leitura.versaoRetida)).toBe(1)
      await abrir()
      await preencher('Moradia', 'Aluguel')
      await page.getByTestId(`classificacao-so-desta-vez-${id}`).check()
      await salvar()
      await expect(page.getByTestId(`classificacao-erro-${id}`)).toContainText('alterada em outro lugar')
      await page.getByRole('button', { name: 'Recarregar e descartar edição' }).click()
      await expect(page.getByTestId(`classificacao-campo-${id}-categoria-valor`)).toHaveValue('Lazer')
      await preencher('Moradia', 'Aluguel')
      await page.getByTestId(`classificacao-so-desta-vez-${id}`).check()
      await salvar()
      await expect(page.getByTestId(`movimentacao-${id}-categoria`)).toHaveText('Moradia / Aluguel')
      const aviso = page.getByTestId(`classificacao-aprendizado-aviso-${id}`)
      await expect(aviso).toContainText('somente para esta movimentação')
      const snapshot = () => page.evaluate(async (id) => ({ classificacao: await window.aureon.classificacao.obter(id), historico: await window.aureon.classificacao.historico(id), regras: await window.aureon.regrasAprendidas.listar() }), id)
      const persistidos = await snapshot()
      await app.evaluate(() => (globalThis as typeof globalThis & { f23Leitura: { liberar: () => void } }).f23Leitura.liberar())
      await page.evaluate(async (id) => { await window.aureon.classificacao.obter(id); await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))) }, id)
      expect(await app.evaluate(() => (globalThis as typeof globalThis & { f23Leitura: { entregue: boolean } }).f23Leitura.entregue)).toBe(true)
      await expect(page.getByTestId('movimentacoes-lista')).toBeVisible()
      await expect(page.getByTestId(`movimentacao-${id}-categoria`)).toHaveText('Moradia / Aluguel')
      await expect(aviso).toContainText('somente para esta movimentação')
      await abrir()
      await expect(page.getByTestId(`classificacao-campo-${id}-categoria-valor`)).toHaveValue('Moradia')
      expect(await snapshot()).toEqual(persistidos)
      expect(persistidos.classificacao.versao).toBe(2)
      expect(persistidos.historico).toHaveLength(4)
      expect(await app.evaluate(() => (globalThis as typeof globalThis & { f23Leitura: { correcoes: number } }).f23Leitura.correcoes)).toBe(3)
      writeFileSync(path.join(pasta, 'evidencia-c.json'), JSON.stringify({ cenario: 'C', modo, versaoRetida: 1, versaoFinal: 2, dadosEFeedbackPreservados: true, correcoes: 3, historico: 4 }, null, 2))
      console.log(`Evidência C: ${path.join(pasta, 'evidencia-c.json')}`)
    } finally { await app.close() }
  })
}
