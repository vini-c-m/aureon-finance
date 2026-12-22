import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { montarBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { gerarChaveCifraBase, gerarParAssinaturaBase, selarPacoteBase } from '../../app/secrets/pacote-base-conhecimento.js'
import { serializarChavesPublicas } from '../../app/secrets/chaves-publicas-base.js'
import { NOME_ARQUIVO_CHAVE_EMBARCADA, serializarChaveEmbarcada } from '../../app/secrets/chave-base-embarcada.js'
import { criarServicoPin } from '../../app/secrets/pin-privacidade.js'
import { definirCredencialDpapi } from '../../app/secrets/credencial-dpapi-dev.js'
import { criarPerfilLegadoSintetico } from '../helpers/perfil-legado-sintetico.js'

/**
 *  No Electron REAL — sem ativação e sem portão. Roda no build de desenvolvimento e, com `AUREON_PACKAGED_EXE`, no executável EMPACOTADO
 * (o mesmo `win-unpacked` que o NSIS instala). Perfil, banco, APPDATA e LOCALAPPDATA DESCARTÁVEIS; pacote, chave de conteúdo, assinatura, PIN e perfil
 * antigo 100% SINTÉTICOS (gerados aqui). Nenhum dado, senha ou chave real.
 *
 *  1. Instalação limpa: abre direto, a base v9 já está ativa, nenhuma senha/código/aviso de ativação; reabrir mantém; nenhuma rede.
 *  2. Instalação antiga (perfil v43 com dados + PIN): o primeiro acesso NÃO é bloqueado (nem portão, nem PIN antigo); os dados antigos ficam em
 *     `anterior-…` com backup conferido e NÃO são herdados; o perfil novo nasce vazio com a v9; o PIN novo pode ser configurado; os dados do perfil novo
 *     sobrevivem a fechar, reabrir e "atualizar" (outro build) — o início limpo acontece uma única vez.
 *  3. As senhas dos documentos protegidos (C6 extrato, C6 fatura, Itaú fatura) NÃO acompanham o perfil guardado: ficam no lugar, os
 *     mesmos bytes DPAPI, e Configurações as mostra cadastradas no perfil novo. Senhas 100% sintéticas, cifradas aqui pelo DPAPI do usuário de teste.
 */
process.env['AUREON_TEST_MODE'] = 'true' // o harness do perfil legado só monta bancos antigos dentro de um processo de teste
const EXE = process.env['AUREON_PACKAGED_EXE'] ?? ''
const empacotado = EXE !== ''
test.skip(empacotado && !existsSync(EXE), 'AUREON_PACKAGED_EXE aponta para um arquivo inexistente')

const PIN_ANTIGO = '246810'
const PIN_NOVO = '135790'
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-base-auto-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const dados = () => path.join(base, 'dados')
const dbPath = () => path.join(dados(), 'aureon.db')
const segredos = () => path.join(base, 'local', 'AureonFinancePortfolioDev', 'secrets')
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
const homeVisivel = (p: Page) => p.locator('.app-content__corpo[data-tela="home"]')
const consultar = <T>(sql: string): T[] => { const d = new Database(dbPath(), { readonly: true }); try { return d.prepare(sql).all() as T[] } finally { d.close() } }
const versaoAtiva = () => consultar<{ versao: number | null }>('SELECT versao FROM base_conhecimento_ativa WHERE id = 1')[0]?.versao ?? null
const anteriores = () => readdirSync(dados()).filter((n) => n.startsWith('anterior-'))

function abrir(extra: Record<string, string> = {}): Promise<ElectronApplication> {
  const env = { ...(process.env as Record<string, string>), AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(base, 'ref.json'), AUREON_TEST_RECURSOS_BASE: path.join(base, 'recursos'), AUREON_TEST_INICIO_PERFIL: 'sim', AUREON_TEST_BUILD_ID: 'build-1', ...extra }
  const perfil = `--user-data-dir=${path.join(base, 'perfil')}`
  return empacotado ? electron.launch({ executablePath: EXE, args: [perfil], env }) : electron.launch({ args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), perfil], env })
}

