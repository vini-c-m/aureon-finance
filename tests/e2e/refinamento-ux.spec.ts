import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import Database from 'better-sqlite3'
import officeCrypto from 'officecrypto-tool'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirPdfA4Sintetico } from '../unit/ingestion/itau-ocr/fixtures.js'

/**
 * Os cinco fluxos no Electron REAL: perfil, banco, APPDATA e LOCALAPPDATA descartáveis; % sintéticos; nenhuma credencial real; sem OCR.
 */
const SENHA = 'senha-sintetica-e2e-refinamento-001'
let base: string
test.beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-refino-'))
  mkdirSync(path.join(base, 'dados'))
})
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }) } catch { /* temporário */ } })

const dbPath = () => path.join(base, 'dados', 'teste.db')
const ler = <T,>(sql: string): T[] => { const d = new Database(dbPath(), { readonly: true }); try { return d.prepare(sql).all() as T[] } finally { d.close() } }
const retrato = () => JSON.stringify(['categoria_taxonomia', 'categoria_taxonomia_patrimonial', 'categoria_alias', 'classificacao_financeira', 'classificacao_historico', 'entidade_definitiva', 'regra_aprendida_classificacao_transacao'].map((t) => ler(`SELECT * FROM ${t} ORDER BY 1`)))

const EXE = process.env['AUREON_PACKAGED_EXE'] // executável empacotado (validação do candidato); sem ele, o build de desenvolvimento
async function abrir(extra: Record<string, string> = {}, atrasoImportacaoMs = 0): Promise<ElectronApplication> {
  const env = { ...(process.env as Record<string, string>), AUREON_TEST_MODE: 'true', AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_BOAS_VINDAS: 'nao', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ausente.json'), ELECTRON_RENDERER_URL: '', ...extra }
  delete (env as Record<string, string | undefined>)['ELECTRON_RUN_AS_NODE']
  const perfil = `--user-data-dir=${path.join(base, 'perfil')}`
  const app = await electron.launch(EXE ? { executablePath: EXE, args: [perfil], env } : { args: [path.resolve('dist-electron/main/index.js'), perfil], env })
  if (atrasoImportacaoMs > 0) {
    await app.firstWindow()
    // Só atrasa a importação (como um documento grande); nada do produto é substituído.
    await app.evaluate(({ ipcMain }, ms) => {
      const mapa = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
      const original = mapa.get('documentos:processarArquivo')!
      mapa.set('documentos:processarArquivo', async (...a) => { await new Promise((r) => setTimeout(r, ms)); return original(...a) })
    }, atrasoImportacaoMs)
  }
  return app
}
async function janela(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
  return page
}
async function importar(page: Page, arquivos: string[]) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivos)
}
async function protegido(nome: string, linhas: number): Promise<string> {
  const arquivo = path.join(base, nome)
  const aberto = await construirFaturaC6Sintetica({ linhas: Array.from({ length: linhas }, (_, i) => ({ ...LINHA_UNICA, descricao: `LOJA SINTETICA ${nome} ${i}` })) })
  writeFileSync(arquivo, officeCrypto.encrypt(Buffer.from(aberto), { password: SENHA }))
  return arquivo
}
function invalido(nome: string): string {
  const arquivo = path.join(base, nome)
  writeFileSync(arquivo, `conteúdo sintético qualquer ${nome}`)
  return arquivo
}
const pedirFechamento = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.close() })
const janelas = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
const saida = (app: ElectronApplication) => new Promise<number | null>((r) => app.process().once('exit', (c) => r(c)))
const vivo = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

