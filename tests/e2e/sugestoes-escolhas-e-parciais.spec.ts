import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { faturaC6Cifrada, faturaItauPdf, instalarCredenciaisSinteticas } from '../integration/helpers-escopo-fatura.js'
import { LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirXpPosicaoSintetico } from '../unit/ingestion/xp-posicao/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { irParaFinanceiro } from './helpers-navegacao.js'

/**
 * E2E Electron real (perfil DESCARTÁVEL, documentos e credenciais SINTÉTICOS) das escolhas automáticas, sugestões e avisos parciais
 *  (versões), (ano da fatura C6), (mês e titular de Ativos), (mês do BTG), (mês da fatura Itaú) e (comparativo e destaques parciais).
 * Em cada fluxo: a sugestão aparece, nada é gravado antes do clique e há como corrigir. Requer `npm run build`.
 */
const TITULAR = 'Fulano Sintetico Teste'
let dir: string
let senhaC6: string
let localAnterior: string | undefined

test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-sugestoes-'))
  localAnterior = process.env['LOCALAPPDATA']
  senhaC6 = instalarCredenciaisSinteticas(dir).senhaC6
})
test.afterEach(() => {
  process.env['LOCALAPPDATA'] = localAnterior
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const banco = () => path.join(dir, 'e2e.db')

async function abrir(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'user-data')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: banco(), AUREON_SEM_DIALOGO_DE_RECUSA: 'true', AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'sem-referencias.json') } as Record<string, string>
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1366, height: 900 })
  return { app, page }
}

async function importar(page: Page, nome: string, bytes: Uint8Array) {
  const caminho = path.join(dir, nome)
  writeFileSync(caminho, bytes)
  await page.getByTestId('nav-adicionar-documentos').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  await expect(page.getByTestId('documento-item').filter({ hasText: nome }).getByTestId('documento-estado')).toContainText(/Documento|Fatura|Extrato|Posição/, { timeout: 40_000 })
  await expect(page.getByRole('button', { name: 'Selecionar documentos' })).toBeEnabled({ timeout: 40_000 })
}

async function cartao(page: Page, aba: 'despesas-receitas' | 'patrimonio' | 'documentos', id: string) {
  if (await page.getByTestId('gaveta-fechar').count()) await page.getByTestId('gaveta-fechar').click()
  await page.getByTestId('nav-home').click()
  await page.getByTestId('nav-pendencias').click()
  await page.getByTestId(`pc-aba-${aba}`).click()
  if (!(await page.getByTestId(`pc-hospedado-${id}`).count())) await page.getByTestId(`pc-cartao-${id}`).click({ timeout: 20_000 })
  await expect(page.getByTestId(`pc-hospedado-${id}`)).toBeVisible({ timeout: 15_000 })
}

const api = <T,>(page: Page, expressao: string) => page.evaluate(expressao) as Promise<T>

/** O formulário de mês pendente, pelo caminho do usuário: Patrimônio › faixa "precisa de você" (ou o próprio quadro, se já estiver na tela). */
async function mesPendente(page: Page) {
  await page.getByTestId('nav-patrimonio').click()
  const pendente = page.locator('[data-testid^="resumo-carteira-competencia-pendente-"]').first()
  await expect(page.getByTestId('faixa-precisa').or(pendente).first()).toBeVisible({ timeout: 20_000 })
  if (!(await pendente.isVisible())) await page.getByTestId('faixa-precisa').click()
  await expect(pendente).toBeVisible({ timeout: 15_000 })
  return pendente
}
const selo = async (page: Page) => ((await page.getByTestId('nav-selo-pendencias').count()) ? Number(await page.getByTestId('nav-selo-pendencias').innerText()) : 0)
const foto = (page: Page, nome: string) => (process.env['AUREON_FOTOS'] ? page.screenshot({ path: path.join(process.env['AUREON_FOTOS'], `${nome}.png`) }) : Promise.resolve())

