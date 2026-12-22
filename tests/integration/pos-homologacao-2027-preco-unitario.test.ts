import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database'
import { converterParaEntidade, confirmarItem } from '../../app/persistence/repositorio-promocao'
import { persistirCapacidade } from '../../app/persistence/repositorio-processamento'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao'
import { listarPosicoesConfirmadas } from '../../app/persistence/repositorio-consulta'
import { VALIDADORES_ENTIDADE } from '../../app/persistence/validadores-entidade'
import { formatarPrecoUnitario, paraDinheiro, precoUnitarioParaPayload } from '../../app/domain/dinheiro'

/**
 *  (pós-homologação 2027): preço UNITÁRIO com meio centavo (ex.: 54,265) não pode bloquear a promoção da posição. TOTAIS continuam exigindo centavos exatos.
 * Preço representável: payload byte a byte igual ao de antes. Dado 100% sintético.
 */
describe('Conversão do preço unitário', () => {
  const posicao = (precoMedio: number | null, precoFechamento = 54.2) => ({ classeAtivo: 'Ações', codigoAtivo: 'ZTST3', nomeAtivo: 'ATIVO SINTETICO', quantidade: 14, precoFechamento, precoMedio, saldoBruto: 758.52 })

  it('meio centavo: a posição é convertida, o total continua exato e o preço fica na forma exata observada', () => {
    const r = converterParaEntidade('posicao-btg', posicao(54.265)) as { valorPrincipal: { centavos: number }; payload: Record<string, unknown> }
    expect(r.valorPrincipal.centavos).toBe(75852)
    expect(r.payload['precoMedioCentavos']).toBeNull()
    expect(r.payload['precoMedioExato']).toBe('54.265')
    expect(r.payload['precoFechamentoCentavos']).toBe(5420)
    expect('precoFechamentoExato' in r.payload).toBe(false)
    expect(VALIDADORES_ENTIDADE['posicao-btg']!(r.payload)).toBe(true)
  })

  it('preço representável: payload idêntico ao de antes da correção (chaves e valores)', () => {
    const r = converterParaEntidade('posicao-btg', posicao(54.27)) as { payload: Record<string, unknown> }
    expect(r.payload).toEqual({ classeAtivo: 'Ações', codigoAtivo: 'ZTST3', nomeAtivo: 'ATIVO SINTETICO', quantidade: 14, precoFechamentoCentavos: 5420, precoMedioCentavos: 5427 })
    expect(Object.keys((converterParaEntidade('posicao-btg', posicao(null)) as { payload: object }).payload)).toEqual(['classeAtivo', 'codigoAtivo', 'nomeAtivo', 'quantidade', 'precoFechamentoCentavos', 'precoMedioCentavos'])
  })

  it.each([[0.005, '0.005'], [1.995, '1.995'], [54.265, '54.265'], [0.0005, '0.0005']])('%s (casas extras): se não é representável, forma exata "%s" (nunca arredondada); se é, centavos como hoje', (v, exato) => {
    const p = precoUnitarioParaPayload(v)
    // 0,0005 e 1,995 arredondam em silêncio no `paraDinheiro` de hoje (tolerância): o payload deles NÃO muda — só o empate exato de meio centavo passa a ser aceito.
    if (p.exato !== null) { expect(p.centavos).toBeNull(); expect(p.exato).toBe(exato) } else expect(p.centavos).toBe(paraDinheiro(v).centavos)
  })

  it('preço inválido (não finito) continua recusado', () => {
    expect(() => precoUnitarioParaPayload(Number.NaN)).toThrow()
    expect(() => precoUnitarioParaPayload(Number.POSITIVE_INFINITY)).toThrow()
  })

  it('renda fixa (preço obrigatório), Ativos e Operações Finalizadas aceitam a forma exata', () => {
    const rf = converterParaEntidade('posicao-btg-renda-fixa', { classeAtivo: 'RF', nomeAtivo: 'T', codigoAtivo: 'T1', dataEmissao: '2026-01-01', dataVencimento: '2030-01-01', liquidez: 'D+0', diasCarenciaLiquidez: null, dataInicialLiquidez: null, taxa: '100%', quantidade: 3, preco: 54.265, saldoBruto: 162.8 }) as { payload: Record<string, unknown> }
    expect(rf.payload['precoCentavos']).toBeNull(); expect(rf.payload['precoExato']).toBe('54.265'); expect(VALIDADORES_ENTIDADE['posicao-btg-renda-fixa']!(rf.payload)).toBe(true)
    const at = converterParaEntidade('posicao-ativos', { ativo: 'X', quantidade: 2, precoMedio: 54.265, precoAquisicao: 10.01, operacao: null, corretora: null, opcao: null, valorInvestido: 20.01, precoAtual: 54.265, valorAtual: 40.03, ganho: 20.02, percentualGanho: 1, setor: 'S' }) as { payload: Record<string, unknown> }
    expect(at.payload['precoMedioExato']).toBe('54.265'); expect(at.payload['precoAquisicaoCentavos']).toBe(1001); expect(at.payload['precoAtualExato']).toBe('54.265'); expect(VALIDADORES_ENTIDADE['posicao-ativos']!(at.payload)).toBe(true)
  })

  it('validador: forma exata só vale com centavo nulo e texto decimal; obrigatório sem nenhuma das duas é inválido', () => {
    const base = { classeAtivo: 'Ações', codigoAtivo: 'Z', nomeAtivo: 'Z', quantidade: 1, precoMedioCentavos: null }
    expect(VALIDADORES_ENTIDADE['posicao-btg']!({ ...base, precoFechamentoCentavos: null })).toBe(false)
    expect(VALIDADORES_ENTIDADE['posicao-btg']!({ ...base, precoFechamentoCentavos: null, precoFechamentoExato: '1.005' })).toBe(true)
    expect(VALIDADORES_ENTIDADE['posicao-btg']!({ ...base, precoFechamentoCentavos: 100, precoFechamentoExato: '1.005' })).toBe(false)
    expect(VALIDADORES_ENTIDADE['posicao-btg']!({ ...base, precoFechamentoCentavos: null, precoFechamentoExato: '1e3' })).toBe(false)
    expect(formatarPrecoUnitario(5427, undefined)).toBe('54.27')
    expect(formatarPrecoUnitario(null, '54.265')).toBe('54.265')
    expect(formatarPrecoUnitario(null, undefined)).toBeNull()
  })
})