/** "Recursos do instalador" sintéticos: pacote v9 assinado + chave pública + chave de conteúdo embarcada (nenhum envelope, nenhuma senha). */
function recursosSinteticos(): void {
  const chave = gerarChaveCifraBase()
  const par = gerarParAssinaturaBase()
  const fontes = {
    despesas: { planoDeContas: [{ categoria: 'Casa', subcategoria: 'Manutenção' }], tabRegras: [], historico: [0, 1].map((k) => ({ palavraChave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção', sentido: null, ancora: `c-${k}` })), regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [] },
    patrimonio: { taxonomia: [{ categoria: 'Renda Variável', subcategoria: 'Ações' }], mapeamentoAtivos: [{ palavraChave: 'ATIV3', categoria: 'Renda Variável', subcategoria: 'Ações' }] }
  }
  mkdirSync(path.join(base, 'recursos'))
  writeFileSync(path.join(base, 'recursos', 'aureon-base-v9.aureonpack'), selarPacoteBase({ conteudo: montarBaseConhecimento(fontes).conteudo, versaoBase: 9, chaveCifra: chave, chaveAssinatura: par.privada }))
  writeFileSync(path.join(base, 'recursos', 'chaves-publicas.json'), serializarChavesPublicas([par.publica]))
  writeFileSync(path.join(base, 'recursos', NOME_ARQUIVO_CHAVE_EMBARCADA), serializarChaveEmbarcada(chave))
}

function vigiarRede(page: Page): string[] {
  const externas: string[] = []
  page.on('request', (r) => { const u = r.url(); if (/^https?:\/\//i.test(u) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(u)) externas.push(new URL(u).host) })
  return externas
}
async function semAtivacaoNemPortao(page: Page): Promise<void> {
  for (const id of ['abertura-ativar', 'abertura-ativacao-campo', 'abertura-integridade', 'aviso-motor-inativo', 'portao-perfil']) await expect(page.getByTestId(id)).toHaveCount(0)
  expect(await page.locator('body').innerText()).not.toMatch(/senha de ativa|c[óo]digo de ativa|Ative seu Aureon|Começar do zero|Continuar com meus dados/i)
}

test('instalação limpa: a base v9 já está ativa na primeira abertura — sem senha, código ou aviso; reabrir mantém; nenhuma rede', async () => {
  test.setTimeout(180_000)
  recursosSinteticos()
  let app = await abrir({ AUREON_BOAS_VINDAS: 'sim' })
  try {
    const page = await app.firstWindow()
    const rede = vigiarRede(page)
    await expect(page.getByTestId('abertura-entrar')).toBeVisible({ timeout: 30_000 })
    await semAtivacaoNemPortao(page)
    await page.getByTestId('abertura-entrar').click()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 30_000 })
    await semAtivacaoNemPortao(page)
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-regras').click() // Seções em abas
    await expect(page.getByTestId('base-situacao')).toContainText('Versão 9 ativa')
    expect(rede).toEqual([])
  } finally { await app.close() }
  expect(versaoAtiva()).toBe(9)
  expect(existsSync(path.join(segredos(), 'base-conhecimento-chave.dpapi'))).toBe(false) // nenhuma chave da base no DPAPI
  expect(anteriores()).toEqual([]) // instalação limpa: nada a guardar

  app = await abrir()
  try {
    const page = await app.firstWindow()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 30_000 })
    await semAtivacaoNemPortao(page)
  } finally { await app.close() }
  expect(versaoAtiva()).toBe(9)
})

test('instalação antiga com dados e PIN: primeiro acesso livre; dados antigos guardados com backup e NÃO herdados; PIN novo; o perfil novo sobrevive a reabrir e atualizar', async () => {
  test.setTimeout(300_000)
  recursosSinteticos()
  const legado = criarPerfilLegadoSintetico(dados())
  expect(legado.lancamentos).toBeGreaterThan(0)
  const hashOriginal = sha(dbPath())
  expect((await criarServicoPin({ caminho: path.join(segredos(), 'pin-privacidade.dpapi') }).criar(PIN_ANTIGO)).ok).toBe(true)
  const senhasDocumento = ['c6-extrato-conta.dpapi', 'c6-fatura-master.dpapi', 'itau-fatura.dpapi']
  for (const nome of senhasDocumento) definirCredencialDpapi(path.join(segredos(), nome), `senha-sintetica-${nome.length}`)
  const hashSenhas = senhasDocumento.map((nome) => sha(path.join(segredos(), nome)))

  // 1º acesso: sem portão e sem pedir o PIN antigo — direto na Home, perfil novo e vazio, base v9 ativa
  let app = await abrir()
  try {
    const page = await app.firstWindow()
    await expect(homeVisivel(page)).toHaveCount(1, { timeout: 60_000 })
    await semAtivacaoNemPortao(page)
    await expect(page.getByTestId('abertura-pin-titulo')).toHaveCount(0)
    // PIN novo pelo fluxo aprovado (Configurações)
    await page.getByTestId('nav-configuracoes').click()
    await page.getByTestId('config-aba-seguranca').click() // Seções em abas
    await page.getByTestId('pin-ativar').click()
    await page.getByTestId('pin-novo').fill(PIN_NOVO)
    await page.getByTestId('pin-confirmar').fill(PIN_NOVO)
    await page.getByTestId('pin-confirmar-acao').click()
    await expect(page.getByTestId('pin-codigo')).toBeVisible()
    await page.getByTestId('pin-codigo-guardei').check()
    await page.getByTestId('pin-codigo-concluir').click()
    await expect(page.getByTestId('pin-estado')).toHaveText('PIN ativo')
    // As senhas de documento continuam cadastradas no perfil novo
    await page.getByTestId('config-aba-senhas').click() // Seções em abas
    for (const slot of ['c6Extrato', 'c6Fatura', 'itauFatura']) await expect(page.getByTestId(`credencial-${slot}-estado`)).toHaveText('Cadastrada')
  } finally { await app.close() }

  // As senhas de documento ficaram no lugar, com os mesmos bytes, e não foram para o perfil guardado
  expect(senhasDocumento.map((nome) => sha(path.join(segredos(), nome)))).toEqual(hashSenhas)

  // o perfil antigo: guardado inteiro em anterior-*, com backup conferido e o PIN junto; nada herdado no novo
  const guardados = anteriores()
  expect(guardados).toHaveLength(1)
  expect(sha(path.join(dados(), guardados[0]!, 'aureon.db'))).toBe(hashOriginal)
  expect(existsSync(path.join(dados(), guardados[0]!, 'segredos-locais', 'pin-privacidade.dpapi'))).toBe(true)
  for (const nome of senhasDocumento) expect(existsSync(path.join(dados(), guardados[0]!, 'segredos-locais', nome)), nome).toBe(false)
  const backups = readdirSync(path.join(dados(), 'backups-reinicio'))
  expect(backups).toHaveLength(1)
  expect(backups[0]!.endsWith('.parcial')).toBe(false)
  expect(existsSync(path.join(dados(), 'backups-reinicio', backups[0]!, 'manifesto.json'))).toBe(true)
  expect(consultar<{ n: number }>('SELECT COUNT(*) n FROM entidade_definitiva')[0]!.n).toBe(0)
  expect(consultar<{ n: number }>('SELECT COUNT(*) n FROM documento_fisico')[0]!.n).toBe(0)
  expect(consultar<{ geracao: number }>('SELECT geracao FROM perfil_geracao')[0]!.geracao).toBe(2)
  expect(versaoAtiva()).toBe(9)

  // dado do PERFIL NOVO (sintético, gravado com o app fechado como uma importação deixaria) — precisa sobreviver a reabrir e a atualizar
  const d = new Database(dbPath())
  try { d.prepare("INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES ('perfil-novo-001', '2026-11-19T12:00:00.000Z', 'extrato-sintetico-novo.xlsx')").run() } finally { d.close() }

  for (const build of ['build-1', 'build-2-atualizado']) {
    app = await abrir({ AUREON_TEST_BUILD_ID: build, AUREON_BOAS_VINDAS: 'sim' })
    try {
      const page = await app.firstWindow()
      await expect(page.getByTestId('abertura-entrar')).toBeVisible({ timeout: 30_000 })
      await semAtivacaoNemPortao(page)
      await page.getByTestId('abertura-entrar').click()
      await expect(page.getByTestId('abertura-pin-titulo')).toHaveText('DIGITE SEU PIN') // o PIN NOVO protege o perfil novo
      await page.getByTestId('abertura-pin-campo').fill(PIN_NOVO)
      await page.getByTestId('abertura-pin-entrar').click()
      await expect(homeVisivel(page)).toHaveCount(1, { timeout: 30_000 })
    } finally { await app.close() }
    expect(anteriores(), `nenhum novo reinício em ${build}`).toEqual(guardados)
    expect(readdirSync(path.join(dados(), 'backups-reinicio'))).toEqual(backups)
    expect(consultar<{ id: string }>('SELECT id FROM documento_fisico').map((r) => r.id)).toEqual(['perfil-novo-001'])
    expect(versaoAtiva()).toBe(9)
  }
})
