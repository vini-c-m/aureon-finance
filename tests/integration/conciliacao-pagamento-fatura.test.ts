import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { declararCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { desfazerVinculoPagamentoCartao, obterConciliacaoCartao, vincularPagamentoCartao } from '../../app/application/conciliacao-pagamento-fatura.js'
import type { ConciliacaoCartaoIpc } from '../../app/application/ipc-contract.js'
import { construirC6Sintetico, type LinhaC6Sintetica } from '../unit/ingestion/c6/fixtures.js'
import { construirFaturaC6Sintetica, LINHA_UNICA, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { faturaItauPdf } from './helpers-escopo-fatura.js'
import { substituirReferenciaEmCopia } from '../../app/application/continuidade-btg-em-copia.js'
import { randomBytes } from 'node:crypto'

/**
 * Conciliação pagamento de cartão × fatura (Pacote 1), banco descartável e documentos sintéticos passando pelo pipeline real.
 * Cenário: o extrato C6 tem dois pagamentos de cartão tipados automaticamente (R$ 50,00 e R$ 700,00) e uma saída sem natureza de R$ 150,50.
 * Há duas faturas C6 (total R$ 50,00 e R$ 150,50) e uma fatura Itaú (total R$ 50,00, vencimento 10/03/2026).
 */
let tempDir: string
let opened: OpenedDatabase
let senhaC6 = ''
const MARCO = { ano: 2026, mes: 3 }

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-conciliacao-cartao-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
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

async function importarC6Extrato(linhas: LinhaC6Sintetica[]): Promise<Uint8Array> {
  const senha = instalarCredencial('c6-extrato-conta.dpapi', 'senha-teste-c6-extrato-000')
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirC6Sintetico({ linhas })), { password: senha }))
  await proc()(bytes)
  return bytes
}

async function importarFaturaC6(linhas: LinhaFaturaSintetica[], nomeAba: string): Promise<Uint8Array> {
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas, nomeAba })), { password: senhaC6 }))
  await proc()(bytes)
  return bytes
}

const saida = (titulo: string, valor: number, data = '10/03/2026'): LinhaC6Sintetica => ({ dataLancamento: data, dataContabil: data, titulo, descricao: '', entrada: 0, saida: valor, saldoDoDia: 1000 })

async function cenario(opcoes: { itau?: boolean } = {}) {
  senhaC6 = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-conciliacao-cartao-000')
  instalarCredencial('itau-fatura.dpapi', 'senha-teste-conciliacao-itau-000')
  await importarC6Extrato([saida('PGTO FAT CARTAO C6', 50), saida('PGTO FAT CARTAO C6', 700, '12/03/2026'), saida('COMPRA AVULSA TESTE', 150.5, '11/03/2026')])
  const f1 = await importarFaturaC6([LINHA_UNICA], '10 de Março')
  const f2 = await importarFaturaC6([{ ...LINHA_UNICA, descricao: 'LOJA B', valorReais: 100.5 }, { ...LINHA_UNICA, descricao: 'LOJA C' }], '11 de Março')
  for (const b of [f1, f2]) {
    const id = identificarDocumentoFisico(b).id
    await declararCompetenciaFaturaC6(opened.db, { documentos: [id], documentoEscolhidoId: id, ano: 2026, mes: 3 })
  }
  if (opcoes.itau !== false) await proc()(faturaItauPdf({ vencimento: '10/03/2026' }))
}

async function ler(): Promise<Extract<ConciliacaoCartaoIpc, { estado: 'ok' }>> {
  const r = await obterConciliacaoCartao(opened.db)
  if (r.estado !== 'ok') throw new Error('conciliação indisponível')
  return r
}
let seq = 0
const chave = () => `conciliacao-${++seq}-abcdef`
const dumpDados = async () =>
  JSON.stringify({
    ed: await opened.db.selectFrom('entidade_definitiva').selectAll().orderBy('id').execute(),
    cf: await opened.db.selectFrom('classificacao_financeira').selectAll().orderBy('id').execute(),
    re: await opened.db.selectFrom('registro_extraido').selectAll().orderBy('id').execute()
  })

