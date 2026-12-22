import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { listarTransacoesConfirmadas, obterDadosAprendizadoTransacoes } from '../../app/persistence/repositorio-consulta.js'
import { buscarEquivalentesParaLote } from '../../app/application/classificacao-lote.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 *  (pós-homologação 2027): a oferta de aplicar a outras movimentações usa a MESMA chave do aprendizado (descrição + complemento, mesmo sentido) e não é feita para
 * texto genérico ou transferência sem contraparte identificável. Antes comparava só a descrição ("PIX ENVIADO" casava com centenas de contrapartes diferentes).
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => { tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-lote-d11-')); opened = openDatabase(path.join(tempDir, 'aureon.db')) })
afterEach(async () => { await closeDatabase(opened); if (existsSync(tempDir)) { try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* limpeza do Windows */ } } })

const linha = (descricao: string, detalhe: string, valor = '-50,00', tipo = 'Saída') => ['02/03/2026', descricao, detalhe, String(Math.floor(Math.random() * 1e6)), valor, tipo] as const
async function semear(linhas: ReadonlyArray<readonly [string, string, string, string, string, string]>) {
  await criarProcessadorComPersistencia(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
  await promoverItensElegiveis(opened.db)
  return listarTransacoesConfirmadas(opened.db)
}

describe('Oferta de lote pela chave do aprendizado', () => {
  it('PIX/TED genérico (sem contraparte identificável): nenhuma oferta', async () => {
    const t = await semear([linha('PIX ENVIADO', ''), linha('PIX ENVIADO', ''), linha('PIX ENVIADO', ''), linha('TED ENVIADA', '')])
    const alvo = t.find((x) => x.descricao.toUpperCase().includes('PIX ENVIADO'))!
    expect((await buscarEquivalentesParaLote(opened.db, alvo.id)).quantidade).toBe(0)
  })

  it('PIX com contraparte completa: oferta só para a MESMA contraparte', async () => {
    const t = await semear([linha('PIX ENVIADO', 'MARIA SOUZA'), linha('PIX ENVIADO', 'MARIA SOUZA'), linha('PIX ENVIADO', 'JOSE LIMA'), linha('PIX ENVIADO', 'MARIA SOUZA')])
    const dados = await obterDadosAprendizadoTransacoes(opened.db, t.map((x) => x.id))
    const maria = t.filter((x) => `${dados.get(x.id)?.descricao} ${dados.get(x.id)?.complemento ?? ''}`.toUpperCase().includes('MARIA'))
    expect(maria.length).toBeGreaterThanOrEqual(3)
    const busca = await buscarEquivalentesParaLote(opened.db, maria[0]!.id)
    expect(busca.quantidade).toBe(2)
    for (const id of busca.ids) expect(maria.map((m) => m.id)).toContain(id)
  })

  it('compra com nome próprio (TRAMA/POMAR): a oferta continua, igual a antes', async () => {
    const t = await semear([linha('TRAMA CONFECCOES', ''), linha('TRAMA CONFECCOES', ''), linha('TRAMA CONFECCOES', ''), linha('POMAR FRUTAS', '')])
    const alvo = t.find((x) => x.descricao.includes('TRAMA'))!
    expect((await buscarEquivalentesParaLote(opened.db, alvo.id)).quantidade).toBe(2)
  })
})
