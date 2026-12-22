import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterConciliacaoCartao, vincularPagamentoCartao } from '../../app/application/conciliacao-pagamento-fatura.js'
import { construirC6Sintetico, type LinhaC6Sintetica } from '../unit/ingestion/c6/fixtures.js'
import { construirFaturaC6Sintetica, LINHA_UNICA, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { faturaItauPdf } from './helpers-escopo-fatura.js'

/**
 * "Cartão sem detalhamento": o pagamento de fatura cuja fatura NÃO está importada aparece como gasto do mês, e deixa de contar (sem duplicar)
 * quando a fatura é importada ou a pessoa confirma o vínculo. Só leitura: Entradas, Saídas e Resultado seguem exatamente como o contrato de fluxo define. Banco descartável,
 * documentos sintéticos pelo pipeline real. Cenário: extrato C6 com pagamentos de R$ 50,00 (10/03) e R$ 700,00 (12/03).
 */
let tempDir: string
let opened: OpenedDatabase
let senhaC6 = ''
const MARCO = { ano: 2026, mes: 3 }

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cartao-sem-detalhe-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })

function instalarCredencial(arquivo: string, senha: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  return senha
}
const saida = (titulo: string, valor: number, data = '10/03/2026'): LinhaC6Sintetica => ({ dataLancamento: data, dataContabil: data, titulo, descricao: '', entrada: 0, saida: valor, saldoDoDia: 1000 })

async function importarExtrato() {
  const senha = instalarCredencial('c6-extrato-conta.dpapi', 'senha-teste-c6-extrato-000')
  senhaC6 = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-cartao-sem-detalhe-000')
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirC6Sintetico({ linhas: [saida('PGTO FAT CARTAO C6', 50), saida('PGTO FAT CARTAO C6', 700, '12/03/2026')] })), { password: senha }))
  await proc()(bytes)
}
async function importarFaturaC6(linhas: LinhaFaturaSintetica[], nomeAba: string) {
  await proc()(new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas, nomeAba })), { password: senhaC6 })))
}
const semDetalhe = async (periodo = MARCO) => (await obterFinanceiroMensal(opened.db, periodo)).cartaoSemDetalhamento

describe('Cartão sem detalhamento', () => {
  it('só o extrato: os dois pagamentos aparecem como "sem detalhamento" e o fluxo (Entradas/Saídas/Resultado) não muda', async () => {
    await importarExtrato()
    const f = await obterFinanceiroMensal(opened.db, MARCO)
    expect(f.cartaoSemDetalhamento).toMatchObject({ quantidade: 2, valor: '750.00' })
    expect(f.cartaoSemDetalhamento!.itens.map((i) => i.valor).sort()).toEqual(['50.00', '700.00'])
    // Sem decisão da pessoa, o motivo é "sem fatura correspondente" — nunca afirmado como "fatura não importada"
    expect(f.cartaoSemDetalhamento!.itens.every((i) => i.motivo === 'sem-fatura-correspondente')).toBe(true)
    // o pagamento segue EXCLUÍDO do fluxo (contrato): nada aqui soma Saídas
    expect(f.fluxo.saidasQuantidade).toBe(0)
  })

  it('fatura do mesmo emissor importada DEPOIS: o pagamento deixa de contar (sem duplicar) e nada é apagado', async () => {
    await importarExtrato()
    expect((await semDetalhe())!.quantidade).toBe(2)
    const antes = (opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n
    await importarFaturaC6([LINHA_UNICA, { ...LINHA_UNICA, descricao: 'LOJA B', valorReais: 700 }], '10 de Março')
    expect(await semDetalhe()).toMatchObject({ quantidade: 0, valor: '0.00' })
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n).toBeGreaterThan(antes) // só a fatura acrescentou fatos
  })

  it('fatura de OUTRO emissor (Itaú) não cobre pagamento de extrato C6: continua sem detalhamento', async () => {
    await importarExtrato()
    instalarCredencial('itau-fatura.dpapi', 'senha-teste-itau-sem-detalhe-000')
    await proc()(faturaItauPdf({ vencimento: '10/03/2026' }))
    expect(await semDetalhe()).toMatchObject({ quantidade: 2, valor: '750.00' })
  })

  it('a pessoa declara que a fatura NÃO foi importada: o pagamento segue sem detalhamento mesmo com fatura próxima', async () => {
    await importarExtrato()
    await importarFaturaC6([LINHA_UNICA], '10 de Março')
    // A fatura de R$ 50 cobre só o pagamento de R$ 50. Antes ela também "cobria" o de R$ 700, que sumia da leitura.
    expect(await semDetalhe()).toMatchObject({ quantidade: 1, valor: '700.00' })
    const r = await obterConciliacaoCartao(opened.db)
    if (r.estado !== 'ok') throw new Error('conciliação indisponível')
    const p = r.pagamentos.find((x) => x.centavos === 5000)!
    await vincularPagamentoCartao(opened.db, { pagamentoRef: p.ref, decisao: 'fatura-nao-importada', faturaRef: null, impressao: p.impressao, chaveSolicitacao: 'sem-detalhe-declarado-1' })
    expect(await semDetalhe()).toMatchObject({ quantidade: 1, valor: '50.00' })
  })

  it('só conta o mês do pagamento: outro mês não herda; ausência de pagamento é zero real, falha de leitura seria null', async () => {
    await importarExtrato()
    expect(await semDetalhe({ ano: 2026, mes: 2 })).toMatchObject({ quantidade: 0, valor: '0.00' })
    expect(await semDetalhe({ ano: 2026, mes: 3 })).toMatchObject({ quantidade: 2 })
  })

  it('Mostra o resultado após o cartão sem detalhe, sem alterar Entradas, Saídas nem Resultado', async () => {
    await importarExtrato()
    const f = await obterFinanceiroMensal(opened.db, MARCO)
    expect(f.fluxo.saidasQuantidade).toBe(0)
    expect(f.fluxo.resultadoValor).toBe('0.00')
    expect(f.cartaoSemDetalhamento).toMatchObject({ valor: '750.00', resultadoAposCartao: '-750.00', aConferir: { quantidade: 0 } })
  })

  it('Fatura com outro valor importada depois vira "a conferir", sem duplicar e nas duas ordens', async () => {
    await importarExtrato()
    await importarFaturaC6([{ ...LINHA_UNICA, descricao: 'LOJA X', valorReais: 123 }], '10 de Março')
    expect(await semDetalhe()).toMatchObject({ quantidade: 0, valor: '0.00', aConferir: { quantidade: 2, valor: '750.00' } })
    expect((await obterFinanceiroMensal(opened.db, MARCO)).fluxo.saidasValor).toBe('123.00')
  })
})
