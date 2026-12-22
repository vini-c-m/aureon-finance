import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import officeCrypto from 'officecrypto-tool'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 *  No Electron REAL — reprodução do que a auditoria do notebook de teste observou: documento protegido recusado por falta de senha e, fora da tela
 * Documentos, nenhum aviso (Home "Tudo certo", Pendências sem nada). Perfil, banco, APPDATA e LOCALAPPDATA DESCARTÁVEIS; a fatura C6 é 100% SINTÉTICA, cifrada
 * com uma senha só deste teste; um segundo arquivo (texto qualquer) dá a recusa "não reconhecido". Nenhuma credencial real é lida (LOCALAPPDATA isolado).
 *
 *  1. Sem senha: a recusa aparece no resultado com o motivo, na Home ("precisa de você") e em Pendências (Documentos e Revisões).
 *  2. Fechar e reabrir: o resultado da sessão some, mas a recusa CONTINUA na Home e em Pendências (persistida).
 *  3. Cadastrar a senha: o arquivo desta sessão é importado SOZINHO e o aviso some da Home; reenviar o mesmo arquivo depois não duplica.
 *  4. "Dispensar aviso" no documento não reconhecido: some; o histórico continua no banco (importado / dispensado), nada apagado.
 */
const SENHA = 'senha-sintetica-e2e-recusa-000'
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-recusa-')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }) } catch { /* temporário */ } })

const dbPath = () => path.join(base, 'aureon.db')
function abrir(): Promise<ElectronApplication> {
  return electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: { ...(process.env as Record<string, string>), AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json') }
  })
}
async function janela(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
  return page
}
/** O lote terminou com recusa por senha, então o aviso central aparece e bloqueia a tela; a pessoa escolhe "Cadastrar depois" e segue pelo card. */
async function adiarAviso(page: Page) {
  await page.getByTestId('aviso-protegidos-depois').click({ timeout: 30_000 })
  await expect(page.getByTestId('aviso-protegidos')).toHaveCount(0)
}
async function enviar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  await expect(page.getByTestId('progresso-importacao')).toContainText('Importação concluída', { timeout: 30_000 })
}
const contar = (sql: string) => {
  const d = new Database(dbPath(), { readonly: true })
  try { return Number((d.prepare(sql).pluck().get() as number) ?? 0) } finally { d.close() }
}
const linhas = () => {
  const d = new Database(dbPath(), { readonly: true })
  try { return d.prepare('SELECT nome_arquivo, motivo, tentativas, resolucao FROM documento_recusado ORDER BY id').all() } finally { d.close() }
}