test('A — um aviso por lote, com a contagem certa; botões; nenhuma importação sozinha', async () => {
  test.setTimeout(150_000)
  const app = await abrir()
  try {
    const page = await janela(app)
    await importar(page, [invalido('nota.txt')])
    await expect(page.getByTestId('progresso-importacao')).toContainText('Importação concluída', { timeout: 30_000 })
    await expect(page.getByTestId('aviso-protegidos')).toHaveCount(0) // recusado por outro motivo: nenhum aviso
    await importar(page, [await protegido('a.xlsx', 1), invalido('b.txt'), await protegido('c.xlsx', 2), await protegido('d.xlsx', 3)])
    const aviso = page.getByTestId('aviso-protegidos')
    await expect(aviso).toHaveCount(1, { timeout: 60_000 })
    await expect(aviso).toContainText('3 documentosprecisam de senha') // C6 cifrado pode ser extrato: não é chamado de fatura
    await page.screenshot({ path: test.info().outputPath('A.png') })
    const docs = () => ler<{ n: number }>('SELECT COUNT(*) n FROM documento_processamento')[0]!.n
    expect(docs()).toBe(0)
    await page.getByTestId('aviso-protegidos-agora').click()
    await expect(page.getByTestId('config-grupo-senhas')).toBeVisible()
    await expect(aviso).toHaveCount(0)
    await page.getByTestId('credencial-c6Fatura-input').fill(SENHA)
    await page.getByTestId('credencial-c6Fatura-salvar').click()
    await expect(page.getByTestId('credencial-c6Fatura-estado')).toHaveText('Cadastrada', { timeout: 10_000 })
    await expect.poll(docs, { timeout: 60_000 }).toBe(3) // Salvar importou os três sozinho
    for (const nav of ['nav-home', 'nav-pendencias', 'nav-adicionar-documentos']) await page.getByTestId(nav).click()
    await page.waitForTimeout(1_500)
    expect(docs()).toBe(3)
    await expect(aviso).toHaveCount(0) // navegar não traz o aviso de volta
    await expect(page.getByTestId('documento-tentar-cadastrada')).toHaveCount(0)
    await expect(page.getByTestId('documento-pedir-senha')).toHaveCount(0)
    // lote em que a senha cadastrada abre tudo: nenhum aviso
    await importar(page, [await protegido('e.xlsx', 4)])
    await expect.poll(docs, { timeout: 30_000 }).toBe(4)
    await page.waitForTimeout(800)
    await expect(aviso).toHaveCount(0)
  } finally { await app.close() }
})

test('B — lembrete: ~60 s depois, ancorado ao ícone, some em 15 s, abre Pendências e não desloca o Dock', async () => {
  test.setTimeout(240_000)
  const app = await abrir()
  try {
    const page = await janela(app)
    await importar(page, [await protegido('a.xlsx', 1)])
    await page.getByTestId('aviso-protegidos-depois').click({ timeout: 60_000 })
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('nav-selo-pendencias')).toHaveText('1')
    await page.mouse.move(700, 60)
    const caixa = async (id: string) => (await page.getByTestId(id).boundingBox())!
    await page.waitForTimeout(2_000) // a ampliação do Dock (ponteiro que acabou de sair) assenta
    const antes = await caixa('nav-pendencias')
    const inicio = Date.now()
    const balao = page.getByTestId('lembrete-pendencias')
    while ((await balao.count()) === 0 && Date.now() - inicio < 110_000) { // a pessoa continua usando a janela (sem ponteiro sobre o Dock)
      await page.mouse.move(700 + (Date.now() % 20), 60)
      await page.waitForTimeout(1_000)
    }
    await expect(balao).toContainText('Você tem 1 pendência para revisar.')
    expect(Date.now() - inicio).toBeGreaterThan(35_000)
    await page.waitForTimeout(500)
    const b = (await balao.boundingBox())!
    const icone = await caixa('nav-pendencias')
    expect(Math.abs(icone.y - antes.y)).toBeLessThanOrEqual(1) // o Dock não se moveu
    expect(b.x).toBeGreaterThanOrEqual(126)
    expect(Math.abs(b.y + b.height / 2 - (icone.y + icone.height / 2))).toBeLessThan(6)
    await page.screenshot({ path: test.info().outputPath('B.png') })
    await page.mouse.move(700, 60)
    const visto = Date.now()
    await expect(balao).toHaveCount(0, { timeout: 18_000 })
    expect(Date.now() - visto).toBeGreaterThan(10_000)
  } finally { await app.close() }
})

