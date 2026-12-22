import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import { irParaProventos } from './helpers-patrimonio.js'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real — revalidação dirigida do QA-BTG-01 (REVAL-BTG-01 e REVAL-BTG-02) com extratos BTG SINTÉTICOS (nenhum dado real):
 * conflito de vigência sem crédito vigente nunca vira "não houve proventos", o selo de Pendências acompanha cada decisão SEM trocar de
 * tela, adotar/descartar preservam o histórico e, resolvidos os conflitos, o aviso some. Conta A: extrato zerado vigente + candidato com
 * R$ 77 na mesma emissão (conflito sem vigente com crédito). Conta B: extrato vigente com R$ 30 + candidato com R$ 77 (segundo conflito).
 */
const DIV = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-btg-conflito-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

async function extrato(nome: string, conta: typeof CONTA_SINTETICA_A, dividendo: number | null, emitidoEm: string): Promise<string> {
  const movimentos = dividendo === null ? [] : [{ data: '2026-05-10', descricao: DIV, valor: dividendo }]
  const bytes = await construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, movimentos),
    capa: { ...conta, periodoInicio: br('2026-05-01'), periodoFim: br('2026-05-31'), emitidoEm }
  })
  const alvo = path.join(tempDir, nome)
  writeFileSync(alvo, bytes)
  return alvo
}

const abrir = async (dbPath: string): Promise<{ app: ElectronApplication; window: Page }> => {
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
  // O resultado por capacidade só aparece quando o documento terminou de ser processado e persistido.
  await expect(itens.nth(jaNaFila).getByTestId('capacidade-renda-recebida')).toBeVisible({ timeout: 30_000 })
}

// Os extratos sintéticos trazem o mês na Capa, então sem conflito não há mais nenhuma decisão de competência e o selo some (zero decisões = sem selo).
const selo = async (w: Page) => {
  const el = w.getByTestId('nav-selo-pendencias')
  return (await el.count()) === 0 ? 0 : Number((await el.innerText()).replace(/\D/g, '') || '0')
}

test('Electron real (sintético): QA-BTG-01 — conflito sem vigente, selo de Pendências em tempo real, adotar/descartar e aviso que some', async () => {
  test.setTimeout(240_000)
  const aZero = await extrato('a-zero.xlsx', CONTA_SINTETICA_A, null, '01/06/26 10:00')
  const bConflito = await extrato('b-conflito.xlsx', CONTA_SINTETICA_A, 77, '01/06/26 10:00') // mesma emissão: empate = conflito
  const cVigente = await extrato('c-vigente.xlsx', CONTA_SINTETICA_B, 30, '01/06/26 09:00')
  const dCandidato = await extrato('d-candidato.xlsx', CONTA_SINTETICA_B, 77, '01/06/26 09:00') // empate com o vigente de B

  const { app, window: w } = await abrir(path.join(tempDir, 'e2e.db'))
  try {
    await enviar(w, aZero)
    await enviar(w, bConflito)

    // REVAL-BTG-01: com conflito e sem crédito vigente, Meus Proventos NUNCA diz "não houve proventos".
    await irParaProventos(w)
    const secao = w.getByTestId('meus-proventos')
    await expect(secao).toBeVisible({ timeout: 20_000 })
    await expect(w.getByTestId('meus-proventos-conflito-sem-vigente')).toContainText('em conflito de versão')
    await expect(w.getByTestId('meus-proventos-conflito-sem-vigente')).toContainText('Isto não significa que não houve proventos')
    await expect(secao).not.toContainText('Nenhum provento identificado nos extratos importados')
    await expect(secao).not.toContainText('não trazem créditos de dividendos')

    // A pendência existe e o selo a conta.
    await abrirPendencia(w, 'btg')
    await expect(w.getByTestId('pendencias-btg')).toBeVisible({ timeout: 15_000 })
    await expect(w.getByTestId('pendencias-vazio')).toHaveCount(0) // nunca "Tudo certo" com conflito aberto
    await enviar(w, cVigente)
    await enviar(w, dCandidato)
    await abrirPendencia(w, 'btg')
    await expect(w.getByTestId('pendencias-btg-cabecalho')).toContainText('2 extratos BTG em conflito', { timeout: 15_000 })
    const inicial = await selo(w)
    expect(inicial).toBeGreaterThanOrEqual(2)

    // REVAL-BTG-02: o selo acompanha CADA decisão sem navegar para outra tela.
    const refs = await w.locator('li[data-testid^="pendencias-btg-c"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('pendencias-btg-', '')))
    expect(refs).toHaveLength(2)
    await w.getByTestId(`pendencias-btg-${refs[0]}-adotar`).click()
    await expect(w.getByTestId(`pendencias-btg-${refs[0]}-confirmacao`)).toContainText('preservado como substituído')
    await w.getByTestId(`pendencias-btg-${refs[0]}-confirmar`).click()
    await expect(w.getByTestId('pendencias-btg-cabecalho')).toContainText('1 extrato BTG em conflito', { timeout: 15_000 })
    await expect.poll(() => selo(w), { timeout: 15_000 }).toBe(inicial - 1)

    const restante = await w.locator('li[data-testid^="pendencias-btg-c"]').first().getAttribute('data-testid')
    const refRestante = restante!.replace('pendencias-btg-', '')
    await w.getByTestId(`pendencias-btg-${refRestante}-descartar`).click()
    await w.getByTestId(`pendencias-btg-${refRestante}-confirmar`).click()
    await expect(w.getByTestId('pendencias-btg')).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(() => selo(w), { timeout: 15_000 }).toBe(inicial - 2)

    // Resolvidos os conflitos, o aviso de conflito some de Meus Proventos e nada foi apagado.
    await irParaProventos(w)
    await expect(w.getByTestId('meus-proventos')).toBeVisible({ timeout: 20_000 })
    await expect(w.getByTestId('meus-proventos-conflito-sem-vigente')).toHaveCount(0)
    await expect(w.getByTestId('meus-proventos-conflito-vigencia')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
