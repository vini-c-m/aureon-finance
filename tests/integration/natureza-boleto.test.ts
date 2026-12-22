import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { decidirNaturezaPagamento, desfazerNaturezaPagamento, obterNaturezasPagamento } from '../../app/application/natureza-pagamento.js'
import { obterResumoHome } from '../../app/application/home.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { corrigirClassificacao, obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { ehTipoEconomicoValido } from '../../app/domain/classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { hashConteudoBase, montarBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/** Boleto tipado só por regra de texto, sem evidência do emissor, não é presumido como cartão. Valores e nomes sintéticos. */
const MARCO = { ano: 2026, mes: 3 }
const PLANO = [{ categoria: 'Pagamentos e Transferências', subcategoria: 'Boletos' }, { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }]
let tempDir: string
let opened: OpenedDatabase

beforeEach(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-boleto-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  await importarTaxonomia(opened.db, PLANO)
  const { conteudo, resumo } = montarBaseConhecimento({
    despesas: { planoDeContas: PLANO, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], decisoesAprovadas: [{ chaves: ['pagamento de boleto outros bancos itau unibanco'], sentido: 'saida', categoria: 'Pagamentos e Transferências', subcategoria: 'Boletos', natureza: 'PagamentoFatura' }] },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
  })
  await instalarVersaoBase(opened.db, { versao: 1, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows pode manter o handle por instantes; pasta descartável.
    }
  }
})

