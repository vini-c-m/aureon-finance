import { test, expect, _electron as electron, type Page } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { COMPRAS_PADRAO, faturaItauPdf } from '../integration/helpers-escopo-fatura.js'
import { ambienteClassificacao } from './helpers-classificacao'

/**
 * E2E Electron real (banco DESCARTÁVEL, documentos SINTÉTICOS) da correção F1–F6
 *  - F1/F2: o titular A renomeia uma categoria na tela de Configurações; depois de reiniciar o aplicativo, a compra futura já nasce com o nome NOVO e o nome antigo não volta
 *  - F4: PIX do extrato BB decidido em dois meses (data, hora e documento diferentes) é reaplicado no terceiro;
 *  - F6: crédito de fatura Itaú comprovado pela própria fatura vira Estorno (sem categoria, sinal preservado); o que não tem prova continua pendente.
 * Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-persistencia-categorias-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const lancar = (dbPath: string) => electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'perfil')}`], env: ambienteClassificacao(tempDir, dbPath) })

async function extratoBB(nome: string, linhas: string[][]): Promise<string> {
  const arquivo = path.join(tempDir, nome)
  writeFileSync(arquivo, await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
  return arquivo
}

async function importarExtrato(window: Page, arquivo: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(arquivo)
  await expect(window.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 20_000 })
}

async function corrigirPelaTela(window: Page, categoria: string, subcategoria: string) {
  // A linha que AINDA não tem esta categoria (a lista pode vir em qualquer ordem e já ter as decisões de sessões anteriores).
  const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
  // sem "Categoria / Subcategoria" na célula = ainda sem classificação (uma SUGESTÃO da regra candidata repete o texto da categoria, mas não é classificação)
  let indice = -1
  for (let i = 0; i < (await lista.count()); i++) {
    if (!(await lista.nth(i).getByTestId(/movimentacao-\d+-categoria/).innerText()).includes(' / ')) {
      indice = i
      break
    }
  }
  expect(indice).toBeGreaterThanOrEqual(0)
  const item = lista.nth(indice) // posição fixa: o filtro por texto deixaria de achar a linha assim que ela fosse classificada
  await item.getByTestId(/classificacao-editar-\d+/).click()
  const form = item.getByTestId(/classificacao-form-\d+/)
  await form.getByTestId(/classificacao-campo-\d+-categoria-valor/).fill(categoria)
  await form.getByTestId(/classificacao-campo-\d+-subcategoria-valor/).fill(subcategoria)
  await form.getByTestId(/classificacao-salvar-\d+/).click()
  // Uma regra N2 (PIX) nasce candidata e não mostra o aviso de "aprendeu": o resultado visível é a categoria na linha.
  await expect(item.getByTestId(/movimentacao-\d+-categoria/)).toHaveText(`${categoria} / ${subcategoria}`, { timeout: 10_000 })
}

test('Electron real: renomear a categoria na tela vale na compra FUTURA depois de reiniciar', async () => {
  test.setTimeout(240_000)
  const dbPath = path.join(tempDir, 'e2e.db')
  const linha = (dia: string, valor: string) => [`${dia}/03/2026`, 'NETFLIX Assinatura', 'Estabelecimento Teste', '12345', valor, 'Saída']

  // Sessão 1: classifica, depois renomeia a categoria em Configurações
  const sessao1 = await lancar(dbPath)
  try {
    const window = await sessao1.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importarExtrato(window, await extratoBB('e1.xlsx', [linha('02', '-50,00')]))
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    await expect(window.getByTestId('movimentacoes-lista').locator(':scope > li')).toHaveCount(1, { timeout: 10_000 })
    await corrigirPelaTela(window, 'Lazer', 'Assinaturas')

    await window.getByTestId('nav-configuracoes').click()
    // Mudar o nome fica no lápis da própria linha (mesma operação)
    await window.getByTestId('categorias-busca').fill('assinaturas')
    await window.getByTestId('categorias-item').filter({ hasText: 'Lazer › Assinaturas' }).getByTestId('categorias-renomear').click()
    await window.getByTestId('categorias-editar-subcategoria').fill('Streaming')
    await window.getByTestId('categorias-salvar').click()
    await window.getByTestId('categorias-aplicar').click()
    await expect(window.getByTestId('categorias-mensagem')).toBeVisible({ timeout: 10_000 })

    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    await expect(window.getByTestId('movimentacoes-lista').locator(':scope > li').getByTestId(/movimentacao-\d+-categoria/)).toHaveText('Lazer / Streaming')
  } finally {
    await sessao1.close()
  }

  // Sessão 2 (reinício): a compra futura idêntica nasce com o nome NOVO, aprendida; o antigo não volta
  const sessao2 = await lancar(dbPath)
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importarExtrato(window, await extratoBB('e2.xlsx', [linha('09', '-61,00')]))
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
    await expect(lista).toHaveCount(2, { timeout: 10_000 })
    await expect(lista.filter({ hasText: 'Lazer / Streaming' })).toHaveCount(2)
    await expect(lista.filter({ hasText: 'Lazer / Assinaturas' })).toHaveCount(0)
    await expect(lista.filter({ has: window.getByTestId(/classificacao-origem-aprendida-\d+/) })).toHaveCount(1)
  } finally {
    await sessao2.close()
  }

  const db = new Database(dbPath, { readonly: true })
  try {
    const usadas = db.prepare("SELECT DISTINCT categoria || ' / ' || subcategoria AS par FROM classificacao_financeira WHERE categoria IS NOT NULL").all() as Array<{ par: string }>
    expect(usadas.map((u) => u.par)).toEqual(['Lazer / Streaming'])
  } finally {
    db.close()
  }
})

test('Electron real: PIX do extrato BB decidido em dois meses (outra data, hora e documento) chega classificado no terceiro', async () => {
  test.setTimeout(300_000)
  const dbPath = path.join(tempDir, 'e2e-bb.db')
  const pix = (dia: string, hora: string, documento: string) => [`${dia}/03/2026`, 'Pix - Enviado', `${dia}/03 ${hora} ${documento} FULANO TESTE E2E`, '12345', '-150,00', 'Saída']

  for (const [i, [dia, hora, documento]] of [['02', '10:01', '11122233344'], ['09', '09:12', '55566677788']].entries()) {
    const app = await lancar(dbPath)
    try {
      const window = await app.firstWindow()
      await window.waitForLoadState('domcontentloaded')
      await importarExtrato(window, await extratoBB(`pix${i}.xlsx`, [pix(dia!, hora!, documento!)]))
      await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
      await expect(window.getByTestId('movimentacoes-lista').locator(':scope > li')).toHaveCount(i + 1, { timeout: 10_000 })
      await corrigirPelaTela(window, 'Saúde', 'Farmácia')
    } finally {
      await app.close()
    }
  }

  const terceira = await lancar(dbPath)
  try {
    const window = await terceira.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importarExtrato(window, await extratoBB('pix2.xlsx', [pix('16', '08:33', '99988877766')]))
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
    await expect(lista).toHaveCount(3, { timeout: 10_000 })
    await expect(lista.filter({ hasText: 'Saúde / Farmácia' })).toHaveCount(3)
    await expect(lista.filter({ has: window.getByTestId(/classificacao-origem-aprendida-\d+/) })).toHaveCount(1)
  } finally {
    await terceira.close()
  }
})

const CRED_ITAU = process.env['LOCALAPPDATA'] ? path.join(process.env['LOCALAPPDATA'], 'AureonFinancePortfolioDev', 'secrets', 'itau-fatura.dpapi') : ''

test('Electron real: crédito de fatura Itaú comprovado pela própria fatura vira Estorno; o sem prova continua sem categoria', async () => {
  test.skip(!existsSync(CRED_ITAU), 'sem a credencial de desenvolvimento da fatura Itaú neste ambiente')
  test.setTimeout(240_000)
  const dbPath = path.join(tempDir, 'e2e-itau.db')
  const fatura = path.join(tempDir, 'itau.pdf')
  writeFileSync(
    fatura,
    faturaItauPdf({
      compras: [
        ...COMPRAS_PADRAO,
        { data: '12/02', estabelecimento: 'LOJA PAREADA', valor: '50,00' },
        { data: '12/02', estabelecimento: 'LOJA PAREADA', valor: '- 0,04' },
        { data: '15/02', estabelecimento: 'LOJA SOLTA', valor: '20,00' },
        { data: '16/02', estabelecimento: 'LOJA SOLTA', valor: '- 3,00' }
      ]
    })
  )
  const app = await electron.launch({ args: [mainEntry], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, AUREON_FILTRO_VIGENCIA_ITAU: '', AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO: '' } })
  try {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-adicionar-documentos').click()
    const chooser = window.waitForEvent('filechooser')
    await window.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(fatura)
    await expect(window.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Fatura de cartão Itaú', { timeout: 30_000 })
  } finally {
    await app.close()
  }

  const db = new Database(dbPath, { readonly: true })
  try {
    const credito = (texto: string) =>
      db
        .prepare(
          `SELECT ed.valor_principal_centavos v, cf.tipo_economico tipo, cf.categoria
           FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id LEFT JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id
           WHERE ip.tipo = 'lancamento-fatura-itau' AND ed.valor_principal_centavos < 0 AND json_extract(ed.payload_json, '$.descricao') = ?`
        )
        .get(texto) as { v: number; tipo: string | null; categoria: string | null }
    expect(credito('LOJA PAREADA')).toMatchObject({ v: -4, tipo: 'Estorno', categoria: null }) // comprovado: sinal preservado, sem categoria de despesa
    expect(credito('LOJA SOLTA')).toMatchObject({ v: -300, tipo: null, categoria: null }) // data diferente: sem prova, continua para decisão
  } finally {
    db.close()
  }
})