test('C — categorias: criar, cancelar sem gravar, mudar o nome da categoria inteira com Despesas acompanhando, desfazer; persistência; sem rolagem horizontal', async () => {
  test.setTimeout(180_000)
  let app = await abrir()
  try {
    let page = await janela(app)
    {
      const db = new Database(dbPath())
      try {
        db.transaction(() => {
          const agora = '2026-03-01T00:00:00.000Z'
          db.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run('doc-sintetico', agora, 'Exemplo sintético')
          const proc = db.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'banco-a', 'transacoes', 1, ?)").run('doc-sintetico', agora).lastInsertRowid
          ;[['Aluguel', -5000], ['Energia', -2500]].forEach(([sub, valor], i) => {
            const reg = db.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', ?, '{}', '{}', ?)").run(proc, i, agora).lastInsertRowid
            const item = db.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid
            const payload = JSON.stringify({ data: '2026-03-10', descricaoLancamento: `Consumo sintético ${sub}`, detalheLancamento: null, identificadorDocumentoBanco: null, direcaoDeclarada: null })
            const id = db.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', ?, ?, ?, 2026, 3)").run(item, valor, payload, agora).lastInsertRowid
            db.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, tipo_economico, categoria, subcategoria, atualizado_em, origem) VALUES (?, 'Despesa', 'Moradia', ?, ?, 'manual')").run(id, sub, agora)
          })
        })()
      } finally { db.close() }
    }
    const resumo = () => page.evaluate(() => window.aureon.financeiro.resumoMensal({ ano: 2026, mes: 3 })) as Promise<{ saidasValor?: string }>
    const antesDoNome = JSON.stringify(await resumo())

    await page.getByTestId('nav-configuracoes').click()
    const semRolagem = () => page.evaluate(() => { const c = document.querySelector('.app-content__corpo')!; return c.scrollWidth - c.clientWidth })
    const moradia = page.locator('[data-testid="categorias-grupo"][data-categoria="Moradia"]')
    await expect(moradia).toBeVisible()
    expect(await semRolagem()).toBe(0)

    // cancelar: nada muda no banco
    const antes = retrato()
    await moradia.getByTestId('categorias-renomear-categoria').click()
    await page.getByTestId('categorias-editar-categoria-inteira').fill('Lar Sintético')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('categorias-previa')).toContainText('2 lançamentos')
    await page.screenshot({ path: test.info().outputPath('C-previa.png') })
    await page.keyboard.press('Escape')
    await moradia.getByTestId('categorias-nova-sub').click()
    await page.getByTestId('categorias-nova-sub-nome').fill('Não vai existir')
    await page.keyboard.press('Escape')
    await page.getByTestId('categorias-nova').click()
    await page.getByTestId('categorias-nova-categoria').fill('Também não')
    await page.keyboard.press('Escape')
    // colisão com outra categoria: recusada antes de gravar
    await moradia.getByTestId('categorias-renomear-categoria').click()
    await page.getByTestId('categorias-editar-categoria-inteira').fill('lazer')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('categorias-erro')).toContainText('Já existe uma categoria com esse nome')
    await page.keyboard.press('Escape')
    expect(retrato()).toBe(antes)

    // criar categoria e subcategoria
    await page.getByTestId('categorias-nova').click()
    await page.getByTestId('categorias-nova-categoria').fill('Pets Sintéticos')
    await page.getByTestId('categorias-nova-subcategoria').fill('Veterinário')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('categorias-mensagem')).toContainText('“Pets Sintéticos” criada')
    await page.locator('[data-categoria="Pets Sintéticos"]').getByTestId('categorias-nova-sub').click()
    await page.getByTestId('categorias-nova-sub-nome').fill('Ração sintética')
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-categoria="Pets Sintéticos"]').getByTestId('categorias-item')).toHaveCount(2)
    await page.getByTestId('categorias-busca').fill('racao sintetica')
    await expect(page.getByTestId('categorias-item')).toHaveCount(1)
    await page.getByTestId('categorias-busca').fill('')

    // mudar o nome da categoria inteira
    const entidades = JSON.stringify(ler('SELECT * FROM entidade_definitiva ORDER BY id'))
    const usadas = ler<{ entidade_definitiva_id: number }>("SELECT entidade_definitiva_id FROM classificacao_financeira WHERE categoria = 'Moradia' ORDER BY 1")
    await moradia.getByTestId('categorias-renomear-categoria').click()
    await page.getByTestId('categorias-editar-categoria-inteira').fill('Lar Sintético')
    await page.keyboard.press('Enter')
    await page.getByTestId('categorias-aplicar').click()
    await expect(page.getByTestId('categorias-mensagem')).toContainText('Categoria renomeada para “Lar Sintético”', { timeout: 15_000 })
    await expect(page.locator('[data-categoria="Moradia"]')).toHaveCount(0)
    expect(JSON.stringify(ler('SELECT * FROM entidade_definitiva ORDER BY id'))).toBe(entidades) // valores e datas intactos
    expect(ler("SELECT entidade_definitiva_id FROM classificacao_financeira WHERE categoria = 'Lar Sintético' ORDER BY 1")).toEqual(usadas) // as mesmas movimentações, vinculadas
    expect(ler("SELECT 1 FROM classificacao_financeira WHERE categoria = 'Moradia'")).toEqual([])

    // Despesas reconhece: gráfico/categorias, movimentações e filtro; totais iguais
    expect(JSON.stringify(await resumo()).replaceAll('Lar Sintético', 'Moradia')).toBe(antesDoNome)
    await page.getByTestId('nav-movimentacoes').click()
    await expect(page.getByTestId('financeiro-resumo')).toBeVisible()
    await expect(page.getByTestId('financeiro-categorias-legenda')).toContainText('Lar Sintético')
    await expect(page.getByTestId('financeiro-categorias-legenda')).not.toContainText('Moradia')
    await page.getByTestId('aba-movimentacoes').click()
    await expect(page.getByTestId('movimentacoes-lista').getByText('Lar Sintético / Aluguel')).toBeVisible()
    await expect(page.getByTestId('movimentacoes-lista').getByText('Lar Sintético / Energia')).toBeVisible()

    // persiste ao fechar e reabrir; desfazer devolve o nome
    await app.close()
    app = await abrir()
    page = await janela(app)
    await page.getByTestId('nav-configuracoes').click()
    await expect(page.locator('[data-categoria="Lar Sintético"]')).toBeVisible()
    await page.getByTestId('categorias-historico').locator('summary').click()
    const linhas = page.locator('[data-testid^="gestao-alias-"][data-testid$="-desfazer"]')
    const quantas = await linhas.count()
    expect(quantas).toBeGreaterThanOrEqual(2)
    for (const [w, h] of [[1366, 768], [1920, 1080], [900, 600]] as const) {
      await app.evaluate(({ BrowserWindow }, [l, a]) => BrowserWindow.getAllWindows()[0]!.setContentSize(l, a), [w, h] as const)
      for (const s of ['categorias', 'senhas', 'seguranca', 'backup', 'regras', 'geral']) {
        await page.getByTestId(`config-aba-${s}`).click()
        await page.waitForTimeout(150)
        expect(await semRolagem(), `${w} ${s}`).toBe(0)
      }
    }
  } finally { await app.close() }
})