test('documento recusado: aviso na Home e em Pendências, persiste ao reabrir, some ao importar o mesmo arquivo; dispensar guarda o histórico', async () => {
  test.setTimeout(240_000)
  const fatura = path.join(base, 'fatura-c6-sintetica.xlsx')
  writeFileSync(fatura, officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })), { password: SENHA }))
  const desconhecido = path.join(base, 'anotacoes.txt')
  writeFileSync(desconhecido, 'texto qualquer que nao e documento financeiro\n')

  // 1) sem senha
  let app = await abrir()
  try {
    const page = await janela(app)
    await enviar(page, fatura)
    await adiarAviso(page)
    // O rótulo deixou de presumir ("Senha ausente ou incorreta").
    await expect(page.getByTestId('documento-motivo-recusa')).toContainText('Arquivo protegido por senha')
    await enviar(page, desconhecido)
    await expect(page.getByTestId('documento-motivo-recusa').nth(1)).toContainText('Documento não reconhecido')
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-decisao-documentosRecusados')).toContainText('2 documentos foram recusados', { timeout: 20_000 })
    await expect(page.getByTestId('home-sem-pendencias')).toHaveCount(0)
  } finally { await app.close() }
  expect(linhas()).toEqual([
    { nome_arquivo: 'fatura-c6-sintetica.xlsx', motivo: 'senha', tentativas: 1, resolucao: null },
    { nome_arquivo: 'anotacoes.txt', motivo: 'nao_reconhecido', tentativas: 1, resolucao: null }
  ])

  // 2) reabrir: persiste
  app = await abrir()
  try {
    const page = await janela(app)
    // Reaberto, a própria tela Documentos mostra o que continua recusado, quais são e como resolver
    await page.getByTestId('nav-adicionar-documentos').click()
    await page.getByTestId('docs-aba-recusados').click()
    await expect(page.getByTestId('documentos-recusados-resumo')).toHaveText('0 documentos importados · 2 recusados precisam de atenção', { timeout: 20_000 })
    await expect(page.getByTestId('documentos-recusados')).toContainText('fatura-c6-sintetica.xlsx')
    await expect(page.getByTestId('documentos-recusados')).toContainText('anotacoes.txt')
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-decisao-documentosRecusados')).toContainText('2 documentos foram recusados', { timeout: 20_000 })
    await page.getByTestId('nav-pendencias').click()
    // Visão geral: a recusa está na fila "precisa de você"; o quadro de consultas não se apresenta mais como "fontes verificadas" (documentos)
    await expect(page.getByTestId('pc-abrir-documentosRecusados')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('#pc-t-fontes')).toHaveText('Consultas de pendências')
    // notebook de teste: "Documentos e Revisões 0" — agora o submódulo conta as 2 recusas
    await expect(page.getByTestId('pc-aba-documentos')).toContainText('2')
    await page.getByTestId('pc-aba-documentos').click()
    await page.getByTestId('pc-cartao-documentosRecusados').click()
    const secao = page.getByTestId('documentos-recusados')
    await expect(secao).toContainText('fatura-c6-sintetica.xlsx')
    await expect(secao.locator('[data-motivo="senha"]')).toHaveAttribute('data-situacao-senha', 'nenhuma-cadastrada', { timeout: 10_000 })
    await expect(secao.locator('[data-motivo="nao_reconhecido"]')).toContainText('Documento não reconhecido')

    // 4) dispensar o não reconhecido (decisão humana)
    await secao.locator('[data-motivo="nao_reconhecido"] button', { hasText: 'Dispensar aviso' }).click()
    await expect(secao.locator('[data-motivo="nao_reconhecido"]')).toHaveCount(0, { timeout: 10_000 })
    await page.keyboard.press('Escape')

    // 3) mesma sessão: tentar sem senha de novo, cadastrar a senha, reenviar o MESMO arquivo
    await enviar(page, fatura)
    await adiarAviso(page)
    await expect(page.getByTestId('resumo-arquivos-recusados')).toContainText('1 não importado')
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-senhas').click() // Seções em abas
    await page.getByTestId('credencial-c6Fatura-input').fill(SENHA)
    await page.getByTestId('credencial-c6Fatura-salvar').click()
    await expect(page.getByTestId('credencial-c6Fatura-estado')).toHaveText('Cadastrada', { timeout: 10_000 })
    await expect(page.getByTestId('reprocessamento-importados')).toContainText('1 documento foi importado', { timeout: 30_000 })
    await page.getByTestId('nav-adicionar-documentos').click()
    await expect(page.getByTestId('documento-item').first().getByTestId('documento-estado')).toContainText('Fatura de cartão C6', { timeout: 30_000 })
    await expect(page.getByTestId('resumo-arquivos-recusados')).toContainText('0 não importados')
    await enviar(page, fatura)
    await expect(page.getByTestId('documento-item').nth(1).getByTestId('documento-estado')).toContainText('Fatura de cartão C6', { timeout: 30_000 })
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(1)
    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home-decisao-documentosRecusados')).toHaveCount(0, { timeout: 20_000 })
    expect(await page.locator('body').innerText()).not.toContain(SENHA)
  } finally { await app.close() }
  expect(linhas()).toEqual([
    { nome_arquivo: 'fatura-c6-sintetica.xlsx', motivo: 'senha', tentativas: 2, resolucao: 'importado' },
    { nome_arquivo: 'anotacoes.txt', motivo: 'nao_reconhecido', tentativas: 1, resolucao: 'dispensado' }
  ])
})

