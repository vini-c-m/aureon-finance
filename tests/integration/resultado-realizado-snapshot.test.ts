import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import {
  promoverSnapshotVigente,
  obterSnapshotVigente,
  listarOperacoesSnapshotVigente
} from '../../app/persistence/repositorio-resultado-realizado.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'

/**
 * Persistência + snapshot vigente de Resultado Realizado
 * . Cobre exatamente as propriedades exigidas
 * pela auditoria de atomicidade: A vigente, B substitui A sem reconciliação
 * linha a linha, consulta ancorada nunca soma A+B, A permanece preservado,
 * rollback real (gatilho SQLite, nunca mock), concorrência sem lost update,
 * ausência de vigente como estado explícito, rastreabilidade íntegra, e
 * sobrevivência da precisão decimal de Preço Liquidação através da
 * persistência.
 *
 * `construirOperacoesFinalizadasSintetico()` (sem opções) produz exatamente
 * 6 linhas 100% sintéticas (SINTX01, Fundo Sintético Exemplo, DUPX02 x2
 * idênticas, NOVOTIPO99, PRECX03 de alta precisão) + o rodapé descartado.
 */
const TOTAL_LINHAS_BASE = 6

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-resultado-realizado-snapshot-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

describe('Ausência de snapshot vigente — estado explícito, nunca zero/lista interpretada como evidência financeira', () => {
  it('banco vazio: listarOperacoesSnapshotVigente devolve { vigente: false }, nunca lista vazia', async () => {
    const resultado = await listarOperacoesSnapshotVigente(opened.db)
    expect(resultado).toEqual({ vigente: false })
    expect(await obterSnapshotVigente(opened.db)).toBeNull()
  })
})