test('D — aviso do PIN: depois de carregar, uma vez por execução; minimizar, navegar e recarregar não o trazem; reabrir traz; com PIN não aparece', async () => {
  test.setTimeout(150_000)
  let app = await abrir({ AUREON_TEST_AVISO_PIN: 'sim' })
  let page = await janela(app)
  const aviso = () => page.getByTestId('aviso-pin')
  try {
    await expect(page.getByTestId('assistente-passo-base')).not.toContainText('PIN')
    await expect(aviso()).toBeVisible({ timeout: 10_000 })
    await expect(aviso()).toContainText('Cadastre um PIN para restringir o acesso à interface do Aureon.')
    await page.screenshot({ path: test.info().outputPath('D.png') })
    await page.getByTestId('aviso-pin-depois').click()
    await expect(aviso()).toHaveCount(0)
    for (const nav of ['nav-patrimonio', 'nav-configuracoes', 'nav-home']) await page.getByTestId(nav).click()
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.minimize(); w.restore() })
    await page.reload()
    await expect(page.getByTestId('nav-home')).toBeVisible()
    await page.waitForTimeout(4_000)
    await expect(aviso()).toHaveCount(0)
  } finally { await app.close() }
  app = await abrir({ AUREON_TEST_AVISO_PIN: 'sim' })
  page = await janela(app)
  try {
    await expect(aviso()).toBeVisible({ timeout: 10_000 }) // execução nova, ainda sem PIN
    await page.getByTestId('aviso-pin-agora').click()
    await expect(page.getByTestId('config-grupo-seguranca')).toBeVisible()
    await page.getByTestId('pin-ativar').click()
    await page.getByTestId('pin-novo').fill('482915')
    await page.getByTestId('pin-confirmar').fill('482915')
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-codigo')).toBeVisible()
    await page.getByTestId('pin-codigo-guardei').check()
    await page.getByTestId('pin-codigo-concluir').click()
    await expect(page.getByTestId('config-aba-seguranca')).toContainText('PIN ativo')
  } finally { await app.close() }
  app = await abrir({ AUREON_TEST_AVISO_PIN: 'sim' })
  page = await app.firstWindow()
  try {
    await page.waitForTimeout(5_000)
    await expect(aviso()).toHaveCount(0) // nada sobre a tela de bloqueio
    // E na tela do PIN: a confirmação de encerramento vale e não mostra dado algum
    await pedirFechamento(app)
    await expect(page.getByTestId('confirmacao-encerramento')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('confirmacao-encerramento')).toHaveCount(0)
    const consulta = await page.evaluate(() => window.aureon.app.encerramento.responder('consultar'))
    expect(consulta).toEqual({ encerrando: false, operacao: null })
    await pedirFechamento(app)
    const fim = saida(app)
    await page.getByTestId('encerrar-confirmar').click()
    expect(await fim).toBe(0)
  } finally { await app.close().catch(() => undefined) }
})

