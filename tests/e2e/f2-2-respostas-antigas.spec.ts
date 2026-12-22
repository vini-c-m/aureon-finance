import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures'
import { ambienteClassificacao } from './helpers-classificacao'

test('F2.2 — versão 1 retida não substitui feedback da versão 2 após mês, conflito e reabertura', async () => {
  const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-f2-2-e2e-'))
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env: ambienteClassificacao(pasta, path.join(pasta, 'teste.db')) })
  try {
    const page = await app.firstWindow()
    const bytes = await construirBancoASintetico([
      ['02/03/2026', 'NETFLIX Assinatura', ' ', '11111', '-50,00', 'Saída'],
      ['02/04/2026', 'Compra abril sintética', ' ', '22222', '-70,00', 'Saída']
    ])
    expect((await page.evaluate((bytes) => window.aureon.documentos.processarArquivo({ nomeArquivo: 'f2-2-sintetico.xlsx', bytes: new Uint8Array(bytes) }), [...bytes])).reconhecido).toBe(true)
    const movimentos = await page.evaluate(() => window.aureon.movimentacoes.listar())
    const id = movimentos.find((m) => m.descricao === 'NETFLIX Assinatura')!.id
    await app.evaluate(({ ipcMain }) => {
      const canal = 'classificacao:corrigir'
      const original = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers.get(canal)!
      const estado = { chamadas: 0, retida: false, entregue: false, aprendizadoV1: '', liberar: () => {} }
      ;(globalThis as typeof globalThis & { f22: typeof estado }).f22 = estado
      ipcMain.removeHandler(canal)
      ipcMain.handle(canal, async (evento, input) => {
        const numero = ++estado.chamadas
        const resultado = await original(evento, input)
        if (numero === 1) {
          estado.aprendizadoV1 = resultado.aprendizado
          estado.retida = true // A versão 1 já foi persistida pelo handler real.
          await new Promise<void>((resolve) => { estado.liberar = resolve })
          estado.entregue = true
        }
        return resultado
      })
    })
    await page.getByTestId('nav-movimentacoes').click(); await page.getByTestId('aba-movimentacoes').click()
    const selecionarMes = async (mes: string) => {
      { await page.getByTestId('despesas-universo').waitFor(); const m = page.getByTestId('despesas-mais-filtros') // Em janela estreita "Intervalo…" fica em "Mais filtros"
        if ((await m.count()) > 0 && (await m.getAttribute('aria-expanded')) === 'false') await m.click()
        const b = page.getByTestId('despesas-intervalo'); if ((await b.getAttribute('aria-expanded')) === 'false') await b.click() }
      await page.getByRole('button', { name: 'Todos os meses', exact: true }).click()
      await page.getByRole('button', { name: `${mes} de 2026`, exact: true }).click()
      await expect(page.getByRole('button', { name: `${mes} de 2026`, exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    const abrir = () => page.getByTestId(`classificacao-editar-${id}`).click()
    const preencher = async (categoria: string, subcategoria: string) => {
      await page.getByTestId(`classificacao-campo-${id}-categoria-valor`).fill(categoria)
      await page.getByTestId(`classificacao-campo-${id}-subcategoria-valor`).fill(subcategoria)
    }
    const salvar = () => page.getByTestId(`classificacao-salvar-${id}`).click()
    const aviso = page.getByTestId(`classificacao-aprendizado-aviso-${id}`)
    await selecionarMes('Março')
    await abrir()
    await preencher('Lazer', 'Assinaturas')
    await salvar()
    await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { f22: { retida: boolean } }).f22.retida)).toBe(true)
    expect(await app.evaluate(() => (globalThis as typeof globalThis & { f22: { aprendizadoV1: string } }).f22.aprendizadoV1)).toBe('criada')
    expect(await page.evaluate((id) => window.aureon.classificacao.obter(id), id)).toMatchObject({ versao: 1, categoria: 'Lazer', subcategoria: 'Assinaturas' })
    await selecionarMes('Abril')
    await expect(page.getByTestId(`movimentacao-${id}`)).toHaveCount(0)
    await selecionarMes('Março')
    await abrir()
    await preencher('Moradia', 'Aluguel')
    await page.getByTestId(`classificacao-so-desta-vez-${id}`).check()
    await salvar()
    await expect(page.getByTestId(`classificacao-erro-${id}`)).toContainText('alterada em outro lugar')
    await expect(aviso).toHaveCount(0)
    await page.getByRole('button', { name: 'Recarregar e descartar edição' }).click()
    await expect(page.getByTestId(`classificacao-campo-${id}-categoria-valor`)).toHaveValue('Lazer')
    await expect(page.getByTestId(`classificacao-campo-${id}-subcategoria-valor`)).toHaveValue('Assinaturas')
    await expect(page.getByTestId(`classificacao-so-desta-vez-${id}`)).not.toBeChecked()
    await preencher('Moradia', 'Aluguel')
    await page.getByTestId(`classificacao-so-desta-vez-${id}`).check()
    await salvar()
    await expect(page.getByTestId(`movimentacao-${id}-categoria`)).toHaveText('Moradia / Aluguel')
    await expect(aviso).toContainText('somente para esta movimentação')
    const snapshot = () => page.evaluate(async (id) => ({ classificacao: await window.aureon.classificacao.obter(id), historico: await window.aureon.classificacao.historico(id), regras: await window.aureon.regrasAprendidas.listar(), valores: (await window.aureon.movimentacoes.listar()).map((m) => ({ id: m.id, valor: m.valor })) }), id)
    const antesDeLiberar = await snapshot()
    expect(antesDeLiberar.classificacao).toMatchObject({ versao: 2, categoria: 'Moradia', subcategoria: 'Aluguel' })
    expect(antesDeLiberar.historico).toHaveLength(4)
    await page.screenshot({ path: path.join(pasta, 'v2-antes-de-v1.png') })
    await app.evaluate(() => (globalThis as typeof globalThis & { f22: { liberar: () => void } }).f22.liberar())
    // Fence IPC: espera a resposta antiga atravessar o renderer, sem sleeps nem polling de produto.
    await page.evaluate(async (id) => { await window.aureon.classificacao.obter(id); await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))) }, id)
    expect(await app.evaluate(() => (globalThis as typeof globalThis & { f22: { entregue: boolean } }).f22.entregue)).toBe(true)
    await expect(aviso).toContainText('somente para esta movimentação')
    await expect(aviso).not.toContainText('lembrará desta escolha')
    await expect(page.getByTestId(`movimentacao-${id}-categoria`)).toHaveText('Moradia / Aluguel')
    expect(await snapshot()).toEqual(antesDeLiberar)
    expect(await app.evaluate(() => (globalThis as typeof globalThis & { f22: { chamadas: number } }).f22.chamadas)).toBe(3)
    expect(antesDeLiberar.valores).toEqual(movimentos.map((m) => ({ id: m.id, valor: m.valor })))
    await page.screenshot({ path: path.join(pasta, 'v2-apos-v1.png') })
    writeFileSync(path.join(pasta, 'evidencia-f2-2.json'), JSON.stringify({ ordem: ['v1 criada persistida; resposta retida', 'conflito resolvido por recarga', 'v2 só desta vez concluída', 'v1 liberada depois'], avisoFinal: 'só desta vez', versaoFinal: 2, chamadas: 3, historico: 4, bancoSemAlteracaoAoLiberar: true }, null, 2))
    console.log(`Evidência F2.2: ${path.join(pasta, 'evidencia-f2-2.json')}`)
  } finally { await app.close() }
})
