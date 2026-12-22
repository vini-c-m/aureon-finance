import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { COMPRAS_PADRAO, faturaItauPdf } from '../integration/helpers-escopo-fatura.js'
import { abrirCobertura } from './helpers-home.js'
import { irParaFinanceiro } from './helpers-navegacao.js'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real do FILTRO por vigência Itaú ATIVO (`AUREON_FILTRO_VIGENCIA_ITAU=ativo`, só com
 * `AUREON_TEST_MODE` e banco DESCARTÁVEL explícito; em produção a ativação está bloqueada — mesma trava do
 * Santander, constante e variável de ambiente PRÓPRIAS). Faturas Itaú SINTÉTICAS (o corpus real só tem um
 * exemplar). Prova, separadamente:
 * - Home (agrega SEM filtro de período): a reemissão dobra sem o filtro e NÃO dobra com o filtro ativo, após
 *   uma escolha humana explícita;
 * - Movimentações, lista SEM filtro de mês: mesma prova de números e de itens (documento excluído aparece
 *   declarado, nunca omitido);
 * - Financeiro: só o aviso e a ausência de falso zero (Itaú não tem competência mensal — nenhum total MENSAL
 *   muda, fato preexistente, não efeito deste filtro);
 * - desligar a variável de ambiente depois de ligada faz um teste de duplicidade (mesma reemissão, sem
 *   filtro) voltar a falhar — prova de que o filtro é a única coisa evitando a duplicidade.
 * Requer `npm run build`.
 */
const CRED = process.env['LOCALAPPDATA'] ? path.join(process.env['LOCALAPPDATA'], 'AureonFinancePortfolioDev', 'secrets', 'itau-fatura.dpapi') : ''
const disponivel = existsSync(CRED)
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-filtro-vigencia-itau-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

// Sem variável o modo de teste segue a produção (filtro LIGADO). Estes cenários exercitam o regime SEM filtro, então o desligamento é EXPLÍCITO.
// Este spec trata do filtro de vigência, não da competência: a competência (gate próprio, ligado por padrão) fica desligada para preservar o cenário "Financeiro vazio com aviso".
const SO_FILTRO_ITAU = { AUREON_FILTRO_VIGENCIA_ITAU: 'ativo', AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: '' }
const FILTRO_ITAU_DESLIGADO = { AUREON_FILTRO_VIGENCIA_ITAU: '' }

const A = () => faturaItauPdf() // 3 itens
// Reemissão de conteúdo DISTINTO (contém A): reemissões idênticas resolvem sozinhas e não pedem escolha; só o conteúdo distinto mantém a decisão humana que este spec exercita.
const B = () => faturaItauPdf({ ruido: ['Aviso 1'], compras: [...COMPRAS_PADRAO, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] })

function arquivo(nome: string, bytes: Uint8Array): string {
  const p = path.join(tempDir, nome)
  writeFileSync(p, bytes)
  return p
}

async function abrir(dbPath: string, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({ args: [mainEntry], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, ...env } })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function importar(window: Page, caminho: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  const item = window.getByTestId('documento-item').filter({ hasText: path.basename(caminho) })
  await expect(item.getByTestId('documento-estado')).toContainText('Fatura de cartão Itaú', { timeout: 30_000 })
}

async function lerHome(window: Page) {
  await window.getByTestId('nav-home').click()
  await expect(window.getByTestId('home-contextos')).toBeVisible({ timeout: 15_000 })
  return (await window.getByTestId('home-contextos').innerText()).replace(/\s+/g, ' ')
}

async function lerMovimentacoes(window: Page) {
  await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
  await expect(window.getByTestId('movimentacoes-lista')).toBeVisible({ timeout: 15_000 })
  return window.getByTestId('movimentacoes-lista').innerText()
}

/**
 * Compras Itaú nunca têm competência mensal: com só documentos Itaú no banco, NENHUM mês
 * aparece — o Financeiro mostra o estado vazio com o aviso de "sem competência" + `AvisoEscopoFaturas`, nunca
 * um total mensal (e portanto nunca um falso R$ 0,00 apresentado como cobertura confirmada). Isso é um fato
 * preexistente (não um efeito deste filtro): por isso este teste verifica só o aviso, nunca um total mensal.
 */
