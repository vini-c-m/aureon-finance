import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { corrigirClassificacaoIpc, obterClassificacaoIpc } from '../../app/application/classificacao.js'
import { corrigirAtribuicaoCartaoSantanderHistorica } from '../../app/application/correcao-cartao-santander-historico.js'
import {
  aceitarCartoesSantanderIpc,
  decidirLinhaSantanderIpc,
  incorporarRevisaoSantanderIpc,
  obterRevisaoSantanderIpc
} from '../../app/application/revisao-santander-ipc.js'
import { emularEstadoAntigoDoCartao as emularEstadoAntigo, retratoDasTabelas as retratoFora } from './cartao-legado'
import { CARTAO_A, CARTAO_B, construirFaturaSantanderRevisao, type OpcoesFaturaSinteticaRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/**
 * Correção auditada e estreita do cartão de lançamentos Santander já gravados com a atribuição por coluna (bancos descartáveis, documento sintético).
 * O estado "antigo" é emulado reescrevendo o que a versão anterior gravava: o cartão/titular por coluna e nenhuma evidência de subtotal.
 */
let dir: string
const abertos: OpenedDatabase[] = []
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-correcao-cartao-')) })
afterEach(async () => {
  for (const o of abertos.splice(0)) await closeDatabase(o)
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ }
})

const F = { valorLojaDois: '250,00' } as const
const chave = (() => { let n = 0; return () => `chave-c-${++n}-${Math.random().toString(36).slice(2)}` })()
const conta = (o: OpenedDatabase, t: string) => o.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).pluck().get() as number

async function banco(nome = 'a'): Promise<OpenedDatabase> {
  const o = openDatabase(path.join(dir, `${nome}.db`))
  abertos.push(o)
  await garantirTaxonomiaPadrao(o.db)
  return o
}
const proc = (o: OpenedDatabase) => criarProcessadorComPromocaoAutomatica(o.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })

async function importar(o: OpenedDatabase, opcoes: OpcoesFaturaSinteticaRevisao, nome = 'f.pdf') {
  const bytes = construirFaturaSantanderRevisao(opcoes)
  const r = await proc(o)(bytes, nome)
  if (!r.reconhecido || r.modelo !== 'fatura-santander' || !r.documentoFisicoId) throw new Error('fatura sintética deveria ser reconhecida')
  return { bytes, documentoFisicoId: r.documentoFisicoId, resultado: r }
}

const cartaoDe = (o: OpenedDatabase, tabela: 'item_proposto' | 'entidade_definitiva', descricao: string) =>
  o.sqlite.prepare(`SELECT json_extract(payload_json,'$.cartaoObservado') FROM ${tabela} WHERE json_extract(payload_json, '$.descricao') = ?`).pluck().get(descricao) as string

const ESCRITAS = ['item_proposto', 'entidade_definitiva', 'santander_cartao_correcao']