describe('Snapshot A vigente, B substitui A', () => {
  it('A vigente: consulta ancorada retorna as operações de A', async () => {
    const bytesA = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesA)
    const idA = identificarDocumentoFisico(bytesA).id

    const promocao = await promoverSnapshotVigente(opened.db, idA, 0)
    expect(promocao).toEqual({ sucesso: true, versao: 1, alterado: true, operacoesConfirmadas: TOTAL_LINHAS_BASE })

    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) {
      expect(consulta.documentoFisicoId).toBe(idA)
      expect(consulta.operacoes).toHaveLength(TOTAL_LINHAS_BASE)
    }
  })

  it('B (bytes diferentes, com MENOS linhas que A) substitui A — consulta retorna EXCLUSIVAMENTE B, nunca A+B', async () => {
    const bytesA = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>EXTRA1</td><td>Comprado</td><td>01/01/2023</td><td>Ações</td><td>XP</td><td>R$ 1,00</td><td>10</td><td>R$ 1,00</td><td>R$ 10,00</td><td>R$ 1,00</td><td>1,00 %</td></tr>'
      ]
    })
    await criarProcessadorComPersistencia(opened.db)(bytesA)
    const idA = identificarDocumentoFisico(bytesA).id
    const promoA = await promoverSnapshotVigente(opened.db, idA, 0)
    expect(promoA).toMatchObject({ sucesso: true, operacoesConfirmadas: TOTAL_LINHAS_BASE + 1 })

    // B: bytes genuinamente diferentes de A, com MENOS linhas — nunca precisa ser superset.
    const bytesB = construirOperacoesFinalizadasSintetico()
    expect(bytesB).not.toEqual(bytesA)
    await criarProcessadorComPersistencia(opened.db)(bytesB)
    const idB = identificarDocumentoFisico(bytesB).id
    expect(idB).not.toBe(idA)

    const promoB = await promoverSnapshotVigente(opened.db, idB, 1)
    expect(promoB).toEqual({ sucesso: true, versao: 2, alterado: true, operacoesConfirmadas: TOTAL_LINHAS_BASE })

    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) {
      expect(consulta.documentoFisicoId).toBe(idB)
      expect(consulta.operacoes).toHaveLength(TOTAL_LINHAS_BASE) // exclusivamente B, nunca A+B
      expect(consulta.operacoes.some((o) => o.ativo === 'EXTRA1')).toBe(false) // linha exclusiva de A nunca aparece
    }
  })

  it('entidades de A permanecem FISICAMENTE preservadas depois de B se tornar vigente — nunca apagadas', async () => {
    const bytesA = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesA)
    const idA = identificarDocumentoFisico(bytesA).id
    await promoverSnapshotVigente(opened.db, idA, 0)

    const bytesB = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>NOVOB</td><td>Comprado</td><td>02/02/2023</td><td>Ações</td><td>XP</td><td>R$ 2,00</td><td>20</td><td>R$ 2,00</td><td>R$ 40,00</td><td>R$ 2,00</td><td>2,00 %</td></tr>'
      ]
    })
    await criarProcessadorComPersistencia(opened.db)(bytesB)
    const idB = identificarDocumentoFisico(bytesB).id
    await promoverSnapshotVigente(opened.db, idB, 1)

    // Entidades de A (documento_fisico_id = idA) continuam existindo na tabela — só não aparecem
    // mais na consulta ancorada no vigente (idB).
    const entidadesDeA = await opened.db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .select('ed.id')
      .where('dp.documento_fisico_id', '=', idA)
      .where('ed.tipo', '=', 'resultado-realizado')
      .execute()
    expect(entidadesDeA).toHaveLength(TOTAL_LINHAS_BASE)

    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) expect(consulta.documentoFisicoId).toBe(idB)
  })

  it('B pode corrigir uma operação de A sem reconciliação linha a linha — nunca compara/funde conteúdo entre snapshots', async () => {
    const bytesA = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesA)
    const idA = identificarDocumentoFisico(bytesA).id
    await promoverSnapshotVigente(opened.db, idA, 0)

    // B "corrige" o Resultado de uma operação que também existe em A (SINTX01) — sem nenhuma
    // tentativa de comparar/reconciliar contra o conteúdo de A. B só precisa ser um snapshot
    // válido por si só.
    const bytesB = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>SINTX01</td><td>Comprado</td><td>10/03/2021</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 20,00</td><td>1</td><td>R$ 200,00</td><td>R$ 200,00</td><td>R$ 50,55</td><td>33,82 %</td></tr>'
      ]
    })
    await criarProcessadorComPersistencia(opened.db)(bytesB)
    const idB = identificarDocumentoFisico(bytesB).id
    await promoverSnapshotVigente(opened.db, idB, 1)

    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) {
      const sintx01 = consulta.operacoes.filter((o) => o.ativo === 'SINTX01')
      // B tem DUAS linhas de SINTX01 (a original do bloco base + a "correção" adicionada) — nunca
      // colapsadas/reconciliadas com a linha homônima de A, que nem participa desta consulta.
      expect(sintx01).toHaveLength(2)
      expect(sintx01.some((o) => o.resultado === '50.55')).toBe(true)
    }
  })

  it('reapresentar exatamente os mesmos bytes de um snapshot já vigente é idempotente: nenhuma operação nova, versão não incrementa', async () => {
    const bytes = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const id = identificarDocumentoFisico(bytes).id
    const primeira = await promoverSnapshotVigente(opened.db, id, 0)
    expect(primeira).toEqual({ sucesso: true, versao: 1, alterado: true, operacoesConfirmadas: TOTAL_LINHAS_BASE })

    // Reimporta (mesmos bytes) — persistência já idempotente por hash.
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const segunda = await promoverSnapshotVigente(opened.db, id, 1)
    expect(segunda).toEqual({ sucesso: true, versao: 1, alterado: false, operacoesConfirmadas: TOTAL_LINHAS_BASE })

    const contagem = await opened.db
      .selectFrom('entidade_definitiva')
      .select((eb) => eb.fn.countAll().as('n'))
      .where('tipo', '=', 'resultado-realizado')
      .executeTakeFirstOrThrow()
    expect(Number(contagem.n)).toBe(TOTAL_LINHAS_BASE) // nunca duplicado
  })

  it('duas linhas 100% idênticas dentro do MESMO snapshot permanecem duas entidades distintas', async () => {
    const linhaDuplicada =
      '<tr><td>DUPLICADO</td><td>Comprado</td><td>05/05/2023</td><td>Opções</td><td>EQI</td><td>R$ 5,00</td><td>50</td><td>R$ 5,00</td><td>R$ 250,00</td><td>R$ 10,00</td><td>4,00 %</td></tr>'
    const bytes = construirOperacoesFinalizadasSintetico({ linhasExtras: [linhaDuplicada, linhaDuplicada] })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const id = identificarDocumentoFisico(bytes).id
    await promoverSnapshotVigente(opened.db, id, 0)

    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) {
      expect(consulta.operacoes).toHaveLength(TOTAL_LINHAS_BASE + 2)
      const duplicados = consulta.operacoes.filter((o) => o.ativo === 'DUPLICADO')
      expect(duplicados).toHaveLength(2)
      expect(duplicados[0]!.id).not.toBe(duplicados[1]!.id)
    }
  })
})