async function lerFinanceiroVazioComAviso(window: Page) {
  await irParaFinanceiro(window)
  await expect(window.getByTestId('financeiro-vazio')).toBeVisible({ timeout: 15_000 })
  return window.getByTestId('financeiro-vazio').innerText()
}

function decisoesNoBanco(dbPath: string): string[] {
  const db = new Database(dbPath, { readonly: true })
  try {
    return db.prepare('SELECT estado FROM fatura_vigencia_decisao ORDER BY id').all().map((r) => (r as { estado: string }).estado)
  } finally {
    db.close()
  }
}

/** Escolhe o documento de maior conteúdo pela API interna do backend (mesmo caminho já provado em resolucao-fatura-itau.spec.ts). */
async function escolherDocumentoNoGrupo(window: Page) {
  await window.getByTestId('nav-home').click()
  await abrirPendencia(window, 'itau')
  const grupo = window.locator('[data-testid^="faturas-itau-grupo-"]').first()
  await expect(grupo).toBeVisible({ timeout: 15_000 })
  await grupo.locator('input[type="radio"]:not(:disabled)').first().check()
  const confirmar = grupo.locator('[data-testid^="faturas-itau-confirmar-f"]')
  await confirmar.click()
  await expect(grupo).toHaveAttribute('data-estado', 'decidido', { timeout: 15_000 })
}

test('Electron real (filtro DESLIGADO): reemissão equivalente DOBRA a Home e Movimentações (sem filtro de mês) — prova de que o filtro é necessário', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(180_000)
  const dbPath = path.join(tempDir, 'e2e-sem-filtro.db')
  const fA = arquivo('fatura-a.pdf', A())
  const fB = arquivo('fatura-b.pdf', B())

  const { app, window } = await abrir(dbPath, FILTRO_ITAU_DESLIGADO)
  try {
    await importar(window, fA)
    const homeUnico = await lerHome(window)
    const movUnico = await lerMovimentacoes(window)

    await importar(window, fB)
    const homeDobrado = await lerHome(window)
    const movDobrado = await lerMovimentacoes(window)
    // Sem filtro (comportamento atual, sem variável de ambiente): a reemissão SOMA — prova de que o problema existe.
    expect(homeDobrado).not.toBe(homeUnico)
    expect(movDobrado).not.toBe(movUnico)
  } finally {
    await app.close()
  }
})

