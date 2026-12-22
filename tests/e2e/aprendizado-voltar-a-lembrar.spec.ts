import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { listarRegras } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { ambienteClassificacao } from './helpers-classificacao'

/**
 * E2E real: regra esquecida NÃO volta sozinha; a decisão seguinte diz honestamente que não foi memorizada e oferece
 * "Voltar a lembrar esta escolha"; o pedido explícito reaprende com a escolha NOVA, sobrevive ao reinício e não duplica a regra.
 * Documentos SINTÉTICOS (formato Banco A).
 */
const DESCRICAO = 'NETFLIX Assinatura'
let tempDir: string

test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-voltar-a-lembrar-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
  }
})

async function gerarExtrato(nome: string, dia: string, valor: string): Promise<string> {
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, [`${dia}/03/2026`, DESCRICAO, 'Estabelecimento Teste', '12345', valor, 'Saída']])
  const arquivo = path.join(tempDir, nome)
  writeFileSync(arquivo, bytes)
  return arquivo
}

test('Electron real: esquecida → decisão nova não memorizada → "Voltar a lembrar" → após reinício a próxima segue a escolha nova', async () => {
  test.setTimeout(180_000)
  const dbPath = path.join(tempDir, 'e2e-voltar.db')
  const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
  const lancar = () => electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'perfil')}`], env: ambienteClassificacao(tempDir, dbPath) })
  type Janela = Awaited<ReturnType<Awaited<ReturnType<typeof lancar>>['firstWindow']>>

  async function importar(window: Janela, arquivo: string) {
    await window.getByTestId('nav-adicionar-documentos').click()
    const chooser = window.waitForEvent('filechooser')
    await window.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(arquivo)
    await expect(window.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 20_000 })
  }
  async function abrirLista(window: Janela, n: number) {
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
    await expect(lista).toHaveCount(n, { timeout: 10_000 })
    return lista
  }
  async function classificar(linha: ReturnType<Janela['locator']>, categoria: string, subcategoria: string) {
    await linha.getByTestId(/classificacao-editar-\d+/).click()
    const form = linha.getByTestId(/classificacao-form-\d+/)
    await form.getByTestId(/classificacao-campo-\d+-categoria-valor/).fill(categoria)
    await form.getByTestId(/classificacao-campo-\d+-subcategoria-valor/).fill(subcategoria)
    await form.getByTestId(/classificacao-salvar-\d+/).click()
  }

  const e = [await gerarExtrato('e1.xlsx', '02', '-50,00'), await gerarExtrato('e2.xlsx', '09', '-61,00'), await gerarExtrato('e3.xlsx', '16', '-72,00'), await gerarExtrato('e4.xlsx', '23', '-83,00')]

  const sessao1 = await lancar()
  try {
    const window = await sessao1.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importar(window, e[0]!)
    let lista = await abrirLista(window, 1)
    await classificar(lista.first(), 'Lazer', 'Assinaturas')
    await expect(window.getByTestId(/classificacao-aprendizado-aviso-\d+/).first()).toContainText('lembrará desta escolha', { timeout: 10_000 })

    await importar(window, e[1]!)
    lista = await abrirLista(window, 2)
    const aprendida = lista.filter({ has: window.getByTestId(/classificacao-origem-aprendida-\d+/) })
    await aprendida.getByTestId(/classificacao-esquecer-regra-\d+/).click()
    await expect(window.getByTestId(/classificacao-aprendizado-aviso-\d+/).first()).toContainText('Regra esquecida', { timeout: 10_000 })

    await importar(window, e[2]!)
    lista = await abrirLista(window, 3)
    const nova = lista.filter({ hasNot: window.getByTestId(/movimentacao-\d+-categoria/).filter({ hasText: 'Lazer' }) })
    await expect(nova).toHaveCount(1) // esquecida: a terceira não foi classificada sozinha
    await classificar(nova, 'Lazer', 'Cultura e Entretenimento')
    const aviso = window.getByTestId(/classificacao-aprendizado-aviso-\d+/).first()
    await expect(aviso).toContainText('não memorizada: você pediu para o Aureon esquecer este padrão', { timeout: 10_000 })
    await expect(aviso).not.toContainText('lembrará')
    await window.getByTestId(/classificacao-voltar-a-lembrar-\d+/).first().click()
    await expect(window.getByTestId(/classificacao-aprendizado-aviso-\d+/).first()).toContainText('voltou a lembrar, agora com esta escolha', { timeout: 10_000 })
    await expect(window.getByTestId(/classificacao-voltar-a-lembrar-\d+/)).toHaveCount(0)
  } finally {
    await sessao1.close()
  }

  const sessao2 = await lancar()
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importar(window, e[3]!)
    const lista = await abrirLista(window, 4)
    await expect(lista.filter({ hasText: 'Lazer / Cultura e Entretenimento' })).toHaveCount(2)
    const aprendida = lista.filter({ has: window.getByTestId(/classificacao-origem-aprendida-\d+/) })
    await expect(aprendida.getByTestId(/movimentacao-\d+-categoria/)).toContainText(['Lazer / Cultura e Entretenimento'])
  } finally {
    await sessao2.close()
  }

  const db = openDatabase(dbPath)
  try {
    const regras = await listarRegras(db.db)
    expect(regras).toHaveLength(1)
    expect(regras[0]!.estado).toMatchObject({ status: 'ativa', alvo: { categoria: 'Lazer', subcategoria: 'Cultura e Entretenimento' } })
    expect(regras[0]!.estado.alvosAnteriores).toContainEqual(expect.objectContaining({ categoria: 'Lazer', subcategoria: 'Assinaturas' }))
  } finally {
    await closeDatabase(db)
  }
})