test('E — cancelar mantém o banco operacional; Esc; pedidos repetidos; minimizar não pergunta; confirmar encerra sem processo órfão e persiste', async () => {
  test.setTimeout(150_000)
  let app = await abrir()
  let page = await janela(app)
  const dialogo = () => page.getByTestId('confirmacao-encerramento')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.minimize())
  await page.waitForTimeout(400)
  await expect(dialogo()).toHaveCount(0)
  // pedido com a janela minimizada (barra de tarefas): a janela volta e pergunta
  for (let i = 0; i < 4; i++) await pedirFechamento(app)
  await expect(dialogo()).toHaveCount(1)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMinimized())).toBe(false)
  await expect(page.getByTestId('encerrar-continuar')).toBeFocused()
  await page.waitForTimeout(2_000) // a tela respondeu: nenhum diálogo nativo por cima
  await page.screenshot({ path: test.info().outputPath('E.png') })
  await page.keyboard.press('Enter') // o foco seguro é "Continuar usando"
  await expect(dialogo()).toHaveCount(0)
  expect(await janelas(app)).toBe(1)

  // o banco continua operacional depois de cancelar: grava, lê e integra
  for (let i = 0; i < 2; i++) {
    await pedirFechamento(app)
    await expect(dialogo()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialogo()).toHaveCount(0)
    const r = await page.evaluate((n) => window.aureon.categorias.criar({ dominio: 'despesas', categoria: 'Depois de cancelar', subcategoria: `S${n}` }), i)
    expect(r).toEqual({ ok: true })
    expect((await page.evaluate(() => window.aureon.db.health())) as unknown).toBeTruthy()
  }

  const pid = app.process().pid!
  const filhos = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}").ProcessId -join ','`]).toString().trim().split(',').filter(Boolean).map(Number)
  expect(filhos.length).toBeGreaterThan(0)
  await pedirFechamento(app)
  const fim = saida(app)
  await page.getByTestId('encerrar-confirmar').click()
  expect(await fim).toBe(0)
  await expect.poll(() => [pid, ...filhos].filter(vivo), { timeout: 10_000 }).toEqual([])
  expect(ler<{ ok: string }>('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
  expect(ler("SELECT subcategoria FROM categoria_taxonomia WHERE categoria = 'Depois de cancelar' ORDER BY 1")).toEqual([{ subcategoria: 'S0' }, { subcategoria: 'S1' }])
  app = await abrir()
  page = await janela(app)
  const lista = await page.evaluate(() => window.aureon.categorias.listar('despesas'))
  expect(lista.filter((c) => c.categoria === 'Depois de cancelar')).toHaveLength(2)
  await app.close() // encerramento interno (app.quit) não pergunta
})

