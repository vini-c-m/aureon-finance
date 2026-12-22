import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures'
import { abrirSecoesPatrimonio, irParaCarteira } from './helpers-patrimonio.js'

/**
 * Bloqueio EXTERNO do SQLite no Electron real (banco, perfil e LOCALAPPDATA descartáveis; o "outro processo" é uma conexão do próprio teste):
 * a janela não pode ficar congelada por minutos, escrita e importação sob bloqueio não gravam nada, e ao liberar o app se recupera sozinho
 * e a mesma operação repetida grava exatamente uma vez. Antes da proteção, abrir Pendências com o banco travado congelava a janela ~189 s.
 */
const LIMITE_CONGELAMENTO_MS = 20_000

let pasta: string
let dbPath: string
test.beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-bloqueio-'))
  dbPath = path.join(pasta, 'bloqueio.db')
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
  return { app, page: await app.firstWindow() }
}

const contagens = (): Record<string, number> => {
  const db = new Database(dbPath, { readonly: true })
  try {
    const tabelas = db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name").all() as { name: string }[]
    return Object.fromEntries(tabelas.map((t) => [t.name, (db.prepare(`select count(*) n from "${t.name}"`).get() as { n: number }).n]))
  } finally {
    db.close()
  }
}
const importar = (page: Page, nome: string, bytes: Uint8Array) =>
  page.evaluate(
    async ({ nome, bytes }) => {
      try {
        const r = await window.aureon.documentos.processarArquivo({ nomeArquivo: nome, bytes: new Uint8Array(bytes) })
        return { reconhecido: r.reconhecido, documentoFisicoId: r.reconhecido && r.modelo === 'multi-capacidade' ? r.documentoFisicoId : undefined }
      } catch {
        return { reconhecido: false, documentoFisicoId: undefined }
      }
    },
    { nome, bytes: [...bytes] as unknown as Uint8Array }
  )
const declarar = (page: Page, documentoFisicoId: string) =>
  page.evaluate(async (id) => {
    try {
      return await window.aureon.patrimonio.declararCompetencia({ documentoFisicoId: id, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })
    } catch {
      return { sucesso: false as const }
    }
  }, documentoFisicoId)
const aguardar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('BEGIN EXCLUSIVE: janela não congela por minutos, escrita e importação não gravam, e o app se recupera ao liberar', async () => {
  test.setTimeout(180_000)
  const { app, page } = await abrir()
  try {
    const primeira = await importar(page, 'ativos-a.xls', construirAtivosSintetico())
    expect(primeira.reconhecido).toBe(true)
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('nav-pendencias')).toBeVisible()
    const antes = contagens()

    const trava = new Database(dbPath)
    trava.exec('BEGIN EXCLUSIVE')
    try {
      const inicio = Date.now()
      await page.getByTestId('nav-pendencias').click({ timeout: LIMITE_CONGELAMENTO_MS * 3 })
      await expect(page.getByTestId('pendencias-cabecalho').or(page.getByTestId('pendencias-carregando'))).toBeVisible({ timeout: LIMITE_CONGELAMENTO_MS })
      const congelamentoMs = Date.now() - inicio
      test.info().annotations.push({ type: 'congelamento-ms', description: String(congelamentoMs) })
      expect(congelamentoMs).toBeLessThan(LIMITE_CONGELAMENTO_MS)

      // Escrita sob bloqueio: falha, sem gravar nada.
      expect((await declarar(page, primeira.documentoFisicoId!)).sucesso).toBe(false)
      // Importação sob bloqueio: não reconhecida, sem gravar nada.
      expect((await importar(page, 'ativos-b.xls', construirAtivosSintetico({ comColunasInes: true }))).reconhecido).toBe(false)
    } finally {
      trava.exec('ROLLBACK')
      trava.close()
    }
    expect(contagens()).toEqual(antes)

    // Liberado: recupera sozinho (sem reiniciar) e repetir grava exatamente uma vez.
    await aguardar(300)
    await page.getByTestId('nav-home').click()
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pendencias-cabecalho')).toContainText('1 decisão', { timeout: 15_000 })
    const declarada = await declarar(page, primeira.documentoFisicoId!)
    expect(declarada).toMatchObject({ sucesso: true, versao: 1 })
    const segunda = await importar(page, 'ativos-b.xls', construirAtivosSintetico({ comColunasInes: true }))
    expect(segunda.reconhecido).toBe(true)
    const depois = contagens()
    expect(depois['competencia_declarada']).toBe(1)
    expect(depois['documento_fisico']).toBe(antes['documento_fisico']! + 1)
  } finally {
    await app.close()
  }
  // Persistência após reiniciar: nada duplicado.
  const reaberto = await abrir()
  try {
    await reaberto.page.getByTestId('nav-patrimonio').click()
    await abrirSecoesPatrimonio(reaberto.page)
    expect(contagens()['competencia_declarada']).toBe(1)
  } finally {
    await reaberto.app.close()
  }
})