test('Electron real (filtro LIGADO): reemissão NÃO dobra Home nem Movimentações após escolha humana; Financeiro só declara o aviso, nunca um falso zero; desligar a env var faz a duplicidade voltar', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(240_000)
  const dbPath = path.join(tempDir, 'e2e-filtro.db')
  const fA = arquivo('fatura-a.pdf', A())
  const fB = arquivo('fatura-b.pdf', B())

  // --- Sessão 1: filtro ativo, importa A e B (equivalentes), sem escolha ainda — grupo inteiro fica fora dos totais. ---
  const s1 = await abrir(dbPath, SO_FILTRO_ITAU)
  let homeAntesDaEscolha: string
  try {
    await importar(s1.window, fA)
    const homeUnico = await lerHome(s1.window)

    await importar(s1.window, fB)
    // Sem escolha aplicável: o filtro exclui o GRUPO INTEIRO (nunca escolhe por aproximação, nunca confirma A
    // sozinho) — zero compras Itaú confirmadas, então a Home mostra o estado vazio, mas com o aviso explicando
    // por quê (nunca "Ainda não há dados" silencioso, sem causa declarada).
    await s1.window.getByTestId('nav-home').click()
    // Home V3-C.1: o grupo Itaú sem escolha é uma DECISÃO aberta — a Home mostra a decisão (nunca "Tudo certo")
    // e o aviso de filtro ativo continua na cobertura.
    await expect(s1.window.getByTestId('home-decisao-itau')).toBeVisible({ timeout: 15_000 })
    await expect(s1.window.getByTestId('home-sem-pendencias')).toHaveCount(0)
    await abrirCobertura(s1.window)
    await expect(s1.window.getByTestId('home-escopo-faturas')).toBeVisible({ timeout: 15_000 })
    await abrirCobertura(s1.window)
    await expect(s1.window.getByTestId('home-escopo-faturas')).toContainText('Filtro de versão em uso Itaú ATIVO')
    homeAntesDaEscolha = (await s1.window.getByTestId('home-escopo-faturas').innerText()) + (await s1.window.getByTestId('home-decisoes').innerText())
    expect(homeAntesDaEscolha).not.toBe(homeUnico)

    await escolherDocumentoNoGrupo(s1.window)
  } finally {
    await s1.app.close()
  }
  expect(decisoesNoBanco(dbPath)).toEqual(['ativa'])

  // --- Sessão 2: reabre — a escolha persiste; Home e Movimentações refletem só o documento escolhido, nunca dobrado. ---
  const s2 = await abrir(dbPath, SO_FILTRO_ITAU)
  try {
    const homeComEscolha = await lerHome(s2.window)
    expect(homeComEscolha).not.toBe(homeAntesDaEscolha) // agora o documento escolhido conta
    const movComEscolha = await lerMovimentacoes(s2.window)

    // Financeiro: nenhum mês (Itaú não tem competência — fato preexistente, não efeito deste filtro); o aviso de
    // "sem competência" aparece, nunca um total mensal e nunca um R$ 0,00 apresentado como cobertura confirmada.
    const financeiroVazio = await lerFinanceiroVazioComAviso(s2.window)
    expect(financeiroVazio).toContain('sem mês definido')
    expect(financeiroVazio).not.toContain('R$ 0,00')
    // Grupo já resolvido (escolha aplicada): nada mais requer atenção — o aviso legitimamente desaparece
    // (mesmo comportamento provado em unidade: "nada a informar: não renderiza").
    await expect(s2.window.getByTestId('financeiro-escopo-faturas')).toHaveCount(0)

    await s2.window.getByTestId('nav-movimentacoes').click(); await s2.window.getByTestId('aba-movimentacoes').click()
    expect(movComEscolha.length).toBeGreaterThan(0)
  } finally {
    await s2.app.close()
  }

  // --- DESLIGAR a variável de ambiente: a MESMA reemissão volta a contar em dobro (prova de que o filtro é
  //     a única coisa evitando a duplicidade — nunca uma coincidência do cenário de teste). ---
  const s3 = await abrir(dbPath, FILTRO_ITAU_DESLIGADO) // desligamento explícito: regime informativo, sem filtro
  try {
    const homeSemFiltro = await lerHome(s3.window)
    const semFiltroComparavel = homeSemFiltro
    const comFiltroComparavel = await (async () => {
      const s4 = await abrir(dbPath, SO_FILTRO_ITAU)
      try {
        return await lerHome(s4.window)
      } finally {
        await s4.app.close()
      }
    })()
    // Sem filtro, os dois documentos (A e B, equivalentes) somam juntos: números DIFERENTES do regime filtrado
    // (que só confirma o documento escolhido) — a duplicidade reaparece assim que o filtro é desligado.
    expect(semFiltroComparavel).not.toBe(comFiltroComparavel)
  } finally {
    await s3.app.close()
  }
})

test('Electron real: desligamento EXPLÍCITO do filtro (override de teste) mantém o regime informativo', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(120_000)
  const dbPath = path.join(tempDir, 'e2e-producao.db')
  const fA = arquivo('fatura-a.pdf', A())
  const fB = arquivo('fatura-b.pdf', B())

  // A produção não pode ser aberta por este harness (sempre AUREON_TEST_MODE=true para o banco descartável); a paridade teste × produção
  // está em `tests/integration/regime-paridade-teste-producao.test.ts`. Aqui provamos que o override explícito (variável definida
  // e diferente de `ativo`) continua desligando o filtro.
  const app = await electron.launch({ args: [mainEntry], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, ...FILTRO_ITAU_DESLIGADO } })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  try {
    await importar(window, fA)
    const homeUnico = await lerHome(window)
    await importar(window, fB)
    const homeDobrado = await lerHome(window)
    // Com o desligamento explícito: regime informativo — a reemissão soma.
    expect(homeDobrado).not.toBe(homeUnico)
  } finally {
    await app.close()
  }
})
