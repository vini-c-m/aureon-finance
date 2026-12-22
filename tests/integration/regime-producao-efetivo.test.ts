import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { resolverModoFiltroVigenciaSantander, ATIVACAO_EM_PRODUCAO_LIBERADA } from '../../app/application/filtro-vigencia-santander.js'
import { resolverModoFiltroVigenciaItau, ATIVACAO_EM_PRODUCAO_LIBERADA_ITAU } from '../../app/application/filtro-vigencia-itau.js'
import { resolverModoCompetenciaItau, ATIVACAO_EM_PRODUCAO_LIBERADA_COMPETENCIA_ITAU } from '../../app/application/competencia-itau-por-vencimento.js'

/**
 * Auditoria independente (relatório externo, acha): confirma qual é o REGIME EFETIVO em
 * "produção" (`modoTeste: false`, sem nenhuma variável de ambiente) neste checkpoint — distinto de:
 * (a) CÓDIGO: as três constantes de ativação já estão `true` aqui (nunca alteradas por esta tarefa);
 * (b) DOCUMENTAÇÃO: foram corrigidos para distinguir produção, teste sem override e
 *     teste com override explícito;
 * (c) CONFIGURAÇÃO USADA PELO AUDITOR: a sessão auditada rodou inteira com `AUREON_TEST_MODE=true`; antes
 *     esse ramo DESLIGAVA os gates sem variável própria. Hoje o teste sem override segue a produção (ver o teste de
 *     paridade `regime-paridade-teste-producao.test.ts`).
 * Conclusão comprovada aqui, sem abrir o banco real e sem alterar nenhuma constante: com `modoTeste: false`
 * (a condição real de uma instalação empacotada, nenhuma variável de ambiente envolvida), as três guardas
 * já resolvem ATIVAS neste checkpoint — a preocupação real do acha (nenhum instalador de produção
 * foi exercitado) permanece válida, mas não porque o código dependa de flag em produção.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-a04-regime-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
  }
})

describe('Regime efetivo de produção (modoTeste: false, sem variável de ambiente)', () => {
  it('Santander: código já ativo em produção (guarda decide pronta/bloqueada, nunca depende de env var)', async () => {
    expect(ATIVACAO_EM_PRODUCAO_LIBERADA).toBe(true)
    const modo = await resolverModoFiltroVigenciaSantander(opened.db, { modoTeste: false })
    expect(modo.ativo).toBe(true)
  })

  it('Itaú: código já ativo em produção (guarda decide pronta/bloqueada, nunca depende de env var)', async () => {
    expect(ATIVACAO_EM_PRODUCAO_LIBERADA_ITAU).toBe(true)
    const modo = await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: false })
    expect(modo.ativo).toBe(true)
  })

  it('Competência Itaú por vencimento: código já ativo em produção quando a vigência Itaú também está ativa e confirmada', () => {
    expect(ATIVACAO_EM_PRODUCAO_LIBERADA_COMPETENCIA_ITAU).toBe(true)
    const modo = resolverModoCompetenciaItau({ modoTeste: false, filtroVigenciaItauAtivo: true, itauIndeterminado: false })
    expect(modo).toEqual({ ativo: true })
  })

  it('em modo de TESTE sem override segue a produção; só override explícito desliga', async () => {
    expect((await resolverModoFiltroVigenciaSantander(opened.db, { modoTeste: true })).ativo).toBe(true)
    expect((await resolverModoFiltroVigenciaSantander(opened.db, { modoTeste: true, solicitacao: 'ativo' })).ativo).toBe(true)
    expect((await resolverModoFiltroVigenciaSantander(opened.db, { modoTeste: true, solicitacao: '' })).ativo).toBe(false)
  })
})