test('BEGIN IMMEDIATE: leitura segue disponível, escrita falha sem gravar e volta ao liberar', async () => {
  test.setTimeout(180_000)
  const { app, page } = await abrir()
  try {
    const doc = await importar(page, 'ativos-a.xls', construirAtivosSintetico())
    expect(doc.reconhecido).toBe(true)
    const antes = contagens()
    const trava = new Database(dbPath)
    trava.exec('BEGIN IMMEDIATE')
    try {
      const inicio = Date.now()
      // Leitura (RESERVED externo não bloqueia leitores) continua funcionando, sem esperar timeout.
      const posicoes = await page.evaluate(async () => (await window.aureon.patrimonio.listarPosicoes()).length)
      expect(posicoes).toBeGreaterThan(0)
      expect(Date.now() - inicio).toBeLessThan(5_000)
      expect((await declarar(page, doc.documentoFisicoId!)).sucesso).toBe(false)
      // Uma leitura bem-sucedida entre duas tentativas não faz a escrita voltar sozinha.
      await page.evaluate(async () => (await window.aureon.patrimonio.listarPosicoes()).length)
      expect((await declarar(page, doc.documentoFisicoId!)).sucesso).toBe(false)
    } finally {
      trava.exec('ROLLBACK')
      trava.close()
    }
    expect(contagens()).toEqual(antes)
    await aguardar(300)
    expect(await declarar(page, doc.documentoFisicoId!)).toMatchObject({ sucesso: true, versao: 1 })
    expect(contagens()['competencia_declarada']).toBe(1)
  } finally {
    await app.close()
  }
})

