import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import { irParaMesComProventos, irParaProventos } from './helpers-patrimonio.js'
import { abrirPendencia, fecharDetalhePendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real (sintético): F13 (G1a — decisão do usuário) — "JUROS S/ CAPITAL
 * S/ {ativo}" sem qualificação fica fora de Meus Proventos e aparece em Pendências; só uma decisão humana explícita,
 * com evidência, a move para o total — nunca escolhida automaticamente.
 */
const JCP_SEM_QUALIFICACAO = 'JUROS S/ CAPITAL S/ EMPRESA TESTE ON      NM - TEST3'
const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-renda-pendente-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

async function extrato(nome: string): Promise<string> {
  const bytes = await construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [{ data: '2026-05-10', descricao: JCP_SEM_QUALIFICACAO, valor: 12.53 }]),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: br('2026-05-01'), periodoFim: br('2026-05-31'), emitidoEm: '01/06/26 10:00' }
  })
  const alvo = path.join(tempDir, nome)
  writeFileSync(alvo, bytes)
  return alvo
}

async function abrir(dbPath: string): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js')],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath }
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function enviar(window: Page, arquivo: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const itens = window.getByTestId('documento-item')
  const jaNaFila = await itens.count()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  await expect(itens).toHaveCount(jaNaFila + 1)
  await expect(itens.nth(jaNaFila).getByTestId('capacidade-renda-recebida')).toBeVisible({ timeout: 20_000 })
}

test('Electron real (sintético): F13/ — JCP sem qualificação já conta uma vez, aparece em Pendências, e a decisão registra o mecanismo sem mudar o total', async () => {
  test.setTimeout(180_000)
  const doc = await extrato('a.xlsx')

  const { app, window } = await abrir(path.join(tempDir, 'e2e.db'))
  try {
    await enviar(window, doc)

    // Meus Proventos: o crédito pendente já conta como JCP, uma única vez.
    await irParaProventos(window)
    await expect(window.getByTestId('meus-proventos')).toBeVisible({ timeout: 15_000 })
    await irParaMesComProventos(window)
    await expect(window.getByTestId('meus-proventos-total')).toContainText('12,53', { timeout: 15_000 })

    // Pendências: a linha aparece, com valor e data, mas sem decisão ainda.
    await abrirPendencia(window, 'rendaPendenteQualificacao')
    const secao = window.getByTestId('renda-pendente-qualificacao')
    await expect(secao).toBeVisible({ timeout: 15_000 })
    await expect(secao).toContainText('1 crédito de juros sobre capital próprio a confirmar')
    await expect(secao).toContainText('TEST3')
    await expect(secao).toContainText('12,53')

    const item = window.locator('[data-testid^="renda-pendente-qualificacao-"][data-testid$="-confirmar"]')
    const ref = (await item.getAttribute('data-testid'))!.replace('renda-pendente-qualificacao-', '').replace('-confirmar', '')

    // Sem decisão marcada e sem evidência: confirmar fica desabilitado.
    await expect(window.getByTestId(`renda-pendente-qualificacao-${ref}-confirmar`)).toBeDisabled()

    // "Revisar depois": adia sem resolver — a pendência segue aqui, marcada, e a Home avisa discretamente (uma vez por sessão).
    await window.getByTestId(`renda-pendente-qualificacao-${ref}-depois`).click()
    await expect(window.getByTestId(`renda-pendente-qualificacao-${ref}-depois-adiada`)).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('renda-pendente-qualificacao')).toBeVisible()
    await fecharDetalhePendencia(window)
    await window.getByTestId('nav-home').click()
    await expect(window.getByTestId('home-revisar-depois')).toContainText('1 decisão para revisar depois', { timeout: 15_000 })
    await window.getByTestId('home-revisar-depois-abrir').click()
    await abrirPendencia(window, 'rendaPendenteQualificacao', { navegar: false })
    await expect(window.getByTestId('renda-pendente-qualificacao')).toBeVisible({ timeout: 15_000 })

    // Opções simples no lugar da evidência em texto livre: a decisão econômica e o motivo escolhido ficam registrados.
    await window.getByTestId(`renda-pendente-qualificacao-${ref}-aluguel`).check()
    await expect(window.getByTestId(`renda-pendente-qualificacao-${ref}-confirmar`)).toBeDisabled()
    await window.getByTestId(`renda-pendente-qualificacao-${ref}-motivo`).selectOption('emprestadas')
    await window.getByTestId(`renda-pendente-qualificacao-${ref}-observacao`).fill('Reexportação de julho confirma.')
    await window.getByTestId(`renda-pendente-qualificacao-${ref}-confirmar`).click()

    // A pendência desaparece depois da decisão.
    await expect(window.getByTestId('renda-pendente-qualificacao')).toHaveCount(0, { timeout: 15_000 })

    // Depois da decisão o total é o MESMO (nunca somado de novo), dentro de Dividendos (mesmo grupo da forma "À VISTA").
    await fecharDetalhePendencia(window)
    await irParaProventos(window)
    await irParaMesComProventos(window)
    await expect(window.getByTestId('meus-proventos-total')).toContainText('12,53', { timeout: 15_000 })
    await expect(window.getByTestId('meus-proventos-grupo-Dividendos-natureza-JurosSobreCapital')).toContainText('JCP')
  } finally {
    await app.close()
  }
})

test('Electron real (sintético): — JCP sem qualificação COMPROVADO pelo razão do próprio extrato entra direto em Meus Proventos, sem pendência', async () => {
  test.setTimeout(180_000)
  const bytes = await construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [{ data: '2026-05-10', descricao: JCP_SEM_QUALIFICACAO, valor: 9.87 }]),
    movimentacaoAcoes: [{ data: new Date(Date.UTC(2026, 4, 10)), transacao: 'JUROS S/CAPITAL', codigo: 'TEST3', valorLiquido: 9.87 }],
    capa: { ...CONTA_SINTETICA_A, periodoInicio: br('2026-05-01'), periodoFim: br('2026-05-31'), emitidoEm: '01/06/26 10:00' }
  })
  const doc = path.join(tempDir, 'comprovado.xlsx')
  writeFileSync(doc, bytes)

  const { app, window } = await abrir(path.join(tempDir, 'e2e.db'))
  try {
    await enviar(window, doc)

    await window.getByTestId('nav-pendencias').click()
    await expect(window.getByTestId('pendencias-vazio').or(window.locator('.pendencias'))).toBeVisible({ timeout: 15_000 })
    await expect(window.getByTestId('pc-cartao-rendaPendenteQualificacao')).toHaveCount(0)
    await expect(window.getByTestId('renda-pendente-qualificacao')).toHaveCount(0)

    await irParaProventos(window)
    await irParaMesComProventos(window)
    await expect(window.getByTestId('meus-proventos-total')).toContainText('9,87', { timeout: 15_000 })
    await expect(window.getByTestId('meus-proventos-grupo-Dividendos-natureza-JurosSobreCapital')).toContainText('JCP')
  } finally {
    await app.close()
  }
})