test('Versões XP repetidas — vale a mais recente, declarada como automática, sem pendência; dá para trocar e desfazer', async () => {
  const { app, page } = await abrir()
  try {
    const fundo = (v: string) => [{ nomeAtivo: 'Fundo Teste FIC FI RL', valorPosicao: v, percentualAlocacao: '100%', rentabilidadeLiquida: '0%', rentabilidadeBruta: '0%', valorAplicado: 'R$ 5.900,12', valorLiquido: v }]
    const xp = (v: string) => construirXpPosicaoSintetico({ conta: '11111111', titular: TITULAR, dataPosicaoBr: '28/02/2026', linhasFundo: fundo(v) })
    await importar(page, 'xp-antiga.xlsx', await xp('R$ 1.000,00'))
    await importar(page, 'xp-nova.xlsx', await xp('R$ 2.000,00'))
    const total = () => api<string>(page, 'window.aureon.patrimonio.listarPosicoes({ano:2026,mes:2}).then(r => JSON.stringify(r))')
    expect(await total()).toContain('2000.00')
    expect(await total()).not.toContain('1000.00')
    expect(await selo(page)).toBe(0)
    await cartao(page, 'documentos', 'versoesDocumento')
    const decidida = page.getByTestId('versao-decidida-xp')
    await expect(decidida).toContainText('escolhida automaticamente')
    await expect(decidida).toContainText('xp-nova.xlsx')
    await foto(page, 'r03-automatica')
    await decidida.getByRole('button', { name: 'Usar xp-antiga.xlsx' }).click()
    await expect(page.getByTestId('versao-desfazer-xp')).toBeVisible({ timeout: 15_000 })
    await expect(decidida).not.toContainText('escolhida automaticamente')
    await expect.poll(total).toContain('1000.00')
    expect(await total()).not.toContain('2000.00')
    await page.getByTestId('versao-desfazer-xp').click()
    await expect(decidida).toContainText('escolhida automaticamente', { timeout: 15_000 })
    await expect.poll(total).toContain('2000.00')
  } finally {
    await app.close()
  }
})

test('Ano da fatura C6 chega sugerido, só vale no clique, é editável e pode ser revogado', async () => {
  const { app, page } = await abrir()
  try {
    const fatura = (nomeAba: string, dataCompra: string, descricao: string, valorReais: number) => faturaC6Cifrada(senhaC6, [{ ...LINHA_UNICA, dataCompra, descricao, valorReais }], { nomeAba })
    await importar(page, 'c6-fevereiro.xlsx', await fatura('10 de Fevereiro', '09/02/2026', 'LOJA FEVEREIRO', 31))
    await importar(page, 'c6-marco.xlsx', await fatura('10 de Março', '09/01/2026', 'LOJA MARCO', 47))
    type R = { pendentes: Array<{ documentoFisicoId: string; sugestao: unknown }>; decisoesAtivas: unknown[] }
    const ler = () => api<R>(page, 'window.aureon.faturaC6.pendencias()')
    const antes = await ler()
    expect(antes.pendentes).toHaveLength(1)
    const id = antes.pendentes[0]!.documentoFisicoId
    await cartao(page, 'documentos', 'c6')
    await page.getByTestId(`fatura-c6-marcar-${id}`).check()
    await expect(page.getByTestId('fatura-c6-input-mes')).toHaveValue('3')
    await expect(page.getByTestId('fatura-c6-input-ano')).toHaveValue('2026')
    await expect(page.getByTestId('fatura-c6-sugestao')).toContainText('Confira antes de declarar')
    await foto(page, 'r04-sugestao')
    expect((await ler()).decisoesAtivas).toHaveLength(0) // sugestão não grava
    // editável antes de confirmar
    await page.getByTestId('fatura-c6-input-mes').fill('4')
    await expect(page.getByTestId('fatura-c6-sugestao')).toHaveCount(0)
    await page.getByTestId('fatura-c6-confirmar').click()
    await expect(page.locator('[data-testid^="fatura-c6-decisao-"]').first()).toContainText('04/2026', { timeout: 15_000 })
    // corrigível depois: revogar devolve a pendência e a sugestão
    await page.locator('[data-testid^="fatura-c6-revogar-"]').first().click()
    await expect(page.getByTestId(`fatura-c6-pendente-${id}`)).toBeVisible({ timeout: 15_000 })
    await page.getByTestId(`fatura-c6-marcar-${id}`).check()
    await expect(page.getByTestId('fatura-c6-input-mes')).toHaveValue(/^[34]$/)
  } finally {
    await app.close()
  }
})