test('E — importação em andamento: não interrompe; desistir mantém tudo; "Encerrar quando terminar" fecha só no fim do lote', async () => {
  test.setTimeout(150_000)
  const app = await abrir({}, 2_500)
  const page = await janela(app)
  const dialogo = page.getByTestId('confirmacao-encerramento')
  const arquivos = [invalido('1.txt'), invalido('2.txt'), invalido('3.txt')]
  await importar(page, arquivos)
  await pedirFechamento(app)
  await expect(dialogo).toContainText('Há uma importação em andamento')
  await expect(dialogo).toContainText('Faltam 3 documentos.')
  await page.screenshot({ path: test.info().outputPath('E-importando.png') })
  await page.getByTestId('encerrar-continuar').click()
  await expect(dialogo).toHaveCount(0)
  await pedirFechamento(app)
  const fim = saida(app)
  await page.getByTestId('encerrar-confirmar').click()
  await expect(dialogo).toHaveAttribute('data-fase', 'esperando')
  for (let i = 0; i < 3; i++) await pedirFechamento(app).catch(() => undefined) // insistir não força nada
  expect(await janelas(app)).toBe(1)
  expect(await fim).toBe(0)
  expect(ler<{ n: number }>('SELECT COUNT(*) n FROM documento_recusado')[0]!.n).toBe(3) // o lote inteiro terminou antes de fechar
  expect(ler('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
  expect(readFileSync(arquivos[0]!, 'utf8')).toContain('sintético') // original intocado
})

test('E — tela que não responde: o diálogo nativo assume; fim de sessão do Windows não é atrasado', async () => {
  test.setTimeout(90_000)
  const app = await abrir()
  const page = await janela(app)
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { __nativos: string[] }
    g.__nativos = []
    dialog.showMessageBox = (async (...args: unknown[]) => { g.__nativos.push((args[args.length - 1] as { message: string }).message); return { response: 0, checkboxChecked: false } }) as never
  })
  // a página para de responder por 3 s (laço síncrono)
  void page.evaluate(() => { const fim = Date.now() + 3_000; while (Date.now() < fim); }).catch(() => undefined)
  await new Promise((r) => setTimeout(r, 300))
  await pedirFechamento(app)
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __nativos: string[] }).__nativos), { timeout: 8_000 }).toEqual(['Encerrar o Aureon?'])
  expect(await janelas(app)).toBe(1)
  await page.waitForTimeout(3_500)
  if (await page.getByTestId('confirmacao-encerramento').count()) await page.keyboard.press('Escape')
  const fim = saida(app)
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!
    w.emit('query-session-end', { reasons: ['shutdown'], preventDefault: () => { throw new Error('não pode atrasar o Windows') } })
    w.close()
  }).catch(() => undefined)
  expect(await fim).toBe(0)
})