test('interface: falha de banco nunca vira "sem dados"; aviso global, importação com mensagem clara e recuperação ao atualizar', async () => {
  test.setTimeout(240_000)
  const { app, page } = await abrir()
  try {
    const doc = await importar(page, 'ativos-a.xls', construirAtivosSintetico())
    expect(doc.reconhecido).toBe(true)
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('aviso-banco-ocupado')).toHaveCount(0)
    const antes = contagens()
    writeFileSync(path.join(pasta, 'novo-documento.xls'), construirAtivosSintetico({ comColunasInes: true }))

    const trava = new Database(dbPath)
    trava.exec('BEGIN EXCLUSIVE')
    try {
      // Leitura: a chamada é REJEITADA com o código estável — nunca uma lista vazia que pareça "nenhuma posição".
      const leitura = await page.evaluate(async () => {
        try {
          return { resolveu: true as const, valor: await window.aureon.patrimonio.listarPosicoes() }
        } catch (erro) {
          return { resolveu: false as const, mensagem: (erro as Error).message }
        }
      })
      expect(leitura.resolveu).toBe(false)
      expect(leitura.resolveu === false && leitura.mensagem).toContain('AUREON_BANCO_OCUPADO')

      // Escrita: rejeitada (não "conflito de versão"), sem gravar.
      const escrita = await page.evaluate(async (id) => {
        try {
          return { resolveu: true as const, valor: await window.aureon.patrimonio.declararCompetencia({ documentoFisicoId: id, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } }) }
        } catch (erro) {
          return { resolveu: false as const, mensagem: (erro as Error).message }
        }
      }, doc.documentoFisicoId!)
      expect(escrita.resolveu).toBe(false)

      // Pendências: o aviso global aparece e a tela NUNCA declara "Tudo certo".
      await page.getByTestId('nav-pendencias').click({ timeout: 60_000 })
      await expect(page.getByTestId('aviso-banco-ocupado')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('pendencias-vazio')).toHaveCount(0)
      await expect(page.getByTestId('aviso-banco-ocupado')).toContainText('pode estar desatualizado')
      await expect(page.getByTestId('aviso-banco-ocupado')).not.toContainText('AUREON_BANCO_OCUPADO')

      // Importação pela interface: o documento NÃO aparece como concluído e a mensagem diz o que fazer.
      await page.getByTestId('nav-adicionar-documentos').click()
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Selecionar documentos' }).click()
      await (await chooser).setFiles(path.join(pasta, 'novo-documento.xls'))
      const item = page.getByTestId('documento-item').filter({ hasText: 'novo-documento.xls' })
      await expect(item.getByTestId('documento-estado')).toContainText('banco de dados estava ocupado', { timeout: 30_000 })
      await expect(item.getByTestId('documento-estado')).toContainText('não foi concluída')
      await expect(item.getByTestId('documento-estado')).toContainText('envie o arquivo de novo')
      await expect(item.getByTestId('documento-estado')).not.toContainText('AUREON_BANCO_OCUPADO')
      await expect(item.getByTestId('documento-estado')).not.toContainText(/organizado/i)
    } finally {
      trava.exec('ROLLBACK')
      trava.close()
    }
    expect(contagens()).toEqual(antes)

    // Liberado: "Atualizar" relê a tela, o aviso some e as decisões voltam corretas; nada foi duplicado.
    await aguardar(300)
    await page.getByTestId('aviso-banco-ocupado-atualizar').click()
    await expect(page.getByTestId('aviso-banco-ocupado')).toHaveCount(0)
    await page.getByTestId('nav-pendencias').click()
    await expect(page.getByTestId('pendencias-cabecalho')).toContainText('1 decisão', { timeout: 15_000 })
    await expect(page.getByTestId('aviso-banco-ocupado')).toHaveCount(0)

    // Repetir a importação agora funciona, uma única vez.
    await page.getByTestId('nav-adicionar-documentos').click()
    const chooser2 = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser2).setFiles(path.join(pasta, 'novo-documento.xls'))
    const itens = page.getByTestId('documento-item').filter({ hasText: 'novo-documento.xls' })
    await expect(itens.last().getByTestId('documento-estado')).toContainText(/organizado/i, { timeout: 40_000 })
    expect(contagens()['documento_fisico']).toBe(antes['documento_fisico']! + 1)
  } finally {
    await app.close()
  }
})

test('BEGIN IMMEDIATE: leituras seguem normais, sem aviso global, e só a escrita é rejeitada', async () => {
  test.setTimeout(180_000)
  const { app, page } = await abrir()
  try {
    const doc = await importar(page, 'ativos-a.xls', construirAtivosSintetico())
    expect(doc.reconhecido).toBe(true)
    const trava = new Database(dbPath)
    trava.exec('BEGIN IMMEDIATE')
    try {
      await irParaCarteira(page)
      await expect(page.getByTestId('posicoes-lista')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('aviso-banco-ocupado')).toHaveCount(0) // leitura não foi bloqueada: nada a avisar
      const escrita = await page.evaluate(async (id) => {
        try {
          await window.aureon.patrimonio.declararCompetencia({ documentoFisicoId: id, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })
          return 'resolveu'
        } catch (erro) {
          return (erro as Error).message
        }
      }, doc.documentoFisicoId!)
      expect(escrita).toContain('AUREON_BANCO_OCUPADO')
      await expect(page.getByTestId('aviso-banco-ocupado')).toBeVisible({ timeout: 10_000 })
    } finally {
      trava.exec('ROLLBACK')
      trava.close()
    }
  } finally {
    await app.close()
  }
})