test('Mês e titular da carteira Ativos chegam sugeridos, só valem no clique e podem ser corrigidos', async () => {
  const { app, page } = await abrir()
  try {
    await importar(page, 'xp.xlsx', await construirXpPosicaoSintetico({ conta: '11111111', titular: TITULAR, dataPosicaoBr: '31/01/2026' }))
    await importar(page, 'Ativos Fulano 28-02.xls', construirAtivosSintetico())
    type C = Array<{ documentoFisicoId: string; periodo: { ano: number; mes: number } }>
    const declaradas = () => api<C>(page, 'window.aureon.patrimonio.competenciasDeclaradas()')
    expect(await declaradas()).toHaveLength(0)
    const pendente = await mesPendente(page)
    await expect(pendente.getByLabel('Mês do documento')).toHaveValue('2', { timeout: 15_000 })
    await expect(pendente.getByLabel('Ano do documento')).toHaveValue('2026')
    await expect(pendente.getByTestId('competencia-sugestao')).toBeVisible()
    await foto(page, 'r09-mes-sugerido')
    expect(await declaradas()).toHaveLength(0)
    await pendente.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect.poll(async () => (await declaradas()).map((d) => d.periodo)).toEqual([{ ano: 2026, mes: 2 }])

    type S = { documentos: Array<{ documentoFisicoId: string; sugestaoTitular?: string }> }
    const semTitular = () => api<S>(page, 'window.aureon.patrimonio.ativosSemTitular()')
    const alvo = (await semTitular()).documentos[0]!
    expect(alvo.sugestaoTitular).toBe(TITULAR)
    await cartao(page, 'patrimonio', 'ativosSemTitular')
    const botao = page.getByTestId(`ativo-sem-titular-confirmar-${alvo.documentoFisicoId}`)
    await expect(botao).toContainText(TITULAR)
    await foto(page, 'r09-titular-sugerido')
    expect((await semTitular()).documentos).toHaveLength(1)
    await botao.click()
    await expect.poll(async () => (await semTitular()).documentos.length).toBe(0)

    // correção posterior: o mês e o titular declarados ficam editáveis em Documentos
    await page.getByTestId('nav-adicionar-documentos').click()
    await page.getByTestId('docs-aba-mes').click()
    await expect(page.getByTestId('documentos-mes-titular')).toContainText('Ativos Fulano 28-02.xls')
    await expect(page.getByTestId('documentos-mes-titular').getByRole('button', { name: /Corrigir|Alterar|Revogar|Remover/ }).first()).toBeVisible()
    await foto(page, 'r09-correcao')
  } finally {
    await app.close()
  }
})

test('Mês do BTG chega sugerido pelo nome do arquivo, é editável antes de confirmar e corrigível depois', async () => {
  const { app, page } = await abrir()
  try {
    await importar(page, 'BTG Fulano Fev-2026.xlsx', await construirBtgSintetico())
    // a pergunta no próprio cartão de importação já vem com a sugestão
    const noCartao = page.getByTestId('documento-item').filter({ hasText: 'BTG Fulano Fev-2026.xlsx' })
    await expect(noCartao.getByLabel('Mês do documento')).toHaveValue('2', { timeout: 15_000 })
    await expect(noCartao.getByTestId('competencia-sugestao')).toBeVisible()
    type C = Array<{ periodo: { ano: number; mes: number } }>
    const declaradas = () => api<C>(page, 'window.aureon.patrimonio.competenciasDeclaradas()')
    expect(await declaradas()).toHaveLength(0)
    const pendente = await mesPendente(page)
    await expect(pendente.getByLabel('Mês do documento')).toHaveValue('2', { timeout: 15_000 })
    await expect(pendente.getByLabel('Ano do documento')).toHaveValue('2026')
    await expect(pendente.getByTestId('competencia-sugestao')).toBeVisible()
    await foto(page, 'r11-sugestao')
    expect(await declaradas()).toHaveLength(0)
    await pendente.getByLabel('Mês do documento').selectOption('3')
    await expect(pendente.getByTestId('competencia-sugestao')).toHaveCount(0)
    await pendente.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect.poll(async () => (await declaradas()).map((d) => d.periodo)).toEqual([{ ano: 2026, mes: 3 }])
    if (await page.getByTestId('gaveta-fechar').count()) await page.getByTestId('gaveta-fechar').click()
    await page.getByTestId('nav-adicionar-documentos').click()
    await page.getByTestId('docs-aba-mes').click()
    await expect(page.getByTestId('documentos-mes-titular')).toContainText('BTG Fulano Fev-2026.xlsx')
    await expect(page.getByTestId('documentos-mes-titular').getByRole('button', { name: /Corrigir|Alterar/ }).first()).toBeVisible()
  } finally {
    await app.close()
  }
})