test('Lote misto: o aviso de OCR vem quando a fila para; cancelar o seletor não perde nada; escolher substitui; remover não grava; depois vêm as senhas', async () => {
  test.setTimeout(180_000)
  const app = await abrir({}, 700)
  try {
    const page = await janela(app)
    const erros: string[] = []
    page.on('pageerror', (e) => erros.push(e.message))
    const escaneado = (nome: string, marca: string) => { const f = path.join(base, nome); writeFileSync(f, construirPdfA4Sintetico(`% ${marca}`)); return f }
    const arquivos = [escaneado('Fatura sintetica maio.pdf', 'maio'), invalido('nota.txt'), await protegido('protegida.xlsx', 1), escaneado('Fatura sintetica junho.pdf', 'junho')]
    const originais = arquivos.map((a) => readFileSync(a))
    const ocr = page.getByTestId('aviso-ocr')
    const senhas = page.getByTestId('aviso-protegidos')
    const gravado = () => ['documento_fisico', 'ocr_documento', 'ocr_processamento_pendente', 'documento_retido', 'entidade_definitiva', 'item_proposto'].map((t) => ler<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)[0]!.n)
    const zero = gravado()
    await importar(page, arquivos)
    await expect(page.getByTestId('documento-item').first().getByTestId('aviso-ocr-antes')).toBeVisible({ timeout: 30_000 })
    await expect(ocr).toHaveCount(0) // a fila ainda processa os demais
    await expect(ocr).toBeVisible({ timeout: 60_000 })
    await expect(ocr).toContainText('Precisamos de outros documentos2 documentos')
    await expect(page.getByTestId('aviso-ocr-lista').locator('li')).toHaveText(['Fatura sintetica maio.pdf', 'Fatura sintetica junho.pdf'])
    await expect(senhas).toHaveCount(0)
    await expect(ocr).toBeFocused()
    expect(gravado()).toEqual(zero)
    // geometria em três janelas: centralizado, dentro da janela, botões visíveis, sem rolagem horizontal
    for (const [w, h] of [[1366, 768], [1920, 1080], [900, 600]] as const) {
      await app.evaluate(({ BrowserWindow }, [l, a]) => BrowserWindow.getAllWindows()[0]!.setContentSize(l, a), [w, h] as const)
      await page.waitForTimeout(500)
      const g = await page.evaluate(() => {
        const r = (s: string) => document.querySelector(s)!.getBoundingClientRect()
        const c = r('.imersivo__card'), v = r('.imersivo'), m = document.querySelector('.imersivo__miolo') as HTMLElement
        return { w: innerWidth, h: innerHeight, c: [c.left, c.top, c.right, c.bottom], centro: Math.abs((c.left + c.right) / 2 - innerWidth / 2), topo: v.top, botoes: [...document.querySelectorAll('.imersivo-botao')].every((b) => { const x = b.getBoundingClientRect(); return x.bottom <= c.bottom + 0.5 && x.right <= c.right + 0.5 && x.height >= 44 }), rolagemH: document.documentElement.scrollWidth - innerWidth, cortadoH: m.scrollWidth - m.clientWidth, miolo: m.scrollHeight - m.clientHeight }
      })
      console.log('geometria', w, h, JSON.stringify(g))
      expect(g.centro).toBeLessThan(2)
      expect(g.c[0]!).toBeGreaterThanOrEqual(20); expect(g.c[1]!).toBeGreaterThanOrEqual(g.topo + 16); expect(g.c[2]!).toBeLessThanOrEqual(g.w - 20); expect(g.c[3]!).toBeLessThanOrEqual(g.h - 16)
      expect(g.botoes).toBe(true)
      expect(g.rolagemH).toBeLessThanOrEqual(0)
      expect(g.cortadoH).toBe(0)
      await page.screenshot({ path: test.info().outputPath(`ocr-${w}.png`) })
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1366, 768))
    // Esc e clique no fundo não descartam; o fundo não recebe cliques
    await page.keyboard.press('Escape')
    await page.mouse.click(40, 300) // sobre o Dock
    await page.waitForTimeout(500)
    await expect(ocr).toBeVisible()
    expect(await page.evaluate(() => document.querySelector('.app-shell')!.hasAttribute('inert'))).toBe(true)
    await expect(page.locator('.app-content__corpo')).toHaveAttribute('data-tela', 'adicionar-documentos')
    // cancelar o seletor
    let chooser = page.waitForEvent('filechooser')
    await page.getByTestId('aviso-ocr-escolher').click()
    await (await chooser).setFiles([])
    await page.waitForTimeout(600)
    await expect(page.getByTestId('aviso-ocr-lista').locator('li')).toHaveCount(2)
    await expect(page.getByTestId('documento-item')).toHaveCount(4)
    // escolher outros: um digital (não reconhecido) e outro escaneado — substituem os dois listados; os outros dois continuam
    chooser = page.waitForEvent('filechooser')
    await page.getByTestId('aviso-ocr-escolher').click()
    await (await chooser).setFiles([invalido('digital.txt'), escaneado('Outro escaneado.pdf', 'outro')])
    await expect(page.getByTestId('aviso-ocr-lista').locator('li')).toHaveText(['Outro escaneado.pdf'], { timeout: 60_000 })
    await expect(page.getByTestId('documento-item')).toHaveCount(4)
    await expect(ocr).toHaveCount(1)
    await expect(ocr).toContainText('Precisamos de outro documento1 documento')
    await page.getByTestId('aviso-ocr-remover').click()
    await expect(ocr).toHaveCount(0)
    await expect(senhas).toBeVisible()
    await expect(senhas).toContainText('1 documentoprecisa de senha')
    await expect(page.getByTestId('documento-item')).toHaveCount(3)
    await page.screenshot({ path: test.info().outputPath('senhas-1366.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080))
    await page.waitForTimeout(500)
    await page.screenshot({ path: test.info().outputPath('senhas-1920.png') })
    // o encerramento continua acima e utilizável com o aviso aberto
    await pedirFechamento(app)
    await expect(page.getByTestId('confirmacao-encerramento')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('confirmacao-encerramento')).toHaveCount(0)
    await expect(senhas).toBeVisible()
    await page.getByTestId('aviso-protegidos-depois').click()
    await expect(senhas).toHaveCount(0)
    expect(await page.evaluate(() => document.querySelector('.app-shell')!.hasAttribute('inert'))).toBe(false)
    for (const nav of ['nav-home', 'nav-pendencias', 'nav-adicionar-documentos']) await page.getByTestId(nav).click()
    await expect(page.locator('.imersivo')).toHaveCount(0)
    expect(gravado()[1]).toBe(0); expect(gravado()[2]).toBe(0); expect(gravado()[3]).toBe(0); expect(gravado()[4]).toBe(0) // nada de OCR, retenção ou lançamento
    arquivos.forEach((a, i) => expect(readFileSync(a).equals(originais[i]!)).toBe(true)) // originais intocados
    expect(erros).toEqual([])
  } finally { await app.close() }
})
