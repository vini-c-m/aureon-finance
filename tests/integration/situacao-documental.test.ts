import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { informarMesFaturaItau, obterPendenciasFaturasItau } from '../../app/application/faturas-itau-pendencias.js'
import { obterSituacaoDocumental } from '../../app/application/situacao-documental.js'
import { obterAtivosSemTitular } from '../../app/application/identificacao-automatica-ativos.js'
import { decidirExtratoSobreposto } from '../../app/application/extratos-sobrepostos.js'
import { registrarDesfechoImportacao } from '../../app/application/documento-recusado.js'
import { declararCompetencia } from '../../app/persistence/repositorio-competencia.js'
import { listarSobreposicoesAbertas } from '../../app/persistence/repositorio-sobreposicao-extrato.js'
import { possivelMesmaFaturaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { faturaItauPdf } from './helpers-escopo-fatura.js'

/** F5. Tudo sintético, banco descartável. */
const MARCO = { ano: 2026, mes: 3 }
const ABRIL = { ano: 2026, mes: 4 }
const REGIME = { filtroVigenciaItau: true, atribuirCompetenciaItau: true }
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-situacao-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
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

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
const L = (data: string, descricao: string, id: string, valor: string) => [data, 'Compra com Cartão', descricao, id, valor, 'Saída']
const COMPRA_FORA = [{ data: '07/02', estabelecimento: 'LOJA FORA', valor: '77,00' }]
const semVencimento = () => faturaItauPdf({ semVencimento: true, cartao: '1234.XXXX.XXXX.9999', compras: COMPRA_FORA })
const saidas = async (p: { ano: number; mes: number }) => (await obterFinanceiroMensal(opened.db, p, REGIME)).fluxo.saidasValor
const soFora = async () => { const r = await obterPendenciasFaturasItau(opened.db, false, false); if (r.estado !== 'ok') throw new Error('leitura'); return r.semResolucao }

describe('Mês completo por competência', () => {
  it('extrato com dia divergente afeta só o mês do dia divergente', async () => {
    const p = proc()
    await p(await construirBancoASintetico([L('02/03/2026', 'A', '1', '-10,00'), L('04/03/2026', 'B', '2', '-20,00'), L('10/04/2026', 'C', '3', '-30,00')]), 'a.xlsx')
    await p(await construirBancoASintetico([L('02/03/2026', 'A', '1', '-10,00'), L('04/03/2026', 'B', '2', '-20,00'), L('04/03/2026', 'X', '9', '-5,00'), L('10/04/2026', 'C', '3', '-30,00')]), 'b.xlsx')
    expect((await obterSituacaoDocumental(opened.db, MARCO)).doMes.map((o) => o.rotulo)).toContain('extrato com linhas fora dos totais')
    expect((await obterSituacaoDocumental(opened.db, ABRIL)).doMes).toEqual([])
    const [s] = await listarSobreposicoesAbertas(opened.db)
    await decidirExtratoSobreposto(opened.db, s!.id, 'manter')
    expect((await obterSituacaoDocumental(opened.db, MARCO)).doMes).toEqual([])
  })

  it('documento recusado (mês desconhecido) gera alerta geral e não rebaixa o mês', async () => {
    const p = proc()
    await p(await construirBancoASintetico([L('02/03/2026', 'A', '1', '-10,00')]), 'a.xlsx')
    expect(await obterSituacaoDocumental(opened.db, MARCO)).toEqual({ doMes: [], semMes: [] })
    await registrarDesfechoImportacao(opened.db, { documentoFisicoId: 'a'.repeat(64), nomeArquivo: 'x.pdf', resultado: { reconhecido: false, mensagem: 'Falha sintética' } })
    expect(await obterSituacaoDocumental(opened.db, MARCO)).toEqual({ doMes: [], semMes: [{ motivo: 'documento-recusado', rotulo: '1 documento recusado aguarda atenção' }] })
  })
})

describe('Fatura Itaú sem vencimento', () => {
  it('fica fora dos totais, com alerta geral e caminho para informar o mês', async () => {
    await proc()(semVencimento(), 'i.pdf')
    const [d] = await soFora()
    expect(d).toMatchObject({ motivo: 'periodo-ausente' })
    expect(d!.documentoRef).toMatch(/^d[a-f0-9]{24}$/)
    expect((await obterSituacaoDocumental(opened.db, MARCO)).semMes.map((o) => o.motivo)).toContain('fatura-itau-sem-mes')
    expect(await saidas(MARCO)).toBe('0.00')
  })

  it('informar o mês leva as compras para aquele mês, uma vez só', async () => {
    await proc()(semVencimento(), 'i.pdf')
    const [d] = await soFora()
    expect(await informarMesFaturaItau(opened.db, d!.documentoRef!, MARCO)).toEqual({ aplicado: true })
    expect(await saidas(MARCO)).toBe('77.00')
    expect(await saidas(ABRIL)).toBe('0.00')
    expect((await soFora())[0]!.mesInformado).toEqual(MARCO)
    expect((await obterSituacaoDocumental(opened.db, MARCO)).semMes).toEqual([])
  })

  it('não soma se as mesmas compras já estão em fatura vigente daquele mês', async () => {
    const p = proc()
    await p(faturaItauPdf({ compras: COMPRA_FORA }), 'ok.pdf')
    await p(faturaItauPdf({ semVencimento: true, compras: COMPRA_FORA }), 'sem.pdf')
    const fora = (await soFora()).find((x) => x.documentoRef)!
    expect(await informarMesFaturaItau(opened.db, fora.documentoRef!, MARCO)).toEqual({ aplicado: false, motivo: 'possivel-mesma-fatura' })
    expect(await saidas(MARCO)).toBe('77.00')
  })

  it('Sugere o mês que falta entre as faturas vizinhas do mesmo cartão, sem gravar nada', async () => {
    const p = proc()
    const cartao = '1234.XXXX.XXXX.9999'
    await p(faturaItauPdf({ cartao, vencimento: '10/01/2026', emissao: '01/01/2026', compras: [{ data: '07/12', estabelecimento: 'LOJA JAN', valor: '11,00' }] }), 'jan.pdf')
    await p(faturaItauPdf({ semVencimento: true, cartao, emissao: '01/02/2026', compras: COMPRA_FORA }), 'sem.pdf')
    expect((await soFora()).find((x) => x.documentoRef)!.mesSugerido).toBeUndefined() // um vizinho só não basta
    await p(faturaItauPdf({ cartao, vencimento: '10/03/2026', compras: [{ data: '07/02', estabelecimento: 'LOJA MAR', valor: '22,00' }] }), 'mar.pdf')
    expect((await soFora()).find((x) => x.documentoRef)!.mesSugerido).toEqual({ ano: 2026, mes: 2 })
    expect(await saidas({ ano: 2026, mes: 2 })).toBe('0.00') // sugestão não conta
  })

  it('documento com vencimento lido não aceita mês informado', async () => {
    await proc()(faturaItauPdf({ ruido: ['Vencimento: 10/04/2026'] }), 'i.pdf')
    const [d] = await soFora()
    expect(d!.documentoRef).toBeUndefined()
    expect(await informarMesFaturaItau(opened.db, 'd' + 'a'.repeat(24), MARCO)).toEqual({ aplicado: false, motivo: 'nao-elegivel' })
  })
})

describe('Carteira com mês e sem titular', () => {
  it('vira pendência e impede "completo" só no mês dela', async () => {
    const p = proc()
    await p(construirAtivosSintetico(), 'Ativos Fulano 28-02.xls')
    const id = (opened.sqlite.prepare('SELECT id FROM documento_fisico').get() as { id: string }).id
    expect(await obterAtivosSemTitular(opened.db)).toEqual({ estado: 'ok', documentos: [] })
    await declararCompetencia(opened.db, id, 0, { ano: 2026, mes: 2 })
    const r = await obterAtivosSemTitular(opened.db)
    expect(r).toMatchObject({ estado: 'ok', documentos: [{ documentoFisicoId: id, mes: { ano: 2026, mes: 2 } }] })
    expect((await obterSituacaoDocumental(opened.db, { ano: 2026, mes: 2 })).doMes.map((o) => o.motivo)).toEqual(['carteira-sem-titular'])
    expect((await obterSituacaoDocumental(opened.db, MARCO)).doMes).toEqual([])
  })
})

describe('Fatura Itaú sem vencimento × outra do mesmo mês', () => {
  const C = (data: string, estabelecimento: string, valor: string) => ({ data, estabelecimento, valor })
  const REF = [C('10/02', 'LOJA AZULAO', '19,90'), C('11/02', 'LOJA VERDINHA', '450,10'), C('12/02', 'BANCA CENTRAL', '7,77')]
  const CARTAO_B = '4222.XXXX.XXXX.2222'
  const REFERENCIA = 477.77
  const informar = async () => informarMesFaturaItau(opened.db, (await soFora()).find((x) => x.documentoRef)!.documentoRef!, MARCO)

  it('um valor igual ao de outra fatura não bloqueia: a fatura legítima entra inteira', async () => {
    const p = proc()
    await p(faturaItauPdf({ compras: REF }), 'ok.pdf')
    await p(faturaItauPdf({ semVencimento: true, cartao: CARTAO_B, compras: [C('15/02', 'OUTRA COISA', '19,90'), C('16/02', 'OFICINA', '880,00'), C('17/02', 'MOVEIS', '1.234,00')] }), 'sem.pdf')
    expect(await informar()).toEqual({ aplicado: true })
    expect(await saidas(MARCO)).toBe((REFERENCIA + 2133.9).toFixed(2))
  })

  it('uma compra igual entre cartões diferentes também não basta; a maioria igual, sim', async () => {
    const p = proc()
    await p(faturaItauPdf({ compras: REF }), 'ok.pdf')
    await p(faturaItauPdf({ semVencimento: true, cartao: CARTAO_B, compras: [REF[0]!, C('16/02', 'OFICINA', '880,00'), C('17/02', 'MOVEIS', '1.234,00')] }), 'uma.pdf')
    expect(await informar()).toEqual({ aplicado: true })
  })

  it('repetida, parcial e corrigida seguem protegidas, com o mesmo cartão ou com outro', async () => {
    const casos = [
      { cartao: CARTAO_B, compras: REF },
      { cartao: CARTAO_B, compras: REF.slice(0, 2) },
      { compras: REF.slice(0, 1) },
      { compras: [...REF.slice(0, 1), C('20/02', 'CORRIGIDA UM', '1,00'), C('21/02', 'CORRIGIDA DOIS', '2,00'), C('22/02', 'CORRIGIDA TRES', '3,00')] }
    ]
    await proc()(faturaItauPdf({ compras: REF }), 'ok.pdf')
    for (const [i, c] of casos.entries()) {
      await proc()(faturaItauPdf({ semVencimento: true, ...c }), `r${i}.pdf`)
      for (const d of (await soFora()).filter((x) => x.documentoRef)) expect(await informarMesFaturaItau(opened.db, d.documentoRef!, MARCO)).toEqual({ aplicado: false, motivo: 'possivel-mesma-fatura' })
    }
    expect(await saidas(MARCO)).toBe(REFERENCIA.toFixed(2))
  })

  it('a versão com vencimento que chega depois prevalece: a informada sai e nada soma duas vezes', async () => {
    const p = proc()
    await p(faturaItauPdf({ semVencimento: true, compras: REF }), 'sem.pdf')
    expect(await informar()).toEqual({ aplicado: true })
    expect(await saidas(MARCO)).toBe(REFERENCIA.toFixed(2))
    await p(faturaItauPdf({ compras: REF }), 'com.pdf')
    expect(await saidas(MARCO)).toBe(REFERENCIA.toFixed(2))
  })

  it('compras iguais legítimas contam por quantidade', () => {
    expect(possivelMesmaFaturaItau(['a', 'a', 'b', 'c'], ['a', 'x', 'y', 'z'], false)).toBe(false)
    expect(possivelMesmaFaturaItau(['a', 'a', 'b', 'c'], ['a', 'a', 'y', 'z'], false)).toBe(true)
    expect(possivelMesmaFaturaItau([], ['a'], true)).toBe(false)
  })
})