describe('correção histórica do cartão de lançamentos Santander (prova pelo VALOR TOTAL)', () => {
  it('prévia não grava; aplicar corrige SÓ cartão/titular no item e na entidade, registra a evidência e preserva classificação, decisão manual e todo o resto', async () => {
    const o = await banco()
    const { bytes, documentoFisicoId } = await importar(o, F)
    expect(emularEstadoAntigo(o)).toBe(1) // só a LOJA TRES (coluna direita) tinha o cartão errado
    expect(cartaoDe(o, 'item_proposto', 'LOJA TRES')).toBe(CARTAO_A)
    // Decisão manual sobre uma entidade da fatura (a mesma entidade que será corrigida): precisa sobreviver.
    const tres = o.sqlite.prepare("SELECT id FROM entidade_definitiva WHERE json_extract(payload_json,'$.descricao') = 'LOJA TRES'").pluck().get() as number
    const cl = await obterClassificacaoIpc(o.db, tres)
    expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: tres, versaoEsperada: cl.versao, tipoEconomico: { acao: 'definir', valor: 'CompraTerceiros' }, terceiro: { acao: 'definir', valor: 'João' } } as never)).toMatchObject({ sucesso: true })
    const valoresAntes = o.sqlite.prepare('SELECT id, valor_principal_centavos, periodo_ano, periodo_mes, tipo FROM entidade_definitiva ORDER BY id').all()
    const antes = retratoFora(o)

    const lerBytes = (id: string) => (id === documentoFisicoId ? bytes : null)
    const previa = await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes })
    expect(previa).toMatchObject({ aplicada: false, documentosAvaliados: 1, itensPreservadosPorDivergenciaDeOrigem: 0 })
    expect(previa.itens).toHaveLength(1)
    expect(previa.itens[0]).toMatchObject({ cartaoAntes: CARTAO_A, cartaoDepois: CARTAO_B })
    expect(retratoFora(o)).toEqual(antes) // prévia: nada gravado

    const feito = await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes, aplicar: true, agora: () => new Date('2026-10-22T12:00:00Z') })
    expect(feito.aplicada).toBe(true)
    expect(feito.itens).toHaveLength(1)
    expect(cartaoDe(o, 'item_proposto', 'LOJA TRES')).toBe(CARTAO_B)
    expect(cartaoDe(o, 'entidade_definitiva', 'LOJA TRES')).toBe(CARTAO_B)
    expect(cartaoDe(o, 'item_proposto', 'LOJA UM')).toBe(CARTAO_A) // o que já estava certo não é tocado
    // O titular acompanha o cartão (o que o cabeçalho do cartão impresso diz), e só ele.
    expect(o.sqlite.prepare("SELECT json_extract(payload_json,'$.titularObservado') FROM entidade_definitiva WHERE json_extract(payload_json,'$.descricao') = 'LOJA TRES'").pluck().get()).toBe('PESSOA B')
    // Auditoria: antes, depois, evidência, data.
    expect(o.sqlite.prepare('SELECT cartao_antes, cartao_depois, titular_antes, titular_depois, evidencia, corrigido_em FROM santander_cartao_correcao').all()).toEqual([
      { cartao_antes: CARTAO_A, cartao_depois: CARTAO_B, titular_antes: 'pessoa a', titular_depois: 'PESSOA B', evidencia: 'valor-total-do-cartao', corrigido_em: '2026-10-22T12:00:00.000Z' }
    ])
    // Só o cartão/titular mudou nas duas tabelas; nenhuma outra tabela (classificação, decisões, aprendizado, competência…) foi tocada.
    const depois = retratoFora(o)
    for (const t of Object.keys(antes)) if (!ESCRITAS.includes(t)) expect(depois[t], `tabela ${t} não pode mudar`).toBe(antes[t])
    expect(o.sqlite.prepare('SELECT id, valor_principal_centavos, periodo_ano, periodo_mes, tipo FROM entidade_definitiva ORDER BY id').all()).toEqual(valoresAntes)
    expect(await obterClassificacaoIpc(o.db, tres)).toMatchObject({ tipoEconomico: 'CompraTerceiros', terceiro: 'João', origem: 'manual' })
    expect(conta(o, 'item_proposto')).toBe(3)
    expect(conta(o, 'entidade_definitiva')).toBe(3)
  })

  it('idempotente: aplicar de novo não encontra nada, não duplica auditoria e não muda mais nada', async () => {
    const o = await banco()
    const { bytes, documentoFisicoId } = await importar(o, F)
    emularEstadoAntigo(o)
    const lerBytes = (id: string) => (id === documentoFisicoId ? bytes : null)
    await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes, aplicar: true })
    const uma = retratoFora(o)
    const segunda = await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes, aplicar: true })
    expect(segunda.itens).toHaveLength(0)
    expect(segunda.documentosSemCorrecao).toEqual([{ documentoFisicoId, motivo: 'sem-prova' }])
    expect(retratoFora(o)).toEqual(uma)
    expect(conta(o, 'santander_cartao_correcao')).toBe(1)
  })

  it('banco que já nasce com a atribuição provada não tem nada a corrigir', async () => {
    const o = await banco()
    const { bytes, documentoFisicoId } = await importar(o, F)
    const r = await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes: () => bytes, aplicar: true })
    expect(r.itens).toHaveLength(0)
    expect(r.documentosSemCorrecao).toEqual([{ documentoFisicoId, motivo: 'sem-prova' }])
    expect(conta(o, 'santander_cartao_correcao')).toBe(0)
  })

  it('item cujo cartão NÃO é o que a coluna atribuía (outra origem) é preservado, nunca sobrescrito', async () => {
    const o = await banco()
    const { bytes } = await importar(o, F)
    emularEstadoAntigo(o)
    const OUTRO = '9999 XXXX XXXX 9999'
    o.sqlite.prepare("UPDATE item_proposto SET payload_json = json_set(payload_json, '$.cartaoObservado', ?) WHERE json_extract(payload_json,'$.descricao') = 'LOJA TRES'").run(OUTRO)
    o.sqlite.prepare("UPDATE entidade_definitiva SET payload_json = json_set(payload_json, '$.cartaoObservado', ?) WHERE json_extract(payload_json,'$.descricao') = 'LOJA TRES'").run(OUTRO)
    const r = await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes: () => bytes, aplicar: true })
    expect(r.itens).toHaveLength(0)
    expect(r.itensPreservadosPorDivergenciaDeOrigem).toBe(1)
    expect(cartaoDe(o, 'item_proposto', 'LOJA TRES')).toBe(OUTRO)
    expect(conta(o, 'santander_cartao_correcao')).toBe(0)
  })

  it('sem os bytes retidos nada é corrigido (e o motivo é dito)', async () => {
    const o = await banco()
    const { documentoFisicoId } = await importar(o, F)
    emularEstadoAntigo(o)
    const r = await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes: () => null, aplicar: true })
    expect(r.itens).toHaveLength(0)
    expect(r.documentosSemCorrecao).toEqual([{ documentoFisicoId, motivo: 'bytes-indisponiveis' }])
    expect(cartaoDe(o, 'item_proposto', 'LOJA TRES')).toBe(CARTAO_A)
  })

  it('fatura incorporada por revisão humana (o cartão foi DECIDIDO pela pessoa) nunca é tocada', async () => {
    const o = await banco()
    const { bytes: bytesDivergente, documentoFisicoId } = await importar(o, { valorLojaDois: '25,00' }, 'retida.pdf')
    const revisao = (await obterRevisaoSantanderIpc(o.db, documentoFisicoId))!
    const dois = revisao.linhas.find((l) => l.descricao === 'LOJA DOIS')!
    await decidirLinhaSantanderIpc(o.db, { registroId: dois.registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: 250, cartao: null }, versaoEsperada: 0, chaveSolicitacao: chave() })
    const tres = revisao.linhas.find((l) => l.descricao === 'LOJA TRES')!
    // A pessoa decidiu o cartão A para a LOJA TRES (contra a ordem de leitura).
    await decidirLinhaSantanderIpc(o.db, { registroId: tres.registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: null, cartao: CARTAO_A }, versaoEsperada: 0, chaveSolicitacao: chave() })
    expect(await incorporarRevisaoSantanderIpc(o.db, documentoFisicoId)).toMatchObject({ resultado: 'incorporada' })
    void aceitarCartoesSantanderIpc
    const antes = retratoFora(o)
    const r = await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes: () => bytesDivergente, aplicar: true })
    expect(r.itens).toHaveLength(0)
    expect(r.documentosSemCorrecao).toEqual([{ documentoFisicoId, motivo: 'revisao-humana' }])
    expect(retratoFora(o)).toEqual(antes)
    expect(cartaoDe(o, 'item_proposto', 'LOJA TRES')).toBe(CARTAO_A)
  })
})