describe('Snapshot inválido nunca substitui o vigente', () => {
  it('documento inexistente: promoção recusada, vigente anterior permanece intacto', async () => {
    const bytesA = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesA)
    const idA = identificarDocumentoFisico(bytesA).id
    await promoverSnapshotVigente(opened.db, idA, 0)

    const tentativa = await promoverSnapshotVigente(opened.db, 'documento-que-nao-existe', 1)
    expect(tentativa).toEqual({ sucesso: false, motivo: 'documento_nao_encontrado' })

    const vigente = await obterSnapshotVigente(opened.db)
    expect(vigente!.documentoFisicoId).toBe(idA)
  })

  it('documento existente mas sem NENHUMA operação de Resultado Realizado (ex.: um documento Ativos): promoção recusada, vigente anterior permanece intacto', async () => {
    const bytesA = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesA)
    const idA = identificarDocumentoFisico(bytesA).id
    await promoverSnapshotVigente(opened.db, idA, 0)

    const bytesAtivos = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesAtivos)
    const idAtivos = identificarDocumentoFisico(bytesAtivos).id

    const tentativa = await promoverSnapshotVigente(opened.db, idAtivos, 1)
    expect(tentativa).toEqual({ sucesso: false, motivo: 'documento_sem_operacoes' })

    const vigente = await obterSnapshotVigente(opened.db)
    expect(vigente!.documentoFisicoId).toBe(idA)
  })
})

/**
 * Gatilho SQLite REAL (nunca mock) que aborta especificamente a troca do
 * ponteiro para um `documento_fisico_id` conhecido — prova rollback real:
 * as inserções de `entidade_definitiva` do novo snapshot, feitas poucos
 * statements antes DENTRO da mesma transação, precisam reverter quando o
 * `UPDATE` final do ponteiro aborta.
 */
function instalarGatilhoFalhaTrocaVigente(sqlite: OpenedDatabase['sqlite'], documentoFisicoIdQueFalha: string): void {
  sqlite.exec(`
    CREATE TRIGGER falha_simulada_troca_vigente
    BEFORE UPDATE OF documento_fisico_id ON resultado_realizado_snapshot_vigente
    WHEN NEW.documento_fisico_id = '${documentoFisicoIdQueFalha}'
    BEGIN
      SELECT RAISE(ABORT, 'falha simulada na troca de vigente (gatilho de teste)');
    END;
  `)
}

describe('Atomicidade real — falha SQL DURANTE a troca reverte a transação inteira', () => {
  it('falha real no UPDATE do ponteiro: nenhuma entidade do novo snapshot fica commitada, vigente permanece o anterior', async () => {
    const bytesA = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesA)
    const idA = identificarDocumentoFisico(bytesA).id
    await promoverSnapshotVigente(opened.db, idA, 0)

    const bytesB = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>NUNCA-DEVE-PERSISTIR</td><td>Comprado</td><td>03/03/2023</td><td>Ações</td><td>XP</td><td>R$ 3,00</td><td>30</td><td>R$ 3,00</td><td>R$ 90,00</td><td>R$ 3,00</td><td>3,00 %</td></tr>'
      ]
    })
    await criarProcessadorComPersistencia(opened.db)(bytesB)
    const idB = identificarDocumentoFisico(bytesB).id

    instalarGatilhoFalhaTrocaVigente(opened.sqlite, idB)
    await expect(promoverSnapshotVigente(opened.db, idB, 1)).rejects.toThrow(/falha simulada na troca de vigente/)

    // Vigente permanece EXATAMENTE A — nunca B, nunca um estado intermediário.
    const vigente = await obterSnapshotVigente(opened.db)
    expect(vigente!.documentoFisicoId).toBe(idA)
    expect(vigente!.versao).toBe(1)

    // Nenhuma entidade de B foi commitada — o INSERT de entidade_definitiva feito ANTES do UPDATE
    // que falhou, dentro da MESMA transação, reverteu junto.
    const entidadesDeB = await opened.db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .select('ed.id')
      .where('dp.documento_fisico_id', '=', idB)
      .where('ed.tipo', '=', 'resultado-realizado')
      .execute()
    expect(entidadesDeB).toHaveLength(0)

    // Consulta continua funcionando normalmente com A — nunca um fallback silencioso misturando A/B.
    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) {
      expect(consulta.documentoFisicoId).toBe(idA)
      expect(consulta.operacoes).toHaveLength(TOTAL_LINHAS_BASE)
    }
  })
})

