import { test, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { assegurarReferenciaIdentidade, avaliarIdentidadeConta } from '../../app/persistence/repositorio-identidade-conta.js'
import { registrarEscopoExtratoConta, listarEscoposExtratoConta, listarRendasRecebidasVigentes } from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { extrairEscopoContaCorrenteBtg } from '../../app/ingestion/btg/escopo-conta-corrente.js'
import { extrairRendaRecebidaContaCorrenteBtg } from '../../app/ingestion/btg/conta-corrente-renda.js'
import { payloadRegistroBtgRendaRecebida } from '../../app/persistence/mapeamento-payloads.js'
import { persistirCapacidade } from '../../app/persistence/repositorio-processamento.js'
import { construirBtgSintetico, CONTA_SINTETICA_A, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/** Prova de risco na fronteira de vigência/leitura, NÃO implementação de
 * rotação. O gate de autenticação do pipeline permanece intacto. Compara
 * o efeito de duas identidades válidas sobre os mesmos fatos sintéticos. */
test('duas chaves para a mesma conta e período: vigência BTG separa grupos e leitura soma a renda duas vezes', async () => {
  const pasta = mkdtempSync(path.join(tmpdir(), 'aureon-risco-rotacao-btg-'))
  const banco = openDatabase(path.join(pasta, 'teste.db'))
  const antiga = randomBytes(32), nova = randomBytes(32)
  try {
    const montar = (emissao: string) => construirBtgSintetico({
      incluirReceita: false, incluirContaCorrente: true,
      linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [{ data: '2026-05-05', descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 10 }]),
      capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: emissao }
    })
    const original = await montar('01/06/26 09:00'), reemitido = await montar('02/06/26 09:00')
    const escopoA = await extrairEscopoContaCorrenteBtg(original, antiga)
    const escopoB = await extrairEscopoContaCorrenteBtg(reemitido, nova)
    expect(escopoA.contaId === escopoB.contaId).toBe(false)
    const a = await extrairRendaRecebidaContaCorrenteBtg(original), b = await extrairRendaRecebidaContaCorrenteBtg(reemitido)
    expect(a.documentoFisicoId === b.documentoFisicoId).toBe(false)
    expect(JSON.stringify(a.registros.map(payloadRegistroBtgRendaRecebida)) === JSON.stringify(b.registros.map(payloadRegistroBtgRendaRecebida))).toBe(true)
    const gravar = (r: typeof a, escopo: typeof escopoA, alvo = banco) => persistirCapacidade(alvo.db, r.documentoFisicoId, 'btg', 'renda-recebida', r.registros.map(registro => ({ tipo: 'btg-renda-recebida-conta-corrente', provenancia: registro.provenancia, payload: payloadRegistroBtgRendaRecebida(registro), proposta: null })), undefined, async trx => { await registrarEscopoExtratoConta(trx, r.documentoFisicoId, escopo) })
    await assegurarReferenciaIdentidade(banco.db, antiga)
    await gravar(a, escopoA)
    const antes = await listarRendasRecebidasVigentes(banco.db)
    expect(antes.length).toBe(1)
    // O pipeline atual ainda bloquearia esta chave: nenhuma rotação ou
    // substituição de KCV foi feita. Exercita-se só o mecanismo que o plano
    // propõe manter inalterado depois de trocar a referência ativa.
    expect(await avaliarIdentidadeConta(banco.db, nova)).toBe('chave-incompativel')
    await gravar(b, escopoB)
    const depois = await listarRendasRecebidasVigentes(banco.db)
    expect((await listarEscoposExtratoConta(banco.db)).filter(e => e.estado === 'vigente').length).toBe(2)
    expect(depois.length).toBe(2)
    expect(depois.reduce((n, r) => n + r.valorCentavos, 0) === 2 * antes.reduce((n, r) => n + r.valorCentavos, 0)).toBe(true)
    expect(banco.sqlite.pragma('integrity_check', { simple: true }) === 'ok').toBe(true)
    // Controle: os mesmos documentos sob uma única identidade substituem a
    // emissão anterior normalmente, sem duplicação financeira.
    const controle = openDatabase(path.join(pasta, 'controle.db'))
    try {
      await assegurarReferenciaIdentidade(controle.db, antiga)
      await gravar(a, escopoA, controle)
      await gravar(b, await extrairEscopoContaCorrenteBtg(reemitido, antiga), controle)
      const rendasControle = await listarRendasRecebidasVigentes(controle.db)
      expect((await listarEscoposExtratoConta(controle.db)).filter(e => e.estado === 'vigente').length).toBe(1)
      expect(rendasControle.length).toBe(1)
      expect(rendasControle.reduce((n, r) => n + r.valorCentavos, 0) === antes.reduce((n, r) => n + r.valorCentavos, 0)).toBe(true)
    } finally { await closeDatabase(controle) }
  } finally { antiga.fill(0); nova.fill(0); await closeDatabase(banco) }
})