describe('duplicidade: a correção é o que impede a reapresentação de duplicar fatos antigos', () => {
  const reapresentacao = (o: OpcoesFaturaSinteticaRevisao = F) => ({ ...o, bytesDiferentes: true as const })

  it('no estado antigo (cartão por coluna) a mesma fatura com outros bytes NÃO duplica: a mesma fatura impressa pareia linha a linha, e o cartão antigo permanece até a correção', async () => {
    const o = await banco()
    await importar(o, F)
    emularEstadoAntigo(o)
    expect(conta(o, 'item_proposto')).toBe(3)
    await importar(o, reapresentacao(), 'outros-bytes.pdf')
    expect(conta(o, 'item_proposto')).toBe(3) // a identidade financeira inclui o cartão, mas o pareamento da mesma fatura impressa não depende dele
    expect(cartaoDe(o, 'item_proposto', 'LOJA TRES')).toBe(CARTAO_A) // o fato antigo não foi tocado: só a correção auditada o muda
  })

  it('depois da correção a mesma reapresentação é equivalente: nenhum fato novo, nenhum valor alterado', async () => {
    const o = await banco()
    const { bytes } = await importar(o, F)
    emularEstadoAntigo(o)
    await corrigirAtribuicaoCartaoSantanderHistorica(o.db, { lerBytes: () => bytes, aplicar: true })
    const total = () => o.sqlite.prepare('SELECT SUM(valor_principal_centavos) FROM entidade_definitiva').pluck().get() as number
    const antes = total()
    const { resultado } = await importar(o, reapresentacao(), 'outros-bytes.pdf')
    expect((resultado as { reaproveitado?: boolean }).reaproveitado).toBe(true)
    expect(conta(o, 'item_proposto')).toBe(3)
    expect(conta(o, 'entidade_definitiva')).toBe(3)
    expect(total()).toBe(antes)
  })
})