describe('De ponta a ponta (persistência → promoção → leitura)', () => {
  let dir: string; let aberto: OpenedDatabase
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-preco-')); aberto = openDatabase(path.join(dir, 'a.db')) })
  afterEach(async () => { await closeDatabase(aberto); try { rmSync(dir, { recursive: true, force: true }) } catch { /* limpeza do Windows */ } })

  it('a posição com preço de meio centavo é promovida, lida com a forma exata e o saldo entra exato; a representável sai como antes', async () => {
    const doc = 'a'.repeat(64)
    const mk = (cod: string, medio: number | null) => ({ documentoFisicoId: doc, classeAtivo: 'Ações', dataReferencia: '2027-01-31', codigoAtivo: cod, nomeAtivo: `ATIVO ${cod}`, quantidade: 14, precoFechamento: 54.2, precoMedio: medio, saldoBruto: 758.52 })
    const regs = [mk('ZAAF3', 54.265), mk('ZBBF3', 54.27)]
    await persistirCapacidade(aberto.db, doc, 'btg', 'posicao', regs.map((r) => ({ tipo: 'btg-posicao-acoes', provenancia: {}, payload: r, proposta: { tipo: 'posicao-btg', payload: r } })) as any)
    for (const item of await buscarItensPropostos(aberto.db)) { const c = await confirmarItem(aberto.db, item.itemPropostoId); expect(c.confirmado).toBe(true) }
    const lidas = await listarPosicoesConfirmadas(aberto.db, { ano: 2027, mes: 1 })
    const z = lidas.find((p: any) => p.codigoAtivo === 'ZAAF3') as any
    const b = lidas.find((p: any) => p.codigoAtivo === 'ZBBF3') as any
    expect(z.precoMedio).toBe('54.265'); expect(z.precoFechamento).toBe('54.20'); expect(z.saldoBruto ?? z.valor).toBeDefined()
    expect(b.precoMedio).toBe('54.27'); expect(b.precoFechamento).toBe('54.20')
    const valores = lidas.map((p: any) => String(p.saldoBruto ?? p.valor)); expect(new Set(valores).size).toBe(1) // os dois saldos iguais, exatos (758.52)
  })
})
