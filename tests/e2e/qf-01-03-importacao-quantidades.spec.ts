import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { abrirPendencia, fecharDetalhePendencia } from './helpers-pendencias.js'

/**
 *  (QA de produto, 12/11/2026) — Electron REAL, banco/perfil descartáveis e % SINTÉTICOS.
 * Toda linha do resultado mostra o mês vigente; nada pergunta o que já foi respondido (inclusive após sair/voltar, reapresentar, reiniciar e corrigir).
 * O resumo separa registros novos dos que já estavam na base; a tela é comparada com o BANCO a cada passo (reapresentar não cria nada).
 * Extrato sobreposto: no lote misto o segundo extrato cobre o mesmo período com um dia diferente. As linhas iguais não somam de novo, a diferente fica
 * retida até a decisão em Pendências e, depois de incluída, reapresentar o arquivo não duplica.
 * Quantidades da Carteira em pt-BR, sem perder casas.
 * Requer `npm run build`.
 */
let dir: string
let dbPath: string
test.beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-qf01-03-'))
  dbPath = path.join(dir, 'aureon.db')
})
test.afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // handle do SQLite no Windows; pasta temporária descartável
  }
})

async function lancar(): Promise<{ app: ElectronApplication; w: Page }> {
  const env: Record<string, string | undefined> = {
    ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
    AUREON_REFERENCIAS_LOCAIS: path.join(dir, 'referencias-inexistentes.json'), AUREON_SEM_CONFIG_PROJETO: 'true'
  }
  delete env['ELECTRON_RUN_AS_NODE']
  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`], env })
  const w = await app.firstWindow()
  await w.waitForLoadState('domcontentloaded')
  await w.setViewportSize({ width: 1600, height: 1000 })
  return { app, w }
}

async function importar(w: Page, arquivos: string[]) {
  await w.getByTestId('nav-adicionar-documentos').click()
  const antes = await w.getByTestId('documento-item').count()
  await w.getByTestId('input-arquivo').setInputFiles(arquivos)
  await expect(w.getByTestId('documento-item')).toHaveCount(antes + arquivos.length)
  await expect(w.getByTestId('progresso-importacao')).toContainText('Importação concluída', { timeout: 90_000 })
}

/** Pendências de sobreposição gravadas (somente leitura). */
const sobreposicoes = () => {
  const db = new Database(dbPath, { readonly: true })
  try {
    return db.prepare('select motivo, linhas_retidas as linhas, resolucao from extrato_sobreposicao order by id').all()
  } finally {
    db.close()
  }
}

/** Fatos financeiros gravados (somente leitura). O que importa para a idempotência: documentos, registros extraídos, itens propostos e entidades definitivas. */
const banco = () => {
  const db = new Database(dbPath, { readonly: true })
  try {
    const n = (tabela: string) => (db.prepare(`select count(*) n from ${tabela}`).get() as { n: number }).n
    return {
      documentos: n('documento_fisico'),
      registrosExtraidos: n('registro_extraido'),
      itensPropostos: n('item_proposto'),
      entidadesDefinitivas: n('entidade_definitiva'),
      competencias: db.prepare('select ano, mes, versao from competencia_declarada').all() as Array<{ ano: number; mes: number; versao: number }>,
      historicoCompetencia: n('competencia_declarada_historico')
    }
  } finally {
    db.close()
  }
}

const extrato = (valorCompra: string) =>
  construirBancoASintetico([
    LINHA_SALDO_ANTERIOR,
    ['03/04/2026', 'Entrada sintetica', 'Origem sintetica', '50001', '10.500,00', 'Entrada'],
    ['10/04/2026', 'COMPRA LOTE SINTETICA', 'LOJA LOTE SINTETICA', '30000', '-300,00', 'Saída'],
    ['12/04/2026', 'Compra sintetica unica', 'Estabelecimento sintetico', '20001', valorCompra, 'Saída']
  ])

const semPergunta = async (w: Page) => {
  await expect(w.getByRole('button', { name: 'Confirmar mês' })).toHaveCount(0)
  await expect(w.locator('[data-testid^="declarar-competencia-"]')).toHaveCount(0)
  await expect(w.getByTestId('docs-resultado')).not.toContainText('este documento se refere a qual mês')
}

test('Mês vigente em todas as linhas e resumo fiel ao banco — importação, declaração, sair/voltar, reimportação, lote misto, reinício e correção', async () => {
  test.setTimeout(420_000)
  const arqExtrato = path.join(dir, 'conta-sintetica.xlsx')
  const arqAtivos = path.join(dir, 'ativos-sinteticos.xls')
  const arqExtratoNovo = path.join(dir, 'conta-sintetica-2.xlsx')
  const arqInvalido = path.join(dir, 'anotacoes.txt')
  writeFileSync(arqExtrato, await extrato('-804,56'))
  writeFileSync(arqAtivos, construirAtivosSintetico())
  writeFileSync(arqExtratoNovo, await extrato('-111,11'))
  writeFileSync(arqInvalido, 'arquivo sintetico que nao e um documento financeiro')

  const s1 = await lancar()
  let aposPrimeira: ReturnType<typeof banco>
  try {
    const w = s1.w
    // ---- importação inicial: tudo novo; documento de Ativos sem mês pergunta (legítimo)
    await importar(w, [arqExtrato, arqAtivos])
    await expect(w.getByTestId('resumo-arquivos')).toContainText('2 arquivos enviados')
    await expect(w.getByTestId('resumo-arquivos-novos')).toHaveText('2 novos')
    await expect(w.getByTestId('resumo-arquivos-ja-na-base')).toHaveText('0 já estavam na base')
    await expect(w.getByTestId('resumo-movimentacoes')).toHaveText('Movimentações: 3')
    await expect(w.getByTestId('resumo-posicoes')).toHaveText('Posições: 4')
    await expect(w.getByTestId('resumo-ja-na-base-linha')).toHaveCount(0)
    const itemAtivos = w.getByTestId('documento-item').filter({ hasText: 'ativos-sinteticos.xls' })
    const formulario = itemAtivos.locator('[data-testid^="declarar-competencia-"]')
    await expect(formulario).toBeVisible()
    aposPrimeira = banco()
    expect(aposPrimeira.documentos).toBe(2)
    expect(aposPrimeira.competencias).toEqual([])

    // ---- declaração de abril/2026
    await formulario.getByLabel('Ano do documento').selectOption('2026')
    await formulario.getByLabel('Mês do documento').selectOption('4')
    await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(itemAtivos.getByTestId('competencia-declarada-confirmacao')).toContainText('Mês registrado: Abril de 2026, informado por você', { timeout: 15_000 })
    await semPergunta(w)
    await expect(w.getByTestId('documentos-organizados').locator('[data-testid$="-periodo"]').filter({ hasText: 'mês informado por você' })).toHaveText('Abr 2026 · mês informado por você')
    expect(banco()).toEqual({ ...aposPrimeira, competencias: [{ ano: 2026, mes: 4, versao: 1 }], historicoCompetencia: 1 })
    const comMes = banco()

    // ---- navegar para outra página e voltar: a linha antiga não volta a perguntar; o resumo é o mesmo
    await w.getByTestId('nav-home').click()
    await w.getByTestId('nav-patrimonio').click()
    await w.getByTestId('nav-adicionar-documentos').click()
    await expect(w.getByTestId('documento-item')).toHaveCount(2)
    await expect(itemAtivos.getByTestId('competencia-declarada-confirmacao')).toContainText('Abril de 2026')
    await semPergunta(w)
    await expect(w.getByTestId('resumo-movimentacoes')).toHaveText('Movimentações: 3')
    expect(banco()).toEqual(comMes)

    // ---- reapresentação dos MESMOS bytes: nada novo; contadores não dobram; linha antiga e nova coerentes
    await importar(w, [arqExtrato, arqAtivos])
    await expect(w.getByTestId('resumo-arquivos')).toContainText('4 arquivos enviados')
    await expect(w.getByTestId('resumo-arquivos-novos')).toHaveText('2 novos')
    await expect(w.getByTestId('resumo-arquivos-ja-na-base')).toHaveText('2 já estavam na base')
    await expect(w.getByTestId('resumo-movimentacoes')).toHaveText('Movimentações: 3')
    await expect(w.getByTestId('resumo-posicoes')).toHaveText('Posições: 4')
    await expect(w.getByTestId('resumo-ja-na-base-movimentacoes')).toHaveText('Movimentações: 3')
    await expect(w.getByTestId('resumo-ja-na-base-posicoes')).toHaveText('Posições: 4')
    await expect(w.getByTestId('resumo-lidos-linha')).toContainText('não é o total da sua base')
    await expect(w.getByTestId('resumo-importacao-nota')).toContainText('não contabiliza nada de novo')
    await expect(itemAtivos).toHaveCount(2)
    await expect(itemAtivos.first().getByTestId('competencia-declarada-confirmacao')).toContainText('Abril de 2026')
    await expect(itemAtivos.last().getByTestId('competencia-ja-registrada')).toContainText('Mês deste documento: Abril de 2026')
    await semPergunta(w)
    expect(banco(), 'reapresentar não cria documento, registro, item nem entidade, e não regrava o mês').toEqual(comMes)
    await expect(w.getByTestId('documentos-organizados').locator('.documentos-organizados__contagem')).toHaveText('2')

    // ---- lote misto: um documento novo, um repetido e um inválido
    await importar(w, [arqExtratoNovo, arqExtrato, arqInvalido])
    await expect(w.getByTestId('resumo-arquivos')).toContainText('7 arquivos enviados')
    await expect(w.getByTestId('resumo-arquivos-novos')).toHaveText('3 novos')
    await expect(w.getByTestId('resumo-arquivos-ja-na-base')).toHaveText('3 já estavam na base')
    await expect(w.getByTestId('resumo-arquivos-recusados')).toHaveText('1 não importado')
    // o segundo extrato sobrepõe o primeiro: 2 linhas iguais já contabilizadas e 1 diferente no mesmo dia, retida
    await expect(w.getByTestId('resumo-movimentacoes')).toHaveText('Movimentações: 3')
    await expect(w.getByTestId('resumo-ja-na-base-movimentacoes')).toHaveText('Movimentações: 8') // 3 + 3 das reapresentações + 2 do extrato sobreposto
    await expect(w.getByTestId('resumo-aguardando-movimentacoes')).toHaveText('Movimentações: 1')
    await expect(w.getByTestId('resumo-lidos-movimentacoes')).toHaveText('Movimentações: 12')
    const itemSobreposto = w.getByTestId('documento-item').filter({ hasText: 'conta-sintetica-2.xlsx' })
    await expect(itemSobreposto.getByTestId('documento-estado')).toContainText('Documento recebido — aguarda sua decisão')
    await expect(itemSobreposto.getByTestId('documento-aguarda-decisao')).toContainText('0 novas · 2 já contabilizadas · 1 aguarda sua decisão em Pendências')
    await expect(itemSobreposto.getByTestId('documento-integridade')).toContainText('1 movimentação aguarda a sua decisão em Pendências')
    await expect(itemSobreposto.getByTestId('documento-integridade-linhas')).toContainText('4 linhas lidas · 3 aproveitadas · 1 ignorada de propósito')
    await expect(w.getByTestId('nav-selo-pendencias')).toBeVisible()
    const misto = banco()
    expect(misto.documentos).toBe(3)
    expect(misto.entidadesDefinitivas, 'nada entra antes da decisão').toBe(comMes.entidadesDefinitivas)
    expect(sobreposicoes()).toEqual([{ motivo: 'dia-divergente', linhas: 1, resolucao: null }])

    // Organizados identifica o documento sem mudar os filtros
    await w.getByTestId('docs-aba-organizados').click()
    await expect(w.getByTestId('docs-aba-organizados')).toContainText('3 documentos · 1 aguarda decisão')
    const organizados = w.getByTestId('documentos-organizados')
    await expect(organizados.locator('.documentos-organizados__contagem')).toHaveText('3')
    const cartaoSobreposto = organizados.locator('.documento-organizado-card').filter({ hasText: 'conta-sintetica-2.xlsx' })
    await expect(cartaoSobreposto).toContainText('Aguarda sua decisão')
    await expect(cartaoSobreposto).toContainText('1 movimentação aguarda sua decisão em Pendências e ainda não entra nos totais.')
    await expect(cartaoSobreposto).not.toContainText('✓ Organizado')
    await expect(organizados.locator('[data-testid$="-aguarda"]')).toHaveCount(1)
    await w.getByTestId('docs-f-situacao-nos-totais').click()
    await expect(w.getByTestId('docs-f-resultado')).toHaveText('Mostrando 3 de 3')
    await w.getByTestId('docs-f-situacao-todos').click()

    // resolução pela interface real
    await abrirPendencia(w, 'extratosSobrepostos')
    await w.locator('[data-testid^="extrato-sobreposto-incluir-"]').click()
    await expect.poll(() => banco().entidadesDefinitivas).toBe(comMes.entidadesDefinitivas + 1)
    expect(sobreposicoes()).toEqual([{ motivo: 'dia-divergente', linhas: 1, resolucao: 'incluir' }])
    await fecharDetalhePendencia(w)
    await w.getByTestId('nav-adicionar-documentos').click()
    await w.getByTestId('docs-aba-organizados').click()
    await expect(cartaoSobreposto).toContainText('✓ Organizado')
    await expect(cartaoSobreposto).toContainText('1 movimentação')
    await expect(organizados.locator('[data-testid$="-aguarda"]')).toHaveCount(0)
    await expect(w.getByTestId('docs-aba-organizados')).not.toContainText('decisão')
    const incluido = banco()

    // reimportação depois da decisão: nada duplica, nenhuma pendência volta
    await importar(w, [arqExtratoNovo])
    const reapresentado = w.getByTestId('documento-item').last()
    await expect(reapresentado.getByTestId('documento-ja-nos-totais')).toContainText('0 novas organizadas, 3 já estavam nos totais')
    await expect(reapresentado.getByTestId('documento-integridade')).toContainText('0 movimentações novas incluídas; 3 já estavam nos totais')
    await expect(reapresentado.getByTestId('documento-processamento-pendente')).toHaveCount(0)
    await expect(reapresentado.getByTestId('documento-aguarda-decisao')).toHaveCount(0)
    await expect(w.getByTestId('resumo-movimentacoes')).toHaveText('Movimentações: 3')
    await expect(w.getByTestId('resumo-ja-na-base-movimentacoes')).toHaveText('Movimentações: 11')
    expect(banco(), 'reimportar não cria documento, registro, item nem entidade').toEqual(incluido)
    expect(sobreposicoes()).toEqual([{ motivo: 'dia-divergente', linhas: 1, resolucao: 'incluir' }])
    aposPrimeira = incluido
  } finally {
    await s1.app.close()
  }
  expect(banco(), 'fechar o aplicativo não altera nada').toEqual(aposPrimeira)

  // ---- reinício: a sessão recomeça vazia; reapresentar informa o mês e nada é somado
  const s2 = await lancar()
  try {
    const w = s2.w
    await w.getByTestId('nav-adicionar-documentos').click()
    await expect(w.getByTestId('docs-resultado')).toHaveCount(0)
    await importar(w, [arqAtivos, arqExtrato])
    await expect(w.getByTestId('resumo-arquivos-novos')).toHaveText('0 novos')
    await expect(w.getByTestId('resumo-arquivos-ja-na-base')).toHaveText('2 já estavam na base')
    await expect(w.getByTestId('resumo-linha')).toHaveCount(0) // nenhuma linha de "Registros novos"
    await expect(w.getByTestId('resumo-ja-na-base-posicoes')).toHaveText('Posições: 4')
    const itemAtivos = w.getByTestId('documento-item').filter({ hasText: 'ativos-sinteticos.xls' })
    await expect(itemAtivos.getByTestId('competencia-ja-registrada')).toContainText('Mês deste documento: Abril de 2026, como você já informou')
    await semPergunta(w)
    expect(banco()).toEqual(aposPrimeira)

    // ---- edição explícita da competência: abril → maio; a linha do resultado acompanha; histórico preservado; nenhum fato duplicado
    await itemAtivos.getByTestId('competencia-ja-registrada-alterar').click()
    const secao = w.getByTestId('documentos-mes-titular')
    await expect(secao).toBeVisible()
    await secao.locator('[data-testid$="-corrigir"]').click()
    await secao.getByTestId('competencia-editor-mes').selectOption('5')
    await secao.getByTestId('competencia-editor-revisar').click()
    await secao.getByTestId('competencia-editor-confirmar').click()
    await expect(itemAtivos.getByTestId('competencia-ja-registrada')).toContainText('Mês deste documento: Maio de 2026', { timeout: 15_000 })
    await expect(w.getByTestId('docs-resultado')).not.toContainText('Abril de 2026')
    // depois de relido, o acervo mostra a competência declarada no formato curto
    await expect(w.getByTestId('documentos-organizados').locator('[data-testid$="-periodo"]').filter({ hasText: 'informado por você' })).toHaveText('mai/2026 · informado por você')
    await semPergunta(w)
    expect(banco()).toEqual({ ...aposPrimeira, competencias: [{ ano: 2026, mes: 5, versao: 2 }], historicoCompetencia: 2 })
  } finally {
    await s2.app.close()
  }
})

test('Quantidades da Carteira em pt-BR, com todas as casas (fundo fracionado, ação inteira, posição vendida)', async () => {
  test.setTimeout(240_000)
  const arqAtivos = path.join(dir, 'ativos-sinteticos.xls')
  writeFileSync(arqAtivos, construirAtivosSintetico())
  const { app, w } = await lancar()
  try {
    await importar(w, [arqAtivos])
    const formulario = w.locator('[data-testid^="declarar-competencia-"]')
    await formulario.getByLabel('Ano do documento').selectOption('2026')
    await formulario.getByLabel('Mês do documento').selectOption('4')
    await formulario.getByRole('button', { name: 'Confirmar mês' }).click()
    await expect(w.getByTestId('competencia-declarada-confirmacao')).toBeVisible({ timeout: 15_000 })

    await w.getByTestId('nav-patrimonio').click()
    await w.getByTestId('aba-patrimonio-carteira').click()
    const lista = w.getByTestId('posicoes-lista')
    await expect(lista).toBeVisible({ timeout: 20_000 })
    const quantidades = lista.locator('[data-testid$="-quantidade"]')
    await expect(quantidades).toHaveCount(3)
    expect((await quantidades.allTextContents()).sort()).toEqual(['-100 unidades', '500 unidades', '8.214,31872906 unidades'])
    await expect(lista).not.toContainText('8214.31872906') // a forma antiga, com ponto decimal e sem milhar
    // a posição sem quantidade no documento continua sem quantidade: nada é inventado
    await expect(w.getByTestId('posicoes-lista').locator('li').filter({ hasText: 'CRA Pré Teste' }).locator('[data-testid$="-quantidade"]')).toHaveCount(0)
    // dinheiro segue o seu próprio formato
    await expect(lista).toContainText('R$ 15.429,84')

    // o valor guardado não mudou: a quantidade persiste com todas as casas
    const db = new Database(dbPath, { readonly: true })
    try {
      const linhas = db.prepare("select payload_json from entidade_definitiva where payload_json like '%8214.31872906%'").all()
      expect(linhas.length).toBeGreaterThan(0)
    } finally {
      db.close()
    }
  } finally {
    await app.close()
  }
})
