import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterSnapshotVigente, listarOperacoesSnapshotVigente } from '../../app/persistence/repositorio-resultado-realizado.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'

/**
 * Decisão de produto (pré-): um snapshot de Operações Finalizadas
 * válido, depois de completamente processado/promovido com sucesso, se
 * torna automaticamente vigente — titular A nunca precisa de uma segunda
 * ação manual (`app/application/processar-documento-completo.ts`).
 * Cobre exatamente as garantias exigidas: vigência só depois de completo,
 * falha durante a promoção nunca troca o vigente, e o mecanismo de
 * snapshot (nenhuma reconciliação, nenhuma soma, preservação
 * histórica) continua intacto.
 */

const TOTAL_LINHAS_BASE = 6

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-promocao-automatica-snapshot-'))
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

describe('Promoção automática a snapshot vigente — sem segunda ação manual', () => {
  it('importar A → A vigente automaticamente → importar B válido → B vigente automaticamente → A preservado', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)

    const bytesA = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>EXTRA-A</td><td>Comprado</td><td>01/01/2023</td><td>Ações</td><td>XP</td><td>R$ 1,00</td><td>10</td><td>R$ 1,00</td><td>R$ 10,00</td><td>R$ 1,00</td><td>1,00 %</td></tr>'
      ]
    })
    const idA = identificarDocumentoFisico(bytesA).id
    const resultadoA = await processar(bytesA)
    expect(resultadoA.reconhecido).toBe(true)

    // Nenhuma chamada manual a promoverSnapshotVigente — a vigência é automática.
    const vigenteAposA = await obterSnapshotVigente(opened.db)
    expect(vigenteAposA).not.toBeNull()
    expect(vigenteAposA!.documentoFisicoId).toBe(idA)
    expect(vigenteAposA!.versao).toBe(1)

    const consultaAposA = await listarOperacoesSnapshotVigente(opened.db)
    expect(consultaAposA.vigente).toBe(true)
    if (consultaAposA.vigente) expect(consultaAposA.operacoes).toHaveLength(TOTAL_LINHAS_BASE + 1)

    // B: bytes diferentes, snapshot válido e independente.
    const bytesB = construirOperacoesFinalizadasSintetico()
    const idB = identificarDocumentoFisico(bytesB).id
    expect(idB).not.toBe(idA)
    const resultadoB = await processar(bytesB)
    expect(resultadoB.reconhecido).toBe(true)

    const vigenteAposB = await obterSnapshotVigente(opened.db)
    expect(vigenteAposB!.documentoFisicoId).toBe(idB)
    expect(vigenteAposB!.versao).toBe(2)

    const consultaAposB = await listarOperacoesSnapshotVigente(opened.db)
    expect(consultaAposB.vigente).toBe(true)
    if (consultaAposB.vigente) {
      expect(consultaAposB.documentoFisicoId).toBe(idB)
      expect(consultaAposB.operacoes).toHaveLength(TOTAL_LINHAS_BASE) // exclusivamente B, nunca A+B
    }

    // A permanece FISICAMENTE preservado — nunca apagado, nunca somado ao vigente atual.
    const entidadesDeA = await opened.db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .select('ed.id')
      .where('dp.documento_fisico_id', '=', idA)
      .where('ed.tipo', '=', 'resultado-realizado')
      .execute()
    expect(entidadesDeA).toHaveLength(TOTAL_LINHAS_BASE + 1)
  })

  it('reapresentar exatamente os mesmos bytes do snapshot já vigente é no-op automático: sem incremento artificial de versão', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)
    const bytes = construirOperacoesFinalizadasSintetico()
    const id = identificarDocumentoFisico(bytes).id

    await processar(bytes)
    const vigenteAposPrimeira = await obterSnapshotVigente(opened.db)
    expect(vigenteAposPrimeira!.versao).toBe(1)

    await processar(bytes)
    const vigenteAposSegunda = await obterSnapshotVigente(opened.db)
    expect(vigenteAposSegunda!.documentoFisicoId).toBe(id)
    expect(vigenteAposSegunda!.versao).toBe(1) // nunca incrementa em reimportação idêntica

    const contagem = await opened.db
      .selectFrom('entidade_definitiva')
      .select((eb) => eb.fn.countAll().as('n'))
      .where('tipo', '=', 'resultado-realizado')
      .executeTakeFirstOrThrow()
    expect(Number(contagem.n)).toBe(TOTAL_LINHAS_BASE) // nunca duplicado
  })

  /**
   * Gatilho SQLite REAL (nunca mock) — mesma técnica: força uma falha genuína
   * exatamente na troca do ponteiro para um `documento_fisico_id` conhecido, provando que a
   * automação nunca deixa o vigente apontar para um snapshot parcialmente promovido.
   */
  function instalarGatilhoFalhaTrocaVigente(sqlite: OpenedDatabase['sqlite'], documentoFisicoIdQueFalha: string): void {
    sqlite.exec(`
      CREATE TRIGGER falha_simulada_promocao_automatica
      BEFORE UPDATE OF documento_fisico_id ON resultado_realizado_snapshot_vigente
      WHEN NEW.documento_fisico_id = '${documentoFisicoIdQueFalha}'
      BEGIN
        SELECT RAISE(ABORT, 'falha simulada na promoção automática a vigente (gatilho de teste)');
      END;
    `)
  }

  it('A vigente → importar B cuja TROCA de ponteiro falha (falha real na promoção a vigente): A continua vigente, upload de B não é revertido, B nunca fica observável como vigente', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)

    const bytesA = construirOperacoesFinalizadasSintetico()
    const idA = identificarDocumentoFisico(bytesA).id
    await processar(bytesA)
    expect((await obterSnapshotVigente(opened.db))!.documentoFisicoId).toBe(idA)

    const bytesB = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>NUNCA-DEVE-FICAR-VIGENTE</td><td>Comprado</td><td>03/03/2023</td><td>Ações</td><td>XP</td><td>R$ 3,00</td><td>30</td><td>R$ 3,00</td><td>R$ 90,00</td><td>R$ 3,00</td><td>3,00 %</td></tr>'
      ]
    })
    const idB = identificarDocumentoFisico(bytesB).id
    instalarGatilhoFalhaTrocaVigente(opened.sqlite, idB)

    // A promoção automática nunca deveria lançar para fora — falha é não-fatal para o upload.
    const resultadoB = await processar(bytesB)
    expect(resultadoB.reconhecido).toBe(true) // extração/persistência de B continuam bem-sucedidas

    // Vigente permanece EXATAMENTE A — nunca B, nunca um estado intermediário.
    const vigenteFinal = await obterSnapshotVigente(opened.db)
    expect(vigenteFinal!.documentoFisicoId).toBe(idA)
    expect(vigenteFinal!.versao).toBe(1)

    // item_proposto de B existe (extração/persistência da Proposta não depende do snapshot vigente)...
    const itensDeB = await opened.db
      .selectFrom('item_proposto as ip')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .select('ip.id')
      .where('dp.documento_fisico_id', '=', idB)
      .where('ip.tipo', '=', 'operacao-finalizada')
      .execute()
    expect(itensDeB.length).toBeGreaterThan(0)

    // Achado arquitetural (esperado, não um defeito): no fluxo automático, `promoverItensElegiveis`
    // (sweep global, format-agnóstico) roda ANTES de `promoverSnapshotVigente` e já confirma
    // os itens de B para `entidade_definitiva` pela via genérica de promoção — independente de B
    // chegar a virar vigente. Isso é consistente com "preservação histórica": entidades
    // de um snapshot que nunca virou vigente são tratadas como qualquer snapshot não-vigente, nunca
    // apagadas. A garantia que realmente importa (auditada abaixo) é que o PONTEIRO nunca reflete
    // esse estado — B nunca fica observável como vigente, mesmo com suas entidades já existindo.
    const entidadesDeB = await opened.db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .select('ed.id')
      .where('dp.documento_fisico_id', '=', idB)
      .where('ed.tipo', '=', 'resultado-realizado')
      .execute()
    expect(entidadesDeB.length).toBeGreaterThan(0) // confirmadas pelo sweep genérico, nunca pelo flip que falhou

    // A garantia real: consulta ancorada no vigente NUNCA expõe B, mesmo com suas entidades existindo.
    const consulta = await listarOperacoesSnapshotVigente(opened.db)
    expect(consulta.vigente).toBe(true)
    if (consulta.vigente) {
      expect(consulta.documentoFisicoId).toBe(idA)
      expect(consulta.operacoes).toHaveLength(TOTAL_LINHAS_BASE)
    }
  })
})