const L = (data: string, descricao: string, detalhe: string, id: string, valor: string, direcao: string) => [data, descricao, detalhe, id, valor, direcao]
const BOLETO = L('10/03/2026', 'PAGAMENTO DE BOLETO OUTROS BANCOS', 'ITAU UNIBANCO HOLDING S.A.', '70001', '-500,00', 'Saída')
const CREDITO = L('10/03/2026', 'PIX RECEBIDO', 'PESSOA SINTETICA', '70002', '500,00', 'Entrada')
const importar = async (linhas: ReadonlyArray<ReadonlyArray<string>>) => criarProcessadorComPromocaoAutomatica(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
const abertos = async () => { const r = await obterNaturezasPagamento(opened.db); if (r.estado !== 'ok') throw new Error('leitura'); return r.abertos }
const fluxo = async () => { const f = (await obterFinanceiroMensal(opened.db, MARCO)).fluxo; return { entradas: f.entradasValor, saidas: f.saidasValor, resultado: f.resultadoValor } }
const classificacao = () => opened.sqlite.prepare(`SELECT cf.tipo_economico, cf.origem FROM classificacao_financeira cf JOIN entidade_definitiva ed ON ed.id = cf.entidade_definitiva_id WHERE ed.valor_principal_centavos = -50000`).get()

describe('Boleto sem evidência', () => {
  it('não entra como "Cartão sem detalhe" e os totais não mudam', async () => {
    await importar([BOLETO])
    const f = await obterFinanceiroMensal(opened.db, MARCO)
    expect(f.fluxo.saidasValor).toBe('0.00')
    expect(f.cartaoSemDetalhamento).toMatchObject({ quantidade: 0, valor: '0.00', aEsclarecer: { quantidade: 1, valor: '500.00' } })
    expect(await abertos()).toHaveLength(1)
  })

  it('a classificação gravada não muda ao abrir a pendência', async () => {
    await importar([BOLETO])
    expect(classificacao()).toMatchObject({ tipo_economico: 'PagamentoFatura', origem: 'regra' })
  })

  it('crédito de mesmo valor no dia é só informação: Entradas continuam contando', async () => {
    await importar([BOLETO, CREDITO])
    const [b] = await abertos()
    expect(b).toMatchObject({ creditoMesmoValorNoDia: true, decisao: null })
    expect((await obterFinanceiroMensal(opened.db, MARCO)).fluxo.entradasValor).toBe('500.00')
  })

  it('resposta "cartão": passa a "Cartão sem detalhe", sem mudar os totais', async () => {
    await importar([BOLETO, CREDITO])
    const antes = await fluxo()
    const [b] = await abertos()
    expect(await decidirNaturezaPagamento(opened.db, b!.pagamentoId, 'cartao')).toEqual({ aplicado: true })
    expect(await fluxo()).toEqual(antes)
    expect((await obterFinanceiroMensal(opened.db, MARCO)).cartaoSemDetalhamento).toMatchObject({ quantidade: 1, valor: '500.00', aEsclarecer: { quantidade: 0 } })
    expect(await abertos()).toHaveLength(0)
  })

  it('resposta "despesa": entra nas Saídas; desfazer devolve exatamente o estado anterior', async () => {
    await importar([BOLETO, CREDITO])
    const antes = await fluxo()
    const [b] = await abertos()
    await decidirNaturezaPagamento(opened.db, b!.pagamentoId, 'despesa')
    expect(await fluxo()).toMatchObject({ entradas: '500.00', saidas: '500.00', resultado: '0.00' })
    expect(classificacao()).toMatchObject({ tipo_economico: 'PagamentoFatura', origem: 'regra' })
    expect(await desfazerNaturezaPagamento(opened.db, b!.pagamentoId)).toEqual({ aplicado: true })
    expect(await fluxo()).toEqual(antes)
    expect(await abertos()).toHaveLength(1)
    expect((opened.sqlite.prepare("SELECT COUNT(*) c FROM pagamento_natureza_decisao WHERE estado = 'desfeita'").get() as { c: number }).c).toBe(1)
  })

  it('resposta "repasse": retira a Entrada espelhada, não mexe nas Saídas e é reversível', async () => {
    await importar([BOLETO, CREDITO])
    const antes = await fluxo()
    const [b] = await abertos()
    await decidirNaturezaPagamento(opened.db, b!.pagamentoId, 'repasse')
    expect(await fluxo()).toMatchObject({ entradas: '0.00', saidas: '0.00', resultado: '0.00' })
    expect((await obterFinanceiroMensal(opened.db, MARCO)).cartaoSemDetalhamento).toMatchObject({ quantidade: 0, aEsclarecer: { quantidade: 0 } })
    await desfazerNaturezaPagamento(opened.db, b!.pagamentoId)
    expect(await fluxo()).toEqual(antes)
  })

  it('repasse vale igual em Home, Movimentações e Financeiro', async () => {
    await importar([BOLETO, CREDITO])
    const [b] = await abertos()
    await decidirNaturezaPagamento(opened.db, b!.pagamentoId, 'repasse')
    const home = await obterResumoHome(opened.db)
    expect(home.entradasValor).toBe('0.00')
    expect(home.saidasValor).toBe('0.00')
    const mov = await listarTransacoesConfirmadas(opened.db)
    expect(mov.map((m) => m.fluxoFinanceiro)).toEqual([{ tipo: 'excluido', motivo: 'RepasseTerceiro' }, { tipo: 'excluido', motivo: 'RepasseTerceiro' }])
  })

  it('correção manual do tipo prevalece sobre a resposta, que fica no histórico', async () => {
    await importar([BOLETO, CREDITO])
    const [b] = await abertos()
    await decidirNaturezaPagamento(opened.db, b!.pagamentoId, 'repasse')
    const atual = await obterClassificacao(opened.db, b!.pagamentoId)
    expect((await corrigirClassificacao(opened.db, b!.pagamentoId, atual.versao, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })).sucesso).toBe(true)
    expect(await fluxo()).toMatchObject({ entradas: '500.00', saidas: '500.00' })
    expect((opened.sqlite.prepare("SELECT COUNT(*) c FROM pagamento_natureza_decisao WHERE estado = 'ativa'").get() as { c: number }).c).toBe(0)
  })

  it('o tipo de leitura "repasse" nunca é aceito como valor gravado', () => {
    expect(ehTipoEconomicoValido('RepasseTerceiro')).toBe(false)
  })

  it('"repasse" é recusado sem crédito único de mesmo valor no dia', async () => {
    await importar([BOLETO])
    const [b] = await abertos()
    expect(await decidirNaturezaPagamento(opened.db, b!.pagamentoId, 'repasse')).toEqual({ aplicado: false })
    await importar([L('11/03/2026', 'PIX RECEBIDO', 'TERCEIRO', '70003', '500,00', 'Entrada')])
    expect((await abertos())[0]!.creditoMesmoValorNoDia).toBe(false)
  })

  it('dois créditos iguais no dia: não há par único', async () => {
    await importar([BOLETO, CREDITO, L('10/03/2026', 'PIX RECEBIDO', 'OUTRA PESSOA', '70004', '500,00', 'Entrada')])
    expect((await abertos())[0]!.creditoMesmoValorNoDia).toBe(false)
  })

  it('não decide duas vezes nem aceita lançamento que não está a esclarecer', async () => {
    await importar([BOLETO])
    const [b] = await abertos()
    await decidirNaturezaPagamento(opened.db, b!.pagamentoId, 'cartao')
    expect(await decidirNaturezaPagamento(opened.db, b!.pagamentoId, 'despesa')).toEqual({ aplicado: false })
    expect(await decidirNaturezaPagamento(opened.db, 999999, 'cartao')).toEqual({ aplicado: false })
  })

  it('reimportar o mesmo extrato não duplica a pendência', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, BOLETO])
    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(bytes)
    await proc(new Uint8Array(Buffer.concat([Buffer.from(bytes), Buffer.from([0])])))
    expect(await abertos()).toHaveLength(1)
  })
})