describe('Concorrência — lost update entre duas trocas de vigente concorrentes', () => {
  it('duas promoções concorrentes (Promise.all) disputando a MESMA versaoEsperada: só uma vence, a outra recebe conflito', async () => {
    const bytesA = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesA)
    const idA = identificarDocumentoFisico(bytesA).id

    const bytesB = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>CONCORRENTE-B</td><td>Comprado</td><td>04/04/2023</td><td>Ações</td><td>XP</td><td>R$ 4,00</td><td>40</td><td>R$ 4,00</td><td>R$ 160,00</td><td>R$ 4,00</td><td>4,00 %</td></tr>'
      ]
    })
    await criarProcessadorComPersistencia(opened.db)(bytesB)
    const idB = identificarDocumentoFisico(bytesB).id

    // Ambas competem pela MESMA versaoEsperada=0 (nunca houve vigente ainda) — só uma pode vencer.
    const [r1, r2] = await Promise.all([
      promoverSnapshotVigente(opened.db, idA, 0),
      promoverSnapshotVigente(opened.db, idB, 0)
    ])

    const resultados = [r1, r2]
    const sucessos = resultados.filter((r) => r.sucesso)
    const conflitos = resultados.filter((r) => !r.sucesso)
    expect(sucessos).toHaveLength(1)
    expect(conflitos).toHaveLength(1)
    expect(conflitos[0]).toMatchObject({ sucesso: false, motivo: 'conflito_versao' })

    // Vigente reflete EXATAMENTE o vencedor — consulta nunca mistura os dois.
    const vigente = await obterSnapshotVigente(opened.db)
    const vencedorEsperado = r1.sucesso ? idA : idB
    expect(vigente!.documentoFisicoId).toBe(vencedorEsperado)

    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) expect(consulta.documentoFisicoId).toBe(vencedorEsperado)
  })
})

describe('Rastreabilidade e precisão decimal', () => {
  it('vigente → entidade → item_proposto → registro_extraido → documento_fisico permanece íntegra', async () => {
    const bytes = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const id = identificarDocumentoFisico(bytes).id
    await promoverSnapshotVigente(opened.db, id, 0)

    const cadeia = await opened.db
      .selectFrom('resultado_realizado_snapshot_vigente as v')
      .innerJoin('documento_fisico as df', 'df.id', 'v.documento_fisico_id')
      .innerJoin('documento_processamento as dp', 'dp.documento_fisico_id', 'df.id')
      .innerJoin('registro_extraido as re', 're.processamento_id', 'dp.id')
      .innerJoin('item_proposto as ip', 'ip.registro_extraido_id', 're.id')
      .innerJoin('entidade_definitiva as ed', 'ed.item_proposto_id', 'ip.id')
      .select(['df.id as documentoFisicoId', 'ed.id as entidadeId'])
      .where('ed.tipo', '=', 'resultado-realizado')
      .execute()
    expect(cadeia).toHaveLength(TOTAL_LINHAS_BASE)
    expect(cadeia.every((c) => c.documentoFisicoId === id)).toBe(true)
  })

  it('Preço Liquidação de precisão decimal variável (linha sintética PRECX03 do bloco base, modelando a propriedade comprovada no corpus real — ver golden) sobrevive à persistência sem perda — texto declarado, nunca Number como fonte canônica', async () => {
    const bytes = construirOperacoesFinalizadasSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const id = identificarDocumentoFisico(bytes).id
    await promoverSnapshotVigente(opened.db, id, 0)

    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) {
      const opcao = consulta.operacoes.find((o) => o.ativo === 'PRECX03')
      // Texto decimal EXATO, sem arredondamento/truncamento — nunca "0.00" (o que um paraDinheiro
      // teria produzido silenciosamente).
      expect(opcao?.precoLiquidacaoTextoDeclarado).toBe('0,00456789')
    }

    // Confirma diretamente no payload persistido (nunca só na leitura formatada) que o texto
    // sobreviveu byte a byte através do round-trip JSON no banco.
    const linhasBrutas = await opened.db
      .selectFrom('entidade_definitiva')
      .select('payload_json')
      .where('tipo', '=', 'resultado-realizado')
      .execute()
    const algumaComTextoExato = linhasBrutas.some((l) => JSON.parse(l.payload_json).precoLiquidacaoTextoDeclarado === '0,00456789')
    expect(algumaComTextoExato).toBe(true)
  })
})
