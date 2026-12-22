import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarReceitasConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

const CHAVE = new Uint8Array(32).fill(7)

/**
 *  De rendas de investimentos — a
 * capacidade `renda-recebida` só EXTRAI: persiste `registro_extraido`, nunca
 * `item_proposto`/`entidade_definitiva`. Fixtures 100% sintéticas.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-btg-renda-recebida-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const D = (dia: number) => new Date(Date.UTC(2026, 2, dia))

async function documento() {
  return construirBtgSintetico({
    incluirReceita: true,
    linhasTransito: [{ data: D(20), descricao: 'DIVIDENDOS - EMPRESA TESTE ON NM', valor: 7 }],
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-03-01', fim: '2026-03-31' }, 100, [
      { data: '2026-03-02', descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 10 },
      { data: '2026-03-03', descricao: 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 20 },
      { data: '2026-03-04', descricao: 'RENDIMENTOS - À VISTA s/ FII TESTE    CI - TSTF11', valor: 3 },
      { data: '2026-03-05', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 4 },
      { data: '2026-03-06', descricao: 'REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL', valor: 0.01 }
    ]),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/03/26', periodoFim: '31/03/26', emitidoEm: '16/06/26 14:47' }
  })
}

describe('BTG renda-recebida — integração com o pipeline de extração', () => {
  it('persiste só registro extraído das 3 naturezas em escopo; nenhum item_proposto nem entidade definitiva', async () => {
    const bytes = await documento()
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    const resultado = await processar(bytes)

    expect(resultado.reconhecido).toBe(true)
    if (!resultado.reconhecido || resultado.modelo !== 'multi-capacidade') return expect.fail('esperava multi-capacidade')
    const cap = resultado.capacidades.find((c) => c.capacidade === 'renda-recebida')!
    // 3 naturezas em escopo (Dividendo/JCP/RendimentoFii) + 2 linhas de Aluguel de Ações (TaxaRemuneracao +
    // ReembolsoCustodia, Pacote 4 ETAPA 3) — fato próprio, mesma capacidade de processamento, outro `tipo`.
    expect(cap.sucesso && (cap as { quantidadePreparada: number }).quantidadePreparada).toBe(5)

    const registros = await opened.db
      .selectFrom('registro_extraido')
      .select(['tipo', 'payload_json', 'provenancia_json'])
      .where('tipo', '=', 'btg-renda-recebida-conta-corrente')
      .orderBy('ordem')
      .execute()
    expect(registros.map((r) => (JSON.parse(r.payload_json) as { natureza: string }).natureza)).toEqual([
      'Dividendo',
      'JurosSobreCapital',
      'RendimentoFii'
    ])
    expect(JSON.parse(registros[0]!.provenancia_json)).toEqual({ aba: 'Conta Corrente', linha: 14 })

    const itens = await opened.db
      .selectFrom('item_proposto as ip')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .select('ip.tipo')
      .where('re.tipo', '=', 'btg-renda-recebida-conta-corrente')
      .execute()
    expect(itens).toEqual([])
    const definitivas = await opened.db.selectFrom('entidade_definitiva').select('id').execute()
    expect(definitivas).toEqual([])
  })

  it('"Valores em Trânsito" segue como capacidade própria (pendência) e nunca é fundida com o crédito da Conta Corrente', async () => {
    const bytes = await documento()
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(bytes)

    const itens = await buscarItensPropostos(opened.db)
    expect(itens.filter((i) => i.tipo === 'receita-btg')).toHaveLength(1) // só a linha de Valores em Trânsito vira proposta
    expect(await listarReceitasConfirmadas(opened.db)).toEqual([]) // nada confirmado: renda-recebida não alimenta receita-investimento
  })

  it('reapresentar o mesmo documento reaproveita a capacidade sem duplicar registros', async () => {
    const bytes = await documento()
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(bytes)
    const r2 = await processar(bytes)

    if (!r2.reconhecido || r2.modelo !== 'multi-capacidade') return expect.fail('esperava multi-capacidade')
    const cap = r2.capacidades.find((c) => c.capacidade === 'renda-recebida')!
    expect(cap.reaproveitado).toBe(true)
    expect(cap.sucesso && (cap as { quantidadePreparada: number }).quantidadePreparada).toBe(5)

    const total = await opened.db.selectFrom('registro_extraido').select('id').where('tipo', '=', 'btg-renda-recebida-conta-corrente').execute()
    expect(total).toHaveLength(3)
    const doc = identificarDocumentoFisico(bytes).id
    const procs = await opened.db.selectFrom('documento_processamento').select('capacidade').where('documento_fisico_id', '=', doc).execute()
    expect(procs.filter((p) => p.capacidade === 'renda-recebida')).toHaveLength(1)
  })

  it('estrutura inesperada relevante (valor inválido numa linha em escopo) falha só esta capacidade, sem persistir registros e sem afetar as outras', async () => {
    const bytes = await construirBtgSintetico({
      incluirContaCorrente: true,
      linhasContaCorrente: [{ data: D(2), descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 'abc' }],
      capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/03/26', periodoFim: '31/03/26', emitidoEm: '16/06/26 14:47' }
    })
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    const resultado = await processar(bytes)

    if (!resultado.reconhecido || resultado.modelo !== 'multi-capacidade') return expect.fail('esperava multi-capacidade')
    const cap = resultado.capacidades.find((c) => c.capacidade === 'renda-recebida')!
    expect(cap.sucesso).toBe(false)
    const posicao = resultado.capacidades.find((c) => c.capacidade === 'posicao')!
    expect(posicao.sucesso).toBe(true)
    const registros = await opened.db.selectFrom('registro_extraido').select('id').where('tipo', '=', 'btg-renda-recebida-conta-corrente').execute()
    expect(registros).toEqual([])
  })
})
