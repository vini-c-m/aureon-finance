import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { construirFaturaC6Sintetica, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { CREDENCIAL_SINTETICA } from '../helpers/documentos-futuros.js'

/** Boleto pago pelo BB entra na prova de pagamento, com as mesmas três exigências dos outros bancos. Tudo sintético, banco descartável. */
const MARCO = { ano: 2026, mes: 3 }
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-boleto-bb-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dir = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'c6-fatura-master.dpapi'), Buffer.from(Dpapi.protectData(Buffer.from(CREDENCIAL_SINTETICA, 'utf16le'), null, 'CurrentUser')).toString('hex'), 'utf-8')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows pode manter o handle por instantes; pasta descartável.
    }
  }
})

const linhaC6 = (dataCompra: string, valorReais: number, descricao: string): LinhaFaturaSintetica => ({ dataCompra, nomeCartao: 'TESTE T TESTE', finalCartao: '1111', categoria: 'Categoria A', descricao, parcela: 'Única', valorDolares: 0, cotacaoReais: 0, valorReais })
const faturaC6 = async (pago: number) => new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ nomeAba: '10 de Março', linhas: [linhaC6('05/03/2026', 300, 'LOJA A'), linhaC6('10/03/2026', -pago, 'Pag Fatura Boleto')] })), { password: CREDENCIAL_SINTETICA }))
const extratoBB = (beneficiario: string, valor = '-300,00') => construirBancoASintetico([
  ['10/03/2026', 'Saldo Anterior', ' ', ' ', '10.000,00', ' '],
  ['10/03/2026', 'Pagamento de Boleto', beneficiario, '91001', valor, 'Saída'],
  ['10/03/2026', 'S A L D O', ' ', ' ', '9.700,00', ' ']
])
const tipoDoBoleto = () => (opened.sqlite.prepare(`SELECT cf.tipo_economico t FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id LEFT JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id WHERE ip.tipo = 'lancamento-banco-a' AND ed.tipo = 'transacao' AND ed.valor_principal_centavos < 0`).get() as { t: string | null } | undefined)?.t ?? null
const saidas = async () => (await obterFinanceiroMensal(opened.db, MARCO, { filtroVigenciaSantander: true, filtroVigenciaItau: true, atribuirCompetenciaItau: true })).fluxo.saidasValor

describe('Boleto pago pelo BB', () => {
  it.each(['extrato antes da fatura', 'fatura antes do extrato'])('com as três provas não soma com as compras (%s)', async (ordem) => {
    // A chave de identidade é o que grava o escopo da fatura (e, com ele, o mês do vencimento), como no aplicativo.
    const proc = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
    const bb = await extratoBB('BANCO C6 S.A.')
    const fatura = await faturaC6(300)
    for (const b of ordem.startsWith('extrato') ? [bb, fatura] : [fatura, bb]) await proc(b)
    expect(tipoDoBoleto()).toBe('PagamentoFatura')
    expect(await saidas()).toBe('300.00')
    // A fatura detalha o pagamento: ele não pode reaparecer como "Cartão sem detalhe".
    const cartao = (await obterFinanceiroMensal(opened.db, MARCO, { filtroVigenciaSantander: true, filtroVigenciaItau: true, atribuirCompetenciaItau: true })).cartaoSemDetalhamento
    expect(cartao?.quantidade ?? 0).toBe(0)
    expect(cartao?.aConferir?.quantidade ?? 0).toBe(0)
    expect(cartao?.aEsclarecer?.quantidade ?? 0).toBe(0)
  })

  it('sem o pagamento declarado pelo emissor, nada é presumido', async () => {
    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(await extratoBB('BANCO C6 S.A.'))
    expect(tipoDoBoleto()).toBeNull()
  })

  it('valor diferente do declarado pelo emissor não é prova', async () => {
    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(await extratoBB('BANCO C6 S.A.'))
    await proc(await faturaC6(299))
    expect(tipoDoBoleto()).toBeNull()
  })

  it('beneficiário de outro emissor não é prova', async () => {
    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(await extratoBB('ITAU UNIBANCO S.A.'))
    await proc(await faturaC6(300))
    expect(tipoDoBoleto()).toBeNull()
  })
})