test('Sem senha, cadastrada não testada e cadastrada que não abriu — no escopo certo, sem importar sozinho nem trocar a senha guardada', async () => {
  test.setTimeout(240_000)
  const ERRADA = 'senha-sintetica-e2e-recusa-errada-111'
  const fatura = path.join(base, 'fatura-c6-escopo.xlsx')
  writeFileSync(fatura, officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })), { password: SENHA }))
  const saida: string[] = []
  const app = await abrir()
  try {
    const page = await janela(app)
    app.process().stdout?.on('data', (d: Buffer) => saida.push(d.toString()))
    app.process().stderr?.on('data', (d: Buffer) => saida.push(d.toString()))
    page.on('console', (m) => saida.push(m.text()))
    await enviar(page, fatura)
    await adiarAviso(page)
    // a lista persistida mora na aba "Recusados": o mesmo arquivo não aparece duas vezes na mesma vista
    await expect(page.getByTestId('documentos-recusados-resumo')).toContainText('1 recusado precisa de atenção')
    await expect(page.getByTestId('documentos-recusados')).toBeHidden()
    await page.getByTestId('limpar-resultados').click()
    await page.getByTestId('docs-aba-recusados').click()
    const item = page.getByTestId('documentos-recusados').locator('[data-motivo="senha"]')
    await expect(item).toHaveAttribute('data-situacao-senha', 'nenhuma-cadastrada', { timeout: 10_000 })

    const cadastrar = async (slot: 'itauFatura' | 'c6Extrato' | 'c6Fatura', senha: string) => {
      await page.getByTestId('nav-configuracoes').click()
      await page.getByTestId('config-aba-senhas').click() // Seções em abas
      await page.getByTestId(`credencial-${slot}-input`).fill(senha)
      await page.getByTestId(`credencial-${slot}-salvar`).click()
      await expect(page.getByTestId(`credencial-${slot}-estado`)).toHaveText('Cadastrada', { timeout: 10_000 })
      await page.getByTestId('nav-adicionar-documentos').click()
      await page.getByTestId('docs-aba-recusados').click()
    }
    // a senha do Itaú não muda nada num documento C6
    // Sem o arquivo nesta sessão (resultados limpos), salvar não tenta nada e Configurações pede o reenvio
    await cadastrar('itauFatura', ERRADA)
    await expect(item).toHaveAttribute('data-situacao-senha', 'nenhuma-cadastrada', { timeout: 10_000 })
    // uma senha C6 cadastrada depois: não testada; sem o arquivo na sessão, nada é importado
    await cadastrar('c6Extrato', ERRADA)
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-senhas').click()
    await page.getByTestId('credencial-c6Extrato-input').fill(ERRADA)
    await page.getByTestId('credencial-c6Extrato-salvar').click()
    await expect(page.getByTestId('reprocessamento-sem-arquivo')).toContainText('Envie esse arquivo de novo', { timeout: 15_000 })
    await expect(page.locator('.imersivo')).toHaveCount(0)
    await page.getByTestId('nav-adicionar-documentos').click()
    await page.getByTestId('docs-aba-recusados').click()
    await expect(item).toHaveAttribute('data-situacao-senha', 'cadastrada-nao-testada', { timeout: 10_000 })
    await expect(item).toContainText('ainda não foi testada neste arquivo')
    await expect(item.getByRole('button', { name: /Cadastrar/ })).toHaveCount(0)
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(0)
    expect(contar('SELECT tentativas FROM documento_recusado WHERE resolvido_em IS NULL')).toBe(1)

    // reenviar pela própria tela: a cadastrada é testada e não abre
    const escolher = page.waitForEvent('filechooser')
    await item.getByRole('button', { name: 'Escolher o arquivo de novo' }).click()
    await (await escolher).setFiles(fatura)
    await expect(page.getByTestId('documento-pedir-senha-texto')).toContainText('não o abriu', { timeout: 30_000 })
    await adiarAviso(page)
    await page.getByTestId('docs-aba-recusados').click()
    await expect(item).toHaveAttribute('data-situacao-senha', 'cadastrada-nao-abriu', { timeout: 10_000 })
    await expect(item).toContainText('Na última tentativa')
    // a mesma verdade em Pendências
    await page.getByTestId('nav-pendencias').click()
    await page.getByTestId('pc-aba-documentos').click()
    await page.getByTestId('pc-cartao-documentosRecusados').click()
    await expect(page.getByTestId('documentos-recusados').locator('[data-motivo="senha"]')).toHaveAttribute('data-situacao-senha', 'cadastrada-nao-abriu', { timeout: 10_000 })
    await page.keyboard.press('Escape')
    await page.getByTestId('nav-adicionar-documentos').click()

    await page.getByTestId('docs-aba-importacao').click()
    // cancelar, tentar de novo com a senha certa e "Lembrar": importa uma vez e a guardada não é substituída
    const guardada = readFileSync(path.join(base, 'local', 'AureonFinancePortfolioDev', 'secrets', 'c6-extrato-conta.dpapi'))
    const card = page.getByTestId('documento-item').first()
    await card.getByTestId('documento-senha-cancelar').click()
    await card.getByTestId('documento-senha-informar').click()
    await card.getByTestId('documento-senha-campo').fill(SENHA)
    await card.getByTestId('documento-senha-lembrar').check()
    await card.getByTestId('documento-senha-enviar').click()
    await expect(card.getByTestId('documento-estado')).toContainText('Fatura de cartão C6', { timeout: 30_000 })
    await expect(page.getByTestId('documentos-recusados-em-documentos')).toHaveCount(0, { timeout: 10_000 })
    expect(readFileSync(path.join(base, 'local', 'AureonFinancePortfolioDev', 'secrets', 'c6-extrato-conta.dpapi')).equals(guardada)).toBe(true)
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(1)
    await enviar(page, fatura)
    expect(contar("SELECT COUNT(*) FROM documento_processamento WHERE formato = 'c6-fatura'")).toBe(1)
    const visivel = await page.locator('body').innerText()
    for (const segredo of [SENHA, ERRADA]) expect(visivel).not.toContain(segredo)
  } finally { await app.close() }
  const banco = readFileSync(dbPath()).toString('latin1')
  for (const segredo of [SENHA, ERRADA]) {
    expect(saida.join('\n')).not.toContain(segredo)
    expect(banco).not.toContain(segredo)
  }
})
