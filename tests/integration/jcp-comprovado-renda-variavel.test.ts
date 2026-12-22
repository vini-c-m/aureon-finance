import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterRendasRecebidasMensal } from '../../app/application/rendas-recebidas.js'
import { lerProventosDoMes } from '../../app/application/receitas-identificadas.js'
import { obterPendenciasQualificacaoRenda, aplicarDecisaoQualificacaoRenda } from '../../app/application/renda-pendente-qualificacao.js'
import { listarRendasRecebidasVigentes } from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { VERSOES_PROCESSAMENTO } from '../../app/persistence/versoes-processamento.js'
import { construirBtgSintetico, linhasExtratoContaCorrente, CONTA_SINTETICA_A, CONTA_SINTETICA_B } from '../unit/ingestion/btg/fixtures.js'

/**
 *  (decisão do usuário, 2026-10-30): o JCP sem qualificação ("JUROS S/ CAPITAL S/ {ativo}") comprovado pelo razão "Renda Variavel >
 * Movimentação > Ações" do MESMO extrato entra em Meus Proventos como JCP, com subtipo à vista/aluguel NÃO informado, sem pendência F13.
 * Fluxo completo em banco descartável, fixtures 100% sintéticas: conciliação com o razão, conta de origem, idempotência, atualização de um
 * banco que já tinha a versão 3 (com e sem decisão F13) e ausência de dupla contagem em Meus Proventos e nas Receitas identificadas.
 */

const CHAVE = new Uint8Array(32).fill(7)
const SEM_QUALIF = 'JUROS S/ CAPITAL S/ EMPRESA TESTE PN      N1 - TEST4'
const A_VISTA = 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const VALOR = 7.77
const OUTRO = 3.21

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-jcp-comprovado-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try { if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows; pasta descartável */ }
})

async function extrato(opcoes: { comprovante: boolean; conta?: typeof CONTA_SINTETICA_A }) {
  return construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [
      { data: '2026-05-05', descricao: SEM_QUALIF, valor: VALOR },
      { data: '2026-05-08', descricao: A_VISTA, valor: OUTRO }
    ]),
    movimentacaoAcoes: opcoes.comprovante
      ? [
          { data: new Date(Date.UTC(2026, 4, 5)), transacao: 'JUROS S/CAPITAL', codigo: 'TEST4', valorLiquido: VALOR },
          { data: new Date(Date.UTC(2026, 4, 8)), transacao: 'JUROS S/CAPITAL', codigo: 'TEST3', valorLiquido: OUTRO }
        ]
      : [],
    capa: { ...(opcoes.conta ?? CONTA_SINTETICA_A), periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }
  })
}

const importar = (bytes: Uint8Array) => criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })(bytes)
const maio = () => obterRendasRecebidasMensal(opened.db, { ano: 2026, mes: 5 })
const n = (sql: string) => opened.sqlite.prepare(sql).pluck().get() as number
const centavos = (v: number) => Math.round(v * 100)

async function totalMaioCentavos(): Promise<number> {
  const r = await maio()
  if (r.estado !== 'disponivel') throw new Error(`Meus Proventos indisponível: ${r.estado}`)
  return Math.round(Number(r.totalRecebido) * 100)
}

/** Estado LEGADO (versão 3 da capacidade): o JCP sem qualificação era pendência F13, sem subtipo nem prova. */
function rebaixarParaVersao3() {
  opened.sqlite.exec("UPDATE documento_processamento SET processamento_versao = 3 WHERE capacidade = 'renda-recebida'")
  opened.sqlite.exec(`UPDATE registro_extraido SET tipo = 'btg-renda-pendente-qualificacao',
      payload_json = json_remove(json_set(json_remove(payload_json, '$.natureza'), '$.naturezaBase', 'JurosSobreCapital'), '$.modalidade', '$.comprovacao')
    WHERE tipo = 'btg-renda-recebida-conta-corrente' AND json_extract(payload_json, '$.modalidade') = 'nao-informada'`)
}

