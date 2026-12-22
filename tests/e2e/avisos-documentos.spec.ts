import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { construirItauFaturaPdfSintetico } from '../unit/ingestion/itau-fatura/pdf-sintetico'
import { abrirPendencia, fecharDetalhePendencia } from './helpers-pendencias.js'

/**
 * Avisos de documentos no Electron real (banco, perfil e LOCALAPPDATA descartáveis; documentos sintéticos): fatura que não confere com o
 * próprio resumo fica GUARDADA e FORA dos totais, com aviso próprio que sobrevive ao reinício; formato não suportado diz por que não entrou e
 * não altera nada; a fatura que confere segue o fluxo normal (competência em Pendências). Nenhum documento bloqueado é tratado como contabilizado.
 */
let pasta: string
let dbPath: string
test.beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-avisos-'))
  dbPath = path.join(pasta, 'avisos.db')
})
test.afterEach(() => {
  try {
    rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (erro) {
    console.warn(`[teste] não foi possível limpar ${pasta}: ${(erro as Error).message}`)
  }
})

function faturaSantander(totalDespesas: string): Uint8Array {
  return new Uint8Array(
    construirItauFaturaPdfSintetico([
      { x: 10, y: 760, texto: 'Santander' },
      { x: 10, y: 740, texto: 'Ola, PESSOA TESTE! Esta e a fatura do seu cartao' },
      { x: 10, y: 720, texto: 'UNIQUE VISA contendo compras e pagamentos realizados' },
      { x: 10, y: 690, texto: 'Detalhamento da Fatura' },
      { x: 10, y: 670, texto: 'Pagamento e Demais Creditos' },
      { x: 10, y: 650, texto: 'Compra Data Descricao Parcela R$ US$' },
      { x: 33, y: 630, texto: '05/03 PAGAMENTO DE FATURA-INTERNET' },
      { x: 205, y: 630, texto: '-100,00' },
      { x: 10, y: 610, texto: 'Despesas' },
      { x: 10, y: 590, texto: 'Compra Data Descricao Parcela R$ US$' },
      { x: 33, y: 570, texto: '06/03 COMPRA TESTE' },
      { x: 205, y: 570, texto: '100,00' },
      { x: 10, y: 540, texto: 'Resumo da Fatura' },
      { x: 10, y: 520, texto: 'Total Despesas/Debitos no Brasil' },
      { x: 205, y: 520, texto: totalDespesas },
      { x: 10, y: 500, texto: 'Total Despesas/Debitos no Exterior' },
      { x: 205, y: 500, texto: '0,00' },
      { x: 10, y: 480, texto: 'Total de pagamentos' },
      { x: 205, y: 480, texto: '100,00' },
      { x: 10, y: 460, texto: 'Total de creditos' },
      { x: 205, y: 460, texto: '0,00' }
    ])
  )
}

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string | undefined> = { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, APPDATA: path.join(pasta, 'roaming'), LOCALAPPDATA: path.join(pasta, 'local'), AUREON_REFERENCIAS_LOCAIS: path.join(pasta, 'referencias-inexistentes.json') }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(pasta, 'perfil')}`, path.resolve('dist-electron/main/index.js')], env })
  return { app, page: await app.firstWindow() }
}

const contagem = (tabela: string): number => {
  const db = new Database(dbPath, { readonly: true })
  try {
    return (db.prepare(`select count(*) n from ${tabela}`).get() as { n: number }).n
  } finally {
    db.close()
  }
}

async function importar(page: Page, arquivo: string) {
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(path.join(pasta, arquivo))
  const item = page.getByTestId('documento-item').filter({ hasText: arquivo }).last()
  await expect(item.getByTestId('documento-estado')).toBeVisible({ timeout: 40_000 })
  await expect(item.getByTestId('documento-estado')).not.toHaveText(/Aguardando|Organizando/, { timeout: 40_000 })
  return item
}

test('documentos fora dos totais, não suportados e normais: aviso certo em cada estado, sem falsa conclusão, e o aviso sobrevive ao reinício', async () => {
  test.setTimeout(240_000)
  writeFileSync(path.join(pasta, 'fatura-divergente.pdf'), faturaSantander('999,00'))
  writeFileSync(path.join(pasta, 'fatura-confere.pdf'), faturaSantander('100,00'))
  writeFileSync(path.join(pasta, 'desconhecido.xlsx'), Buffer.from('isto nao e uma planilha'))
  let { app, page } = await abrir()
  try {
    // 1) Fatura que NÃO confere com o próprio resumo: guardada, fora dos totais, com orientação.
    const divergente = await importar(page, 'fatura-divergente.pdf')
    await expect(divergente.getByTestId('documento-estado')).toHaveClass(/documento-estado--atencao/)
    await expect(divergente.getByTestId('documento-estado')).toContainText('Documento guardado, mas fora dos totais')
    await expect(divergente.getByTestId('documento-estado')).not.toContainText(/organizado/i)
    const orientacao = divergente.getByTestId('documento-orientacao')
    await expect(orientacao).toContainText('Por que não entrou nos resultados')
    await expect(orientacao).toContainText('não confere com o resumo impresso')
    await expect(orientacao).toContainText('guardados como evidência')
    await expect(orientacao).toContainText('O que fazer')
    expect(contagem('entidade_definitiva')).toBe(0) // nada foi contabilizado

    // 2) Formato não suportado: mensagem original + por que não entrou; nada novo no banco.
    const antes = { registros: contagem('registro_extraido'), entidades: contagem('entidade_definitiva') }
    const desconhecido = await importar(page, 'desconhecido.xlsx')
    await expect(desconhecido.getByTestId('documento-estado')).toHaveText('Este tipo de documento ainda não é suportado pelo Aureon.')
    await expect(desconhecido.getByTestId('documento-orientacao')).toContainText('não reconheceu a estrutura')
    await expect(desconhecido.getByTestId('documento-orientacao')).toContainText('arquivo original')
    expect({ registros: contagem('registro_extraido'), entidades: contagem('entidade_definitiva') }).toEqual(antes)

    // 3) Fatura que confere: fluxo normal (sem aviso de "fora dos totais"); falta só a competência, que aparece em Pendências.
    const confere = await importar(page, 'fatura-confere.pdf')
    await expect(confere.getByTestId('documento-estado')).toHaveClass(/documento-estado--ok/)
    await expect(confere.getByTestId('documento-orientacao')).toHaveCount(0)
    await abrirPendencia(page, 'competencia')
    // O mês da fatura que confere PRECISA de você; a revisão das linhas incertas da fatura retida é "para conferir quando quiser" e não conta.
    // O arquivo não suportado ficou registrado como documento recusado e também precisa de você — 2 decisões no total.
    await expect(page.getByTestId('pendencias-cabecalho')).toContainText('2 decisões precisam de você', { timeout: 15_000 })
    await expect(page.getByTestId('pc-hospedado-competencia').getByTestId('pendencias-competencias')).toBeVisible()
    await fecharDetalhePendencia(page)
    await expect(page.getByTestId('pc-aba-documentos')).toContainText('2') // mês do documento + documento recusado
    await abrirPendencia(page, 'revisaoSantander', { navegar: false })
    await expect(page.getByTestId('pendencias-revisao-santander')).toBeVisible()
  } finally {
    await app.close()
  }

  // Reinício: o aviso do documento fora dos totais é durável; o documento normal segue "Organizado".
  ;({ app, page } = await abrir())
  try {
    await page.getByTestId('nav-adicionar-documentos').click()
    const historico = page.getByTestId('documentos-organizados')
    await expect(historico).toBeVisible({ timeout: 20_000 })
    const foraDosTotais = historico.locator('[data-testid$="-fora-dos-totais"]')
    await expect(foraDosTotais).toHaveCount(1)
    await expect(foraDosTotais).toHaveText('Guardado — fora dos totais')
    const cartaoDivergente = historico.locator('li', { hasText: 'fatura-divergente.pdf' })
    await expect(cartaoDivergente).not.toContainText('✓ Organizado')
    await expect(cartaoDivergente.getByTestId('documento-orientacao')).toContainText('não confere com o resumo impresso')
    const cartaoNormal = historico.locator('li', { hasText: 'fatura-confere.pdf' })
    await expect(cartaoNormal).toContainText('✓ Organizado')
    await expect(cartaoNormal.getByTestId('documento-orientacao')).toHaveCount(0)
    expect(contagem('entidade_definitiva')).toBe(1) // só a fatura que confere foi contabilizada
  } finally {
    await app.close()
  }
})