describe('leitura: candidatas, lacunas e suspeitas — nada é vinculado sozinho', () => {
  it('rotação preserva pagamento vinculado, competência C6 e histórico sem transportar decisões a outro documento', async () => {
    await cenario()
    const r = await ler(), p = r.pagamentos.find(p => p.candidatas.length > 0)!, fatura = r.faturas.find(f => f.emissor === 'c6')!
    expect((await vincularPagamentoCartao(opened.db, { pagamentoRef: p.ref, decisao: 'vinculada', faturaRef: fatura.ref, impressao: p.impressao, chaveSolicitacao: chave() })).resultado).toBe('aplicado')
    const tabelas = ['pagamento_fatura_vinculo', 'pagamento_fatura_vinculo_historico', 'c6_fatura_competencia_decisao', 'c6_fatura_competencia_decisao_membro', 'c6_fatura_competencia_decisao_historico', 'entidade_definitiva', 'classificacao_financeira']
    const foto = () => JSON.stringify(tabelas.map(t => opened.sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()))
    const antes = foto(), conciliacao = JSON.stringify(await ler())
    const nova = randomBytes(32)
    vi.stubEnv('AUREON_TEST_MODE', 'true'); vi.stubEnv('AUREON_RECUPERACAO_HISTORICA', 'copia'); vi.stubEnv('AUREON_DISPOSABLE_DB_PATH', opened.path)
    try {
      await substituirReferenciaEmCopia(opened, nova, 'perda-confirmada')
      expect(foto() === antes).toBe(true)
      expect(JSON.stringify(await ler()) === conciliacao).toBe(true)
    } finally { nova.fill(0); vi.unstubAllEnvs() }
  })
  it('apresenta pagamentos tipados, faturas, candidatas por valor (ambiguidade preservada), pagamento sem fatura e saída não tipada suspeita', async () => {
    await cenario()
    const r = await ler()
    expect(r.pagamentos.map((p) => p.centavos).sort((a, b) => a - b)).toEqual([5000, 70000])
    expect(r.faturas.map((f) => `${f.emissor}:${f.comprasCentavos}`).sort()).toEqual(['c6:15050', 'c6:5000', 'itau:5000'])
    expect(r.faturas.find((f) => f.emissor === 'itau')!.vencimento).toBe('2026-03-10')

    const p50 = r.pagamentos.find((p) => p.centavos === 5000)!
    // R$ 50,00 bate com a fatura C6 de R$ 50,00 E com a fatura Itaú de R$ 50,00: duas candidatas, nenhuma confirmada.
    expect(p50.candidatas).toHaveLength(2)
    expect(p50.situacao).toBe('ambiguo')
    expect(p50.decisao).toBeNull()
    expect(p50.candidatas.every((c) => c.confianca === 'baixa' && c.alternativasDoPagamento === 2)).toBe(true)
    const c6 = p50.candidatas.find((c) => r.faturas.find((f) => f.ref === c.faturaRef)!.emissor === 'c6')!
    const itau = p50.candidatas.find((c) => r.faturas.find((f) => f.ref === c.faturaRef)!.emissor === 'itau')!
    expect(c6.emissorCompativel).toBe(true)
    expect(itau.emissorCompativel).toBe(false) // o rótulo do extrato é C6
    expect(itau.dataProximaDoVencimento).toBe(true)

    const p700 = r.pagamentos.find((p) => p.centavos === 70000)!
    expect(p700.situacao).toBe('sem-fatura')
    expect(p700.candidatas).toEqual([])

    // A saída sem natureza de R$ 150,50 tem o mesmo valor da fatura C6 de R$ 150,50: só alerta de possível dupla contagem.
    expect(r.suspeitas).toHaveLength(1)
    expect(r.suspeitas[0]).toMatchObject({ centavos: 15050, instituicao: 'C6', confianca: 'media' })
    expect(r.suspeitas[0]!.faturaRef).toBe(r.faturas.find((f) => f.comprasCentavos === 15050)!.ref)

    expect(r.resumo).toMatchObject({ pagamentos: 2, conciliados: 0, ambiguos: 1, semFatura: 1, suspeitas: 1, faturaNaoImportada: 0 })
    expect(r.resumo.faturasSemPagamento).toBe(3)
  })

  it('o que chega ao renderer não tem hash de documento, descrição do extrato nem estabelecimento', async () => {
    await cenario()
    const json = JSON.stringify(await ler())
    const docs = (await opened.db.selectFrom('documento_fisico').select('id').execute()).map((d) => d.id)
    expect(docs.length).toBeGreaterThan(0)
    for (const id of docs) expect(json).not.toContain(id)
    for (const proibido of ['PGTO FAT', 'DEBITO DE CARTAO', 'COMPRA AVULSA', 'LOJA', 'documento']) expect(json).not.toContain(proibido)
  })

  it('ler nunca altera dados: nenhuma entidade, classificação ou registro muda e nenhuma decisão é criada', async () => {
    await cenario()
    const antes = await dumpDados()
    await ler()
    await ler()
    expect(await dumpDados()).toBe(antes)
    expect(await opened.db.selectFrom('pagamento_fatura_vinculo').selectAll().execute()).toHaveLength(0)
  })

  it('sem nenhuma fatura: o pagamento aparece como "sem fatura" (lacuna visível), nunca some nem é vinculado', async () => {
    await importarC6Extrato([saida('PGTO FAT CARTAO C6', 50)])
    const r = await ler()
    expect(r.pagamentos).toHaveLength(1)
    expect(r.pagamentos[0]).toMatchObject({ situacao: 'sem-fatura', candidatas: [] })
    expect(r.faturas).toEqual([])
  })

  it('sem nenhum documento: ok e vazio (não é erro)', async () => {
    expect(await ler()).toMatchObject({ pagamentos: [], faturas: [], suspeitas: [] })
  })
})