describe('JCP sem qualificação comprovado pelo razão do próprio extrato', () => {
  it('a capacidade renda-recebida do BTG está na versão 6 (4 =; 5 e 6 = D9); extratos antigos são reprocessados ao serem reapresentados', () => {
    expect(VERSOES_PROCESSAMENTO['btg:renda-recebida']).toBe(6)
  })

  it('entra em Meus Proventos como JCP (grupo Dividendos), com subtipo NÃO INFORMADO e a prova gravada; nenhuma pendência F13', async () => {
    await importar(await extrato({ comprovante: true }))

    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    expect(pend).toMatchObject({ estado: 'ok', pendentes: [] })

    const r = await maio()
    expect(r.estado).toBe('disponivel')
    if (r.estado !== 'disponivel') return
    expect(r.quantidade).toBe(2)
    expect(await totalMaioCentavos()).toBe(centavos(VALOR) + centavos(OUTRO))
    const jcp = r.porGrupo.find((g) => g.grupo === 'Dividendos')!.porNatureza.find((x) => x.natureza === 'JurosSobreCapital')!
    expect(jcp).toMatchObject({ quantidade: 2 })
    expect(r.rendas.find((x) => x.descricaoOriginal === SEM_QUALIF)).toMatchObject({ natureza: 'JurosSobreCapital', grupo: 'Dividendos', ativo: { tipo: 'ticker', ticker: 'TEST4' } })

    const payload = JSON.parse(
      opened.sqlite.prepare("SELECT payload_json FROM registro_extraido WHERE tipo = 'btg-renda-recebida-conta-corrente' AND json_extract(payload_json, '$.ticker') = 'TEST4'").pluck().get() as string
    ) as Record<string, unknown>
    expect(payload).toMatchObject({ natureza: 'JurosSobreCapital', modalidade: 'nao-informada', comprovacao: { aba: 'Renda Variavel' } })
    // a forma qualificada do mesmo extrato não ganhou subtipo nem prova (outros proventos intocados)
    const qualificado = JSON.parse(
      opened.sqlite.prepare("SELECT payload_json FROM registro_extraido WHERE tipo = 'btg-renda-recebida-conta-corrente' AND json_extract(payload_json, '$.ticker') = 'TEST3'").pluck().get() as string
    ) as Record<string, unknown>
    expect(Object.keys(qualificado).sort()).toEqual(['dataCredito', 'descricaoOriginal', 'natureza', 'ticker', 'valorCreditado'])
  })

  it('conciliação: Meus Proventos e Receitas identificadas leem o MESMO fato (JCP contado uma vez em cada leitura, nunca somado de novo)', async () => {
    await importar(await extrato({ comprovante: true }))
    const receitas = await lerProventosDoMes(opened.db, { ano: 2026, mes: 5 })
    expect(receitas.estado).toBe('disponivel')
    if (receitas.estado !== 'disponivel') return
    expect(receitas.porGrupo.get('Dividendos')).toEqual({ totalCentavos: centavos(VALOR) + centavos(OUTRO), quantidade: 2 })
    expect(await totalMaioCentavos()).toBe(centavos(VALOR) + centavos(OUTRO))
  })

  it('a conta de origem é a do extrato que traz o crédito: com duas contas, o JCP comprovado fica só na conta do documento que o prova', async () => {
    await importar(await extrato({ comprovante: true, conta: CONTA_SINTETICA_A }))
    await importar(await extrato({ comprovante: false, conta: CONTA_SINTETICA_B }))
    const leitura = await listarRendasRecebidasVigentes(opened.db, { ano: 2026, mes: 5 })
    const contaDoDocumento = (doc: string) => opened.sqlite.prepare('SELECT conta_id FROM extrato_conta_escopo WHERE documento_fisico_id = ?').pluck().get(doc) as string
    const semQualificacao = leitura.filter((x) => x.descricaoOriginal === SEM_QUALIF)
    expect(semQualificacao).toHaveLength(2) // um crédito por conta, cada um uma vez (o pendente também conta)
    const contaA = opened.sqlite
      .prepare("SELECT es.conta_id FROM registro_extraido re JOIN documento_processamento dp ON dp.id = re.processamento_id JOIN extrato_conta_escopo es ON es.documento_fisico_id = dp.documento_fisico_id WHERE re.tipo = 'btg-renda-recebida-conta-corrente' AND json_extract(re.payload_json, '$.ticker') = 'TEST4'")
      .pluck()
      .get() as string
    // na outra conta o mesmo texto/valor NÃO é comprovado (sem razão): continua pendente F13, de forma independente
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    if (pend.estado !== 'ok') throw new Error('pendências indisponíveis')
    expect(pend.pendentes).toHaveLength(1)
    const docsB = opened.sqlite.prepare('SELECT documento_fisico_id FROM extrato_conta_escopo WHERE conta_id <> ?').pluck().all(contaA) as string[]
    expect(docsB).toHaveLength(1)
    expect(semQualificacao.map((x) => contaDoDocumento(x.documentoFisicoId)).filter((c) => c === contaA)).toHaveLength(1)
  })

  it('idempotência: reapresentar o mesmo extrato não cria processamento, registro nem provento novo', async () => {
    const bytes = await extrato({ comprovante: true })
    await importar(bytes)
    const antes = { proc: n('SELECT COUNT(*) FROM documento_processamento'), reg: n('SELECT COUNT(*) FROM registro_extraido'), total: await totalMaioCentavos() }
    await importar(bytes)
    expect({ proc: n('SELECT COUNT(*) FROM documento_processamento'), reg: n('SELECT COUNT(*) FROM registro_extraido'), total: await totalMaioCentavos() }).toEqual(antes)
  })

  it('banco com a versão 3 SEM decisão: era pendência; ao reapresentar o extrato vira provento uma única vez e a versão 3 fica preservada', async () => {
    const bytes = await extrato({ comprovante: true })
    await importar(bytes)
    rebaixarParaVersao3()
    expect(await totalMaioCentavos()).toBe(centavos(VALOR) + centavos(OUTRO)) // legado pendente: já conta, uma vez
    const pendLegado = await obterPendenciasQualificacaoRenda(opened.db)
    expect(pendLegado.estado === 'ok' && pendLegado.pendentes.length).toBe(1)

    await importar(bytes)
    expect(n("SELECT COUNT(*) FROM documento_processamento WHERE capacidade = 'renda-recebida' AND processamento_versao = 3")).toBe(1)
    expect(n(`SELECT COUNT(*) FROM documento_processamento WHERE capacidade = 'renda-recebida' AND processamento_versao = ${VERSOES_PROCESSAMENTO['btg:renda-recebida']}`)).toBe(1)
    expect(await totalMaioCentavos()).toBe(centavos(VALOR) + centavos(OUTRO))
    expect(await obterPendenciasQualificacaoRenda(opened.db)).toMatchObject({ estado: 'ok', pendentes: [] })
  })

  it('banco com a versão 3 e decisão F13 JÁ tomada: antes e depois da atualização o JCP conta exatamente uma vez (nunca a decisão + o registro)', async () => {
    const bytes = await extrato({ comprovante: true })
    await importar(bytes)
    rebaixarParaVersao3()
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    if (pend.estado !== 'ok') throw new Error('pendências indisponíveis')
    expect(await aplicarDecisaoQualificacaoRenda(opened.db, { ref: pend.pendentes[0]!.ref, decisao: 'a-vista', evidencia: 'Conferido no informe (teste)' })).toEqual({ resultado: 'aplicado' })
    expect(await totalMaioCentavos()).toBe(centavos(VALOR) + centavos(OUTRO))

    await importar(bytes)
    expect(await totalMaioCentavos()).toBe(centavos(VALOR) + centavos(OUTRO))
    const r = await maio()
    expect(r.estado === 'disponivel' && r.quantidade).toBe(2)
    expect(n("SELECT COUNT(*) FROM renda_pendente_qualificacao_decisao WHERE estado = 'ativa'")).toBe(1) // a decisão humana é preservada, nunca apagada
  })

  it('sem o razão o mesmo extrato continua exigindo a decisão F13 (nada é generalizado para créditos sem prova)', async () => {
    await importar(await extrato({ comprovante: false }))
    expect(await totalMaioCentavos()).toBe(centavos(VALOR) + centavos(OUTRO)) // conta desde já; a pergunta do mecanismo continua
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    expect(pend.estado === 'ok' && pend.pendentes.map((p) => p.ativo)).toEqual([{ tipo: 'ticker', ticker: 'TEST4' }])
  })
})
