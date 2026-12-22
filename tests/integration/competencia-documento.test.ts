import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { contarComprasDasFaturas, obterCompetenciasDosDocumentos } from '../../app/persistence/repositorio-competencia-documento.js'

/**
 * Competência do documento e contagem de compras, DERIVADAS (leitura) em banco descartável com linhas sintéticas: declarada > vencimento
 * (escopo da fatura) > data-base única > mês único dos movimentos; nunca o intervalo das datas de compra. Compras pela natureza lida do documento.
 */
let dir: string
let opened: OpenedDatabase
let seq = 0
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-competencia-')); opened = openDatabase(path.join(dir, 'aureon.db')) })
afterEach(async () => { await closeDatabase(opened); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* descartável */ } })

const agora = '2026-04-20T00:00:00.000Z'
function documento(id: string, formato: string, registros: Array<{ tipo: string; payload: object; entidade?: { tipo: 'transacao' | 'posicao-observada'; ano: number | null; mes: number | null } }>) {
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(id, agora, `${id}.x`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, ?, 'transacoes', 1, ?)").run(id, formato, agora).lastInsertRowid)
  for (const r of registros) {
    const reg = Number(opened.sqlite.prepare('INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, ?, ?, ?, ?, ?)').run(proc, r.tipo, ++seq, '{}', JSON.stringify(r.payload), agora).lastInsertRowid)
    if (!r.entidade) continue
    const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'x', '{}', ?)").run(reg, agora).lastInsertRowid)
    opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, ?, -100, '{}', ?, ?, ?)").run(item, r.entidade.tipo, agora, r.entidade.ano, r.entidade.mes)
  }
}
const mov = (ano: number, mes: number) => ({ tipo: 'x', payload: {}, entidade: { tipo: 'transacao' as const, ano, mes } })

describe('competência do documento', () => {
  it('declarada vence; vencimento da fatura vence as datas de compra; mês único dos movimentos; data-base única; intervalo largo sem competência', async () => {
    documento('declarado', 'x', [mov(2026, 1), mov(2026, 2)])
    opened.sqlite.prepare('INSERT INTO competencia_declarada (documento_fisico_id, ano, mes, versao, atualizado_em) VALUES (?, 2026, 3, 1, ?)').run('declarado', agora)
    // fatura C6 com parcelas antigas (compras de jan a abr), vencimento em abril
    documento('c6', 'c6-fatura', [mov(2026, 1), mov(2026, 3), mov(2026, 4)])
    opened.sqlite.prepare("INSERT INTO fatura_escopo (documento_fisico_id, instituicao, contrato_versao, estado, identidade_evidencia, cartoes_json, periodo_evidencia, periodo_tipo, periodo_referencia, itens_quantidade, itens_total_centavos, criado_em, atualizado_em) VALUES ('c6', 'c6', 1, 'indeterminado', 'ausente', '[]', 'explicita', 'vencimento', '2026-04-15', 3, 300, ?, ?)").run(agora, agora)
    documento('extrato-um-mes', 'x', [mov(2026, 2), mov(2026, 2)])
    documento('extrato-dois-meses', 'x', [mov(2026, 2), mov(2026, 3)])
    documento('posicoes', 'x', [{ tipo: 'x', payload: {}, entidade: { tipo: 'posicao-observada', ano: 2026, mes: 3 } }, { tipo: 'x', payload: {}, entidade: { tipo: 'posicao-observada', ano: 2026, mes: 3 } }])
    documento('posicoes-sem-mes', 'x', [{ tipo: 'x', payload: {}, entidade: { tipo: 'posicao-observada', ano: null, mes: null } }])
    const c = await obterCompetenciasDosDocumentos(opened.db, ['declarado', 'c6', 'extrato-um-mes', 'extrato-dois-meses', 'posicoes', 'posicoes-sem-mes'])
    expect(c.get('declarado')).toEqual({ periodo: { ano: 2026, mes: 3 }, base: 'declarada', vencimento: null })
    expect(c.get('c6')).toEqual({ periodo: { ano: 2026, mes: 4 }, base: 'vencimento', vencimento: '2026-04-15' })
    expect(c.get('extrato-um-mes')).toEqual({ periodo: { ano: 2026, mes: 2 }, base: 'movimentos', vencimento: null })
    expect(c.get('posicoes')).toEqual({ periodo: { ano: 2026, mes: 3 }, base: 'data-base', vencimento: null })
    expect(c.has('extrato-dois-meses')).toBe(false) // nunca escolhe um mês por suposição
    expect(c.has('posicoes-sem-mes')).toBe(false)
  })
})

describe('compras × créditos da fatura', () => {
  it('Santander pela natureza (só "compra"; pagamento/encargo/tarifa/saque fora); C6 pelo sinal; Itaú pelo valor', async () => {
    documento('sant', 'santander-fatura', [
      ...['compra', 'compra', 'compra', 'pagamento', 'encargo', 'tarifa', 'saque', 'credito-nao-classificado'].map((natureza) => ({ tipo: 'santander-fatura-lancamento', payload: { natureza } }))
    ])
    documento('c6', 'c6-fatura', [{ tipo: 'c6-fatura', payload: { sinalValor: 'Positivo' } }, { tipo: 'c6-fatura', payload: { sinalValor: 'Positivo' } }, { tipo: 'c6-fatura', payload: { sinalValor: 'Negativo' } }])
    documento('itau', 'itau-fatura', [{ tipo: 'itau-fatura-corrente', payload: { valorReais: 10 } }, { tipo: 'itau-fatura-corrente', payload: { valorReais: -5 } }, { tipo: 'itau-fatura-parcela-futura', payload: { valorReais: 99 } }])
    const r = await contarComprasDasFaturas(opened.db, ['sant', 'c6', 'itau'])
    expect(r.get('sant')).toEqual({ compras: 3, creditos: 1 })
    expect(r.get('c6')).toEqual({ compras: 2, creditos: 1 })
    expect(r.get('itau')).toEqual({ compras: 1, creditos: 1 }) // parcela futura não é compra desta fatura
  })
})