describe('decisão humana: vincular, declarar fatura não importada, desfazer — sem efeito nos totais', () => {
  it('vincular a pagamento de R$ 50,00 à fatura C6 escolhida: conciliado, a fatura fica "paga conforme o total", totais e dados idênticos', async () => {
    await cenario()
    const antesDados = await dumpDados()
    const antesFin = JSON.stringify((await obterFinanceiroMensal(opened.db, MARCO)).fluxo)
    const r0 = await ler()
    const p = r0.pagamentos.find((x) => x.centavos === 5000)!
    const faturaC6 = r0.faturas.find((f) => f.emissor === 'c6' && f.comprasCentavos === 5000)!

    const base = { pagamentoRef: p.ref, decisao: 'vinculada' as const, faturaRef: faturaC6.ref, impressao: p.impressao, chaveSolicitacao: chave() }
    expect(await vincularPagamentoCartao(opened.db, base)).toEqual({ resultado: 'aplicado' })
    // Reenviar o MESMO pedido (retry/duplo clique) leva a impressão antiga: o estado mudou, então vira estado antigo — nunca duplica.
    expect(await vincularPagamentoCartao(opened.db, base)).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo', requerRevisao: true })

    const r1 = await ler()
    const p1 = r1.pagamentos.find((x) => x.ref === p.ref)!
    expect(p1).toMatchObject({ situacao: 'conciliado', decisao: 'vinculada', faturaRef: faturaC6.ref, valorConfereComVinculo: true })
    expect(p1.historico).toEqual([{ decisao: 'vinculada', estado: 'ativa', alteradoEm: expect.any(String) }])
    expect(r1.faturas.find((f) => f.ref === faturaC6.ref)).toMatchObject({ pagamentosVinculados: 1, pagoCentavos: 5000, situacaoPagamento: 'pago-conforme-total' })
    expect(r1.resumo.conciliados).toBe(1)
    expect(await opened.db.selectFrom('pagamento_fatura_vinculo').selectAll().execute()).toHaveLength(1)

    // Nenhuma decisão de conciliação muda dado, classificação nem número financeiro.
    expect(await dumpDados()).toBe(antesDados)
    expect(JSON.stringify((await obterFinanceiroMensal(opened.db, MARCO)).fluxo)).toBe(antesFin)
  })

  it('o humano pode vincular valor diferente (pagamento parcial) e a fatura mostra pago acima/abaixo do total; a UI recebe valorConfere=false', async () => {
    await cenario()
    const r0 = await ler()
    const p700 = r0.pagamentos.find((x) => x.centavos === 70000)!
    const f150 = r0.faturas.find((f) => f.comprasCentavos === 15050)!
    expect(await vincularPagamentoCartao(opened.db, { pagamentoRef: p700.ref, decisao: 'vinculada', faturaRef: f150.ref, impressao: p700.impressao, chaveSolicitacao: chave() })).toEqual({ resultado: 'aplicado' })
    const r1 = await ler()
    expect(r1.pagamentos.find((x) => x.ref === p700.ref)).toMatchObject({ situacao: 'conciliado', valorConfereComVinculo: false })
    expect(r1.faturas.find((f) => f.ref === f150.ref)).toMatchObject({ pagoCentavos: 70000, situacaoPagamento: 'pago-acima-do-total' })
  })

  it('"fatura não importada": a lacuna fica declarada; desfazer volta a "sem fatura"; histórico append-only; pode ser refeito', async () => {
    await cenario()
    const r0 = await ler()
    const p = r0.pagamentos.find((x) => x.centavos === 70000)!
    expect(await vincularPagamentoCartao(opened.db, { pagamentoRef: p.ref, decisao: 'fatura-nao-importada', faturaRef: null, impressao: p.impressao, chaveSolicitacao: chave() })).toEqual({ resultado: 'aplicado' })
    const r1 = await ler()
    const p1 = r1.pagamentos.find((x) => x.ref === p.ref)!
    expect(p1).toMatchObject({ situacao: 'fatura-nao-importada', decisao: 'fatura-nao-importada', faturaRef: null })
    expect(r1.resumo.faturaNaoImportada).toBe(1)

    expect(await desfazerVinculoPagamentoCartao(opened.db, { pagamentoRef: p.ref, impressao: p1.impressao, chaveSolicitacao: chave() })).toEqual({ resultado: 'aplicado' })
    const r2 = await ler()
    const p2 = r2.pagamentos.find((x) => x.ref === p.ref)!
    expect(p2).toMatchObject({ situacao: 'sem-fatura', decisao: null })
    expect(p2.historico.map((h) => h.estado)).toEqual(['ativa', 'revogada'])

    expect(await vincularPagamentoCartao(opened.db, { pagamentoRef: p.ref, decisao: 'fatura-nao-importada', faturaRef: null, impressao: p2.impressao, chaveSolicitacao: chave() })).toEqual({ resultado: 'aplicado' })
    expect((await ler()).pagamentos.find((x) => x.ref === p.ref)!.historico.map((h) => h.estado)).toEqual(['ativa', 'revogada', 'ativa'])
  })

  it('desfazer sem decisão é recusado; decisão idêntica com impressão atual e outra chave é "sem alteração"', async () => {
    await cenario()
    const r0 = await ler()
    const p = r0.pagamentos.find((x) => x.centavos === 70000)!
    expect(await desfazerVinculoPagamentoCartao(opened.db, { pagamentoRef: p.ref, impressao: p.impressao, chaveSolicitacao: chave() })).toMatchObject({ resultado: 'recusado', motivo: 'recusada' })
    await vincularPagamentoCartao(opened.db, { pagamentoRef: p.ref, decisao: 'fatura-nao-importada', faturaRef: null, impressao: p.impressao, chaveSolicitacao: chave() })
    const p1 = (await ler()).pagamentos.find((x) => x.ref === p.ref)!
    expect(await vincularPagamentoCartao(opened.db, { pagamentoRef: p.ref, decisao: 'fatura-nao-importada', faturaRef: null, impressao: p1.impressao, chaveSolicitacao: chave() })).toEqual({ resultado: 'sem-alteracao' })
  })

  it('referência desconhecida, impressão falsa ou fatura inexistente são recusadas sem gravar nada', async () => {
    await cenario()
    const r0 = await ler()
    const p = r0.pagamentos[0]!
    const f = r0.faturas[0]!
    const grava = (o: Partial<Parameters<typeof vincularPagamentoCartao>[1]>) => vincularPagamentoCartao(opened.db, { pagamentoRef: p.ref, decisao: 'vinculada', faturaRef: f.ref, impressao: p.impressao, chaveSolicitacao: chave(), ...o })
    expect(await grava({ pagamentoRef: 'p99' })).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' })
    expect(await grava({ impressao: 'f'.repeat(32) })).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' })
    expect(await grava({ faturaRef: 'f99' })).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' })
    expect(await opened.db.selectFrom('pagamento_fatura_vinculo').selectAll().execute()).toHaveLength(0)
    expect(await opened.db.selectFrom('pagamento_fatura_vinculo_historico').selectAll().execute()).toHaveLength(0)
  })

  it('a decisão sobrevive a fechar e reabrir o banco; se a fatura deixa de estar disponível o vínculo vira "indisponível" (nunca some em silêncio)', async () => {
    await cenario()
    const r0 = await ler()
    const p = r0.pagamentos.find((x) => x.centavos === 5000)!
    const f = r0.faturas.find((x) => x.emissor === 'c6' && x.comprasCentavos === 5000)!
    await vincularPagamentoCartao(opened.db, { pagamentoRef: p.ref, decisao: 'vinculada', faturaRef: f.ref, impressao: p.impressao, chaveSolicitacao: chave() })
    const dbPath = path.join(tempDir, 'aureon.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    expect((await ler()).pagamentos.find((x) => x.centavos === 5000)).toMatchObject({ situacao: 'conciliado', decisao: 'vinculada' })

    // A fatura vinculada deixa de estar disponível (reemissão não escolhida, documento fora do regime): o vínculo é SINALIZADO, nunca some nem vira conciliado.
    await opened.db.updateTable('pagamento_fatura_vinculo').set({ fatura_documento_id: 'documento-fora-do-regime' }).execute()
    const r = await ler()
    expect(r.resumo).toMatchObject({ indisponiveis: 1, conciliados: 0 })
    expect(r.pagamentos.find((x) => x.centavos === 5000)!.situacao).toBe('fatura-vinculada-indisponivel')
  })
})

describe('Financeiro mensal: alertas de integridade de cartão (Pacote 2A, Frente C) — informativos, nunca mudam os totais', () => {
  const alertasDe = async (periodo = MARCO) => {
    const r = (await obterFinanceiroMensal(opened.db, periodo)).integridadeCartao
    if (!r || r.estado !== 'ok') throw new Error('integridade de cartão indisponível')
    return Object.fromEntries(r.alertas.map((a) => [a.tipo, a]))
  }

  it('março: dupla contagem suspeita, pagamento sem fatura, correspondência ambígua e faturas sem pagamento vinculado — por contagem e valor agregado', async () => {
    await cenario()
    const a = await alertasDe()
    expect(a['possivel-dupla-contagem']).toMatchObject({ quantidade: 1 })
    expect(a['pagamento-sem-vinculo-confirmado']).toMatchObject({ quantidade: 1 })
    expect(a['correspondencia-ambigua']).toMatchObject({ quantidade: 1 })
    expect(a['fatura-sem-pagamento-vinculado']).toMatchObject({ quantidade: 3 })
    expect(a['vinculo-requer-revisao']).toBeUndefined()
  })

  it('mês sem nenhum dos casos não tem alerta (abril); a leitura nunca cria decisão', async () => {
    await cenario()
    expect(await alertasDe({ ano: 2026, mes: 4 })).toEqual({})
    expect(await opened.db.selectFrom('pagamento_fatura_vinculo').selectAll().execute()).toHaveLength(0)
  })

  it('os alertas NÃO alteram Entradas, Saídas, Resultado nem Despesas: totais idênticos com e sem decisões de conciliação', async () => {
    await cenario()
    const valores = async () => {
      const f = await obterFinanceiroMensal(opened.db, MARCO)
      return JSON.stringify({ fluxo: f.fluxo, despesas: f.despesasIdentificadas, receitas: f.receitasIdentificadas, categorias: f.despesasPorCategoria, outras: f.outrasMovimentacoes })
    }
    const antes = await valores()
    const r0 = await ler()
    const p50 = r0.pagamentos.find((p) => p.centavos === 5000)!
    const faturaC6 = r0.faturas.find((f) => f.emissor === 'c6' && f.comprasCentavos === 5000)!
    await vincularPagamentoCartao(opened.db, { pagamentoRef: p50.ref, decisao: 'vinculada', faturaRef: faturaC6.ref, impressao: p50.impressao, chaveSolicitacao: chave() })
    const p700 = r0.pagamentos.find((p) => p.centavos === 70000)!
    await vincularPagamentoCartao(opened.db, { pagamentoRef: p700.ref, decisao: 'fatura-nao-importada', faturaRef: null, impressao: p700.impressao, chaveSolicitacao: chave() })
    expect(await valores()).toBe(antes)
  })

  it('vincular resolve a ambiguidade e reduz os alertas; desfazer os restaura (reversível)', async () => {
    await cenario()
    const r0 = await ler()
    const p50 = r0.pagamentos.find((p) => p.centavos === 5000)!
    const f = r0.faturas.find((x) => x.emissor === 'c6' && x.comprasCentavos === 5000)!
    await vincularPagamentoCartao(opened.db, { pagamentoRef: p50.ref, decisao: 'vinculada', faturaRef: f.ref, impressao: p50.impressao, chaveSolicitacao: chave() })
    const depois = await alertasDe()
    expect(depois['correspondencia-ambigua']).toBeUndefined()
    expect(depois['fatura-sem-pagamento-vinculado']).toMatchObject({ quantidade: 2 })
    const p1 = (await ler()).pagamentos.find((p) => p.ref === p50.ref)!
    await desfazerVinculoPagamentoCartao(opened.db, { pagamentoRef: p50.ref, impressao: p1.impressao, chaveSolicitacao: chave() })
    const restaurado = await alertasDe()
    expect(restaurado['correspondencia-ambigua']).toMatchObject({ quantidade: 1 })
    expect(restaurado['fatura-sem-pagamento-vinculado']).toMatchObject({ quantidade: 3 })
  })

  it('vínculo que aponta para fatura indisponível vira alerta de revisão (nunca some)', async () => {
    await cenario()
    const r0 = await ler()
    const p50 = r0.pagamentos.find((p) => p.centavos === 5000)!
    const f = r0.faturas.find((x) => x.emissor === 'c6' && x.comprasCentavos === 5000)!
    await vincularPagamentoCartao(opened.db, { pagamentoRef: p50.ref, decisao: 'vinculada', faturaRef: f.ref, impressao: p50.impressao, chaveSolicitacao: chave() })
    await opened.db.updateTable('pagamento_fatura_vinculo').set({ fatura_documento_id: 'documento-fora-do-regime' }).execute()
    expect((await alertasDe())['vinculo-requer-revisao']).toMatchObject({ quantidade: 1 })
  })

  it('sem fatura com mês provado, a fatura não entra em nenhum mês (nunca atribuída por palpite)', async () => {
    await importarC6Extrato([saida('PGTO FAT CARTAO C6', 50)])
    senhaC6 = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-conciliacao-cartao-000')
    // compra DEPOIS do vencimento da aba: o ano não é derivável, logo não há mês provado e a fatura fica fora de qualquer mês
    await importarFaturaC6([{ ...LINHA_UNICA, dataCompra: '20/03/2026' }], '10 de Março')
    const a = await alertasDe()
    expect(a['fatura-sem-pagamento-vinculado']).toBeUndefined()
  })

  it('O vencimento derivado da aba + datas das compras prova o mês da fatura C6; a competência declarada pela pessoa continua prevalecendo', async () => {
    await importarC6Extrato([saida('PGTO FAT CARTAO C6', 60)]) // valor diferente da fatura: sem vínculo automático, o alerta continua observável
    senhaC6 = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-conciliacao-cartao-000')
    const bytes = await importarFaturaC6([LINHA_UNICA], '10 de Março') // compra 10/03/2026, vencimento 10/03 → 2026-03-10
    const derivada = await alertasDe()
    expect(derivada['fatura-sem-pagamento-vinculado']).toMatchObject({ quantidade: 1 })
    expect((await ler()).faturas.find((x) => x.emissor === 'c6')!.vencimento).toBe('2026-03-10')

    // a pessoa declara OUTRA competência (abril): ela manda, e a fatura sai de março
    const id = identificarDocumentoFisico(bytes).id
    await declararCompetenciaFaturaC6(opened.db, { documentos: [id], documentoEscolhidoId: id, ano: 2026, mes: 4 })
    expect((await ler()).faturas.find((x) => x.emissor === 'c6')!.vencimento).toBeNull()
    expect((await alertasDe())['fatura-sem-pagamento-vinculado']).toBeUndefined()
    expect((await alertasDe({ ano: 2026, mes: 4 }))['fatura-sem-pagamento-vinculado']).toMatchObject({ quantidade: 1 })
  })

  it('o DTO do Financeiro não carrega descrição, estabelecimento nem identificador de documento', async () => {
    await cenario()
    const json = JSON.stringify((await obterFinanceiroMensal(opened.db, MARCO)).integridadeCartao)
    const docs = (await opened.db.selectFrom('documento_fisico').select('id').execute()).map((d) => d.id)
    for (const id of docs) expect(json).not.toContain(id)
    for (const proibido of ['PGTO FAT', 'DEBITO DE CARTAO', 'COMPRA AVULSA', 'LOJA']) expect(json).not.toContain(proibido)
  })
})

describe('Pacote 2A, Frente D — integridade: reimportação idempotente e totais estáveis', () => {
  it('reapresentar os MESMOS documentos não duplica pagamentos, faturas nem alertas e preserva a decisão humana já tomada', async () => {
    senhaC6 = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-conciliacao-cartao-000')
    instalarCredencial('itau-fatura.dpapi', 'senha-teste-conciliacao-itau-000')
    const extrato = await importarC6Extrato([saida('PGTO FAT CARTAO C6', 50), saida('PGTO FAT CARTAO C6', 700, '12/03/2026'), saida('COMPRA AVULSA TESTE', 150.5, '11/03/2026')])
    const f1 = await importarFaturaC6([LINHA_UNICA], '10 de Março')
    const id1 = identificarDocumentoFisico(f1).id
    await declararCompetenciaFaturaC6(opened.db, { documentos: [id1], documentoEscolhidoId: id1, ano: 2026, mes: 3 })

    const r0 = await ler()
    const p50 = r0.pagamentos.find((p) => p.centavos === 5000)!
    const fat = r0.faturas.find((f) => f.comprasCentavos === 5000)!
    await vincularPagamentoCartao(opened.db, { pagamentoRef: p50.ref, decisao: 'vinculada', faturaRef: fat.ref, impressao: p50.impressao, chaveSolicitacao: chave() })
    const estado = async () => {
      const f = await obterFinanceiroMensal(opened.db, MARCO)
      return JSON.stringify({ fluxo: f.fluxo, despesas: f.despesasIdentificadas, integridade: f.integridadeCartao, conc: (await ler()).resumo })
    }
    const antes = await estado()
    const contagem = async () => (await opened.db.selectFrom('entidade_definitiva').select('id').execute()).length

    const n = await contagem()
    await proc()(extrato)
    await proc()(f1)
    expect(await contagem()).toBe(n) // nenhuma entidade nova
    expect(await opened.db.selectFrom('pagamento_fatura_vinculo').selectAll().execute()).toHaveLength(1) // a decisão continua única e ativa
    expect(await estado()).toBe(antes) // totais, alertas e conciliação idênticos
  })

  it('valores iguais NUNCA vinculam sozinhos: após reimportar, pagamento e fatura de mesmo valor continuam sem vínculo e sem decisão', async () => {
    senhaC6 = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-conciliacao-cartao-000')
    const extrato = await importarC6Extrato([saida('PGTO FAT CARTAO C6', 50)])
    const fat = await importarFaturaC6([LINHA_UNICA], '10 de Março')
    await proc()(extrato)
    await proc()(fat)
    expect(await opened.db.selectFrom('pagamento_fatura_vinculo').selectAll().execute()).toHaveLength(0)
    const r = await ler()
    expect(r.pagamentos[0]).toMatchObject({ decisao: null })
    expect(r.pagamentos[0]!.situacao).not.toBe('conciliado')
    expect(r.resumo.conciliados).toBe(0)
  })
})

describe('Saída reconhecida como pagamento pela fatura importada', () => {
  const tipos = async () => opened.sqlite
    .prepare("SELECT ed.valor_principal_centavos AS v, cf.tipo_economico AS t FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id LEFT JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id WHERE ip.tipo = 'lancamento-c6' ORDER BY ed.id")
    .all() as Array<{ v: number; t: string | null }>

  it('boleto que nomeia o emissor, valor exato e na data do vencimento: tipado quando a fatura chega; coincidência sem evidência de cartão continua despesa', async () => {
    await importarC6Extrato([saida('PAGAMENTO DE BOLETO BANCO C6 S.A.', 50), saida('PAGAMENTO DE BOLETO ESCOLA FICTICIA', 100.5)])
    expect((await tipos()).map((l) => l.t)).toEqual([null, null])
    senhaC6 = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-conciliacao-cartao-000')
    await importarFaturaC6([LINHA_UNICA], '10 de Março')
    await importarFaturaC6([{ ...LINHA_UNICA, descricao: 'LOJA B', valorReais: 100.5 }], '11 de Março')
    expect(await tipos()).toEqual([{ v: -5000, t: 'PagamentoFatura' }, { v: -10050, t: null }])
  })
})

