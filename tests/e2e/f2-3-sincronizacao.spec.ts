import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures'
import { ambienteClassificacao } from './helpers-classificacao'

test('F2.3 B — sucesso antigo sincroniza lista sem perder outro rascunho nem publicar aviso antigo', async () => {
  const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-f2-3-e2e-'))
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env: ambienteClassificacao(pasta, path.join(pasta, 'teste.db')) })
  try {
    const page = await app.firstWindow()
    const bytes = await construirBancoASintetico([
      ['02/03/2026', 'NETFLIX Assinatura', ' ', '11111', '-50,00', 'Saída'],
      ['03/03/2026', 'Compra rascunho sintética', ' ', '22222', '-70,00', 'Saída']
    ])
    expect((await page.evaluate((bytes) => window.aureon.documentos.processarArquivo({ nomeArquivo: 'f2-3-sintetico.xlsx', bytes: new Uint8Array(bytes) }), [...bytes])).reconhecido).toBe(true)
    const movimentos = await page.evaluate(() => window.aureon.movimentacoes.listar())
    const id = movimentos.find((m) => m.descricao === 'NETFLIX Assinatura')!.id
    const outro = movimentos.find((m) => m.descricao === 'Compra rascunho sintética')!.id
    await app.evaluate(({ ipcMain }) => {
      const canal = 'classificacao:corrigir'
      const original = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers.get(canal)!
      const estado = { chamadas: 0, retida: false, liberar: () => {} }
      ;(globalThis as typeof globalThis & { f23: typeof estado }).f23 = estado
      ipcMain.removeHandler(canal)
      ipcMain.handle(canal, async (evento, input) => {
        estado.chamadas++
        const resultado = await original(evento, input)
        estado.retida = true
        await new Promise<void>((resolve) => { estado.liberar = resolve })
        return resultado
      })
    })
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    await page.getByTestId(`classificacao-editar-${id}`).click()
    await page.getByTestId(`classificacao-campo-${id}-categoria-valor`).fill('Lazer')
    await page.getByTestId(`classificacao-campo-${id}-subcategoria-valor`).fill('Assinaturas')
    await page.getByTestId(`classificacao-salvar-${id}`).click()
    await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { f23: { retida: boolean } }).f23.retida)).toBe(true)
    expect(await page.evaluate((id) => window.aureon.classificacao.obter(id), id)).toMatchObject({ versao: 1, categoria: 'Lazer', subcategoria: 'Assinaturas' })
    await page.getByTestId(`classificacao-editar-${outro}`).click()
    await page.getByTestId(`classificacao-campo-${outro}-categoria-valor`).fill('Rascunho recente livre')
    await page.getByTestId(`classificacao-campo-${outro}-subcategoria-valor`).fill('Não salvar')
    await page.getByTestId(`classificacao-so-desta-vez-${outro}`).check()
    const persistidos = await page.evaluate(() => window.aureon.movimentacoes.listar())
    await app.evaluate(() => (globalThis as typeof globalThis & { f23: { liberar: () => void } }).f23.liberar())
    await expect(page.getByTestId(`movimentacao-${id}-categoria`)).toHaveText('Lazer / Assinaturas')
    await expect(page.getByTestId(`classificacao-campo-${outro}-categoria-valor`)).toHaveValue('Rascunho recente livre')
    await expect(page.getByTestId(`classificacao-campo-${outro}-subcategoria-valor`)).toHaveValue('Não salvar')
    await expect(page.getByTestId(`classificacao-so-desta-vez-${outro}`)).toBeChecked()
    await expect(page.getByTestId(`classificacao-aprendizado-aviso-${id}`)).toHaveCount(0)
    await page.screenshot({ path: path.join(pasta, 'sincronizado-com-rascunho.png') })
    expect(await page.evaluate(() => window.aureon.movimentacoes.listar())).toEqual(persistidos)
    expect(await page.evaluate((id) => window.aureon.classificacao.historico(id), id)).toHaveLength(2)
    expect(await app.evaluate(() => (globalThis as typeof globalThis & { f23: { chamadas: number } }).f23.chamadas)).toBe(1)
    await page.getByTestId(`classificacao-cancelar-${outro}`).click()
    await page.getByTestId(`classificacao-editar-${outro}`).click()
    await expect(page.getByTestId(`classificacao-campo-${outro}-categoria-valor`)).toHaveValue('')
    await expect(page.getByTestId(`classificacao-so-desta-vez-${outro}`)).not.toBeChecked()
    await page.getByTestId(`classificacao-cancelar-${id}`).click()
    await page.getByTestId(`classificacao-editar-${id}`).click()
    await expect(page.getByTestId(`classificacao-campo-${id}-categoria-valor`)).toHaveValue('Lazer')
    await expect(page.getByTestId(`classificacao-campo-${id}-subcategoria-valor`)).toHaveValue('Assinaturas')
    writeFileSync(path.join(pasta, 'evidencia-f2-3.json'), JSON.stringify({ cenario: 'B', versao: 1, listaAtualizadaSemNavegar: true, rascunhoPreservado: true, reaberturaDoBanco: true, avisoAntigoDescartado: true, escritas: 1, historico: 2, valores: movimentos.map((m) => m.valor) }, null, 2))
    console.log(`Evidência F2.3: ${path.join(pasta, 'evidencia-f2-3.json')}`)
  } finally { await app.close() }
})