test('Mês da fatura Itaú sem vencimento chega sugerido pela sequência, é editável e só conta no clique', async () => {
  const { app, page } = await abrir()
  try {
    const cartaoItau = '1234.XXXX.XXXX.9999'
    await importar(page, 'itau-jan.pdf', faturaItauPdf({ cartao: cartaoItau, vencimento: '10/01/2026', emissao: '01/01/2026', compras: [{ data: '07/12', estabelecimento: 'LOJA JAN', valor: '11,00' }] }))
    await importar(page, 'itau-sem.pdf', faturaItauPdf({ semVencimento: true, cartao: cartaoItau, emissao: '01/02/2026', compras: [{ data: '08/01', estabelecimento: 'LOJA SEM', valor: '77,00' }] }))
    await importar(page, 'itau-mar.pdf', faturaItauPdf({ cartao: cartaoItau, vencimento: '10/03/2026', compras: [{ data: '07/02', estabelecimento: 'LOJA MAR', valor: '22,00' }] }))
    const fevereiro = () => api<{ fluxo: { saidasValor: string } }>(page, 'window.aureon.financeiro.resumoMensal({ano:2026,mes:2})').then((r) => r.fluxo.saidasValor)
    expect(await fevereiro()).toBe('0.00')
    await cartao(page, 'documentos', 'itau')
    const linha = page.locator('[data-testid^="faturas-itau-fora-"]').filter({ hasText: 'itau-sem.pdf' })
    await expect(linha.getByLabel('Mês do vencimento')).toHaveValue('2026-02')
    await expect(linha).toContainText('Sugerido pela sequência das faturas deste cartão')
    await foto(page, 'r12-sugestao')
    expect(await fevereiro()).toBe('0.00')
    await linha.getByLabel('Mês do vencimento').fill('2026-04')
    await expect(linha).not.toContainText('Sugerido pela sequência')
    await linha.getByLabel('Mês do vencimento').fill('2026-02')
    await linha.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(page.locator('[data-testid^="faturas-itau-mes-informado-"]')).toContainText('02/2026', { timeout: 15_000 })
    await expect.poll(fevereiro).toBe('77.00')
  } finally {
    await app.close()
  }
})

test('Com algo fora dos totais, comparativo e destaques continuam visíveis e declarados parciais, com o motivo; completo, o aviso some', async () => {
  const importarItau = (page: Page, mes: string, valor: string) => importar(page, `itau-${mes}.pdf`, faturaItauPdf({ vencimento: `10/${mes}/2026`, emissao: `01/${mes}/2026`, compras: [{ data: `05/${String(Number(mes) - 1).padStart(2, '0')}`, estabelecimento: `LOJA ${mes}`, valor }] }))
  let sessao = await abrir()
  try {
    await importarItau(sessao.page, '02', '100,00')
    await importarItau(sessao.page, '03', '150,00')
    // os destaques de Despesas precisam de algo classificado
    for (const mes of [2, 3]) {
      const r = await api<unknown[]>(sessao.page, `window.aureon.movimentacoes.listar({ano:2026,mes:${mes}}).then(async (l) => { const itens = Array.isArray(l) ? l : l.itens; const out = []; for (const m of itens) out.push(await window.aureon.classificacao.corrigir({ entidadeDefinitivaId: m.id, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Outros' }, subcategoria: { acao: 'definir', valor: 'Outras despesas' } })); return out })`)
      expect(r.length).toBeGreaterThan(0)
    }
    await irParaFinanceiro(sessao.page)
    await expect(sessao.page.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026', { timeout: 15_000 })
    await expect(sessao.page.getByTestId('financeiro-resumo')).toBeVisible()
    await expect(sessao.page.getByTestId('financeiro-comparativo-parcial')).toHaveCount(0)
  } finally {
    await sessao.app.close()
  }
  const db = new Database(banco())
  db.exec("CREATE TRIGGER falha_promocao BEFORE INSERT ON entidade_definitiva BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
  db.close()
  sessao = await abrir()
  try {
    const { page } = sessao
    await page.setViewportSize({ width: 1920, height: 1080 }) // os destaques moram no painel largo
    await importar(page, 'itau-04.pdf', faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026', compras: [{ data: '05/03', estabelecimento: 'LOJA 04', valor: '9,00' }] }))
    await irParaFinanceiro(page)
    await expect(page.getByTestId('financeiro-mes-atual')).toHaveText(/de 2026/, { timeout: 15_000 })
    if ((await page.getByTestId('financeiro-mes-atual').innerText()) !== 'Março de 2026') await page.getByTestId('financeiro-mes-anterior').click()
    await expect(page.getByTestId('financeiro-mes-atual')).toHaveText('Março de 2026', { timeout: 15_000 })
    const aviso = page.getByTestId('financeiro-comparativo-parcial')
    await expect(aviso).toContainText('Parcial', { timeout: 15_000 })
    await expect(aviso).toContainText('há processamento pendente ou não verificado')
    await expect(page.getByTestId('financeiro-comparativo-indisponivel')).toHaveCount(0)
    await expect(page.getByTestId('insights-despesas')).toContainText('Parcial: há processamento pendente ou não verificado.')
    await expect(page.getByTestId('financeiro-integridade')).toContainText('vêm marcados como parciais')
    await aviso.scrollIntoViewIfNeeded()
    await foto(page, 'r19-comparativo-parcial')
  } finally {
    await sessao.app.close()
  }
})
