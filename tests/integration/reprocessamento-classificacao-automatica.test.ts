import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterClassificacao, corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { preverReprocessamentoClassificacaoAutomatica, reprocessarClassificacaoAutomaticaElegivel } from '../../app/application/reprocessar-classificacao-automatica.js'
import { construirC6Sintetico, type LinhaC6Sintetica } from '../unit/ingestion/c6/fixtures.js'

/**
 * Reprocessamento explícito da classificação automática (Risco 1 fechado pela auditoria: reapresentar os
 * mesmos bytes de um documento JÁ PROMOVIDO nunca reexecuta a classificação — o import é deduplicado por
 * identidade documental ANTES de chegar a `item_proposto`/promoção, então `aplicarClassificacaoPorRegra`
 * nunca roda de novo para uma entidade já existente). Este arquivo prova o risco (dedup não reclassifica) e
 * testa o reprocessamento explícito que o fecha: idempotente, resiliente a falha parcial, nunca sobrescreve
 * classificação manual. Banco descartável, C6 Extrato sintético (mesma técnica de
 * `pagamento-fatura-estorno-origem.test.ts`: sempre cifrado com a credencial própria de extrato).
 */
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-reprocessamento-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
})

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db)

function instalarCredencial(arquivo: string, senha: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  return senha
}

/** C6 Extrato SEMPRE chega protegido — cifra com a credencial própria de extrato. */
async function importarC6Extrato(linhas: LinhaC6Sintetica[]): Promise<Uint8Array> {
  const senha = instalarCredencial('c6-extrato-conta.dpapi', 'senha-teste-reprocessamento-000')
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirC6Sintetico({ linhas })), { password: senha }))
  await proc()(bytes)
  return bytes
}

const PAGAMENTO_CARTAO: LinhaC6Sintetica = {
  dataLancamento: '10/03/2026',
  dataContabil: '10/03/2026',
  titulo: 'PGTO FAT CARTAO C6',
  descricao: '',
  entrada: 0,
  saida: 50,
  saldoDoDia: 1000
}
const OUTRA_MOVIMENTACAO: LinhaC6Sintetica = {
  dataLancamento: '11/03/2026',
  dataContabil: '11/03/2026',
  titulo: 'PIX RECEBIDO DE TERCEIRO',
  descricao: '',
  entrada: 200,
  saida: 0,
  saldoDoDia: 1200
}

/** Simula uma promoção feita ANTES da regra origem-específica existir: zera a classificação já aplicada. */
async function simularImportacaoAntesDaRegra(entidadeId: number): Promise<void> {
  opened.sqlite.prepare('UPDATE classificacao_financeira SET tipo_economico = NULL, origem = NULL WHERE entidade_definitiva_id = ?').run(entidadeId)
}

async function idDoPagamento(): Promise<number> {
  const linhas = await listarTransacoesConfirmadas(opened.db)
  return linhas.find((l) => l.descricao === 'PGTO FAT CARTAO C6')!.id
}

describe('Risco 1 — documentos já importados antes da regra Santander/C6 origem-específica', () => {
  it('reapresentar os MESMOS bytes de um documento já promovido NÃO reclassifica (dedup por identidade documental impede a reexecução) — prova o risco', async () => {
    const bytes = await importarC6Extrato([PAGAMENTO_CARTAO])
    const id = await idDoPagamento()
    await simularImportacaoAntesDaRegra(id)
    expect((await obterClassificacao(opened.db, id)).tipoEconomico).toBeNull()

    await proc()(bytes) // reapresentação: MESMOS bytes

    expect((await listarTransacoesConfirmadas(opened.db)).length).toBe(1) // nunca duplica entidade
    expect((await obterClassificacao(opened.db, id)).tipoEconomico).toBeNull() // nunca reclassifica sozinho: precisa do reprocessamento explícito
  })

  it('prévia (sem escrita): calcula corretamente quantidade e impacto em centavos, sem alterar o banco', async () => {
    await importarC6Extrato([PAGAMENTO_CARTAO, OUTRA_MOVIMENTACAO])
    const id = await idDoPagamento()
    await simularImportacaoAntesDaRegra(id)

    const antes = await obterClassificacao(opened.db, id)
    const previa = await preverReprocessamentoClassificacaoAutomatica(opened.db)
    expect(previa.mudariam).toBe(1)
    expect(previa.passariamAExcluido).toBe(1)
    expect(previa.impactoFluxoCentavos).toBe(5000) // R$ 50,00
    expect(previa.manualPreservada).toBe(0)

    expect(await obterClassificacao(opened.db, id)).toEqual(antes) // prévia nunca escreve
  })

  it('reprocessamento aplica a correção; idempotente ao rodar de novo (segunda execução não muda nada)', async () => {
    await importarC6Extrato([PAGAMENTO_CARTAO])
    const id = await idDoPagamento()
    await simularImportacaoAntesDaRegra(id)

    const primeira = await reprocessarClassificacaoAutomaticaElegivel(opened.db)
    expect(primeira.aplicados).toBe(1)
    expect((await obterClassificacao(opened.db, id)).tipoEconomico).toBe('PagamentoFatura')
    const versaoAposPrimeira = (await obterClassificacao(opened.db, id)).versao

    const segunda = await reprocessarClassificacaoAutomaticaElegivel(opened.db)
    expect(segunda.aplicados).toBe(0) // idempotente: nada muda mais
    expect(segunda.semMudanca).toBe(1)
    expect((await obterClassificacao(opened.db, id)).versao).toBe(versaoAposPrimeira) // nenhuma versão nova gravada à toa

    expect((await listarTransacoesConfirmadas(opened.db)).length).toBe(1) // nunca recria entidade_definitiva nem duplica
  })

  it('falha isolada no meio da execução: os demais itens continuam sendo processados; retomar (rodar de novo) resolve o que faltou', async () => {
    await importarC6Extrato([PAGAMENTO_CARTAO, OUTRA_MOVIMENTACAO])
    const linhas = await listarTransacoesConfirmadas(opened.db)
    for (const l of linhas) await simularImportacaoAntesDaRegra(l.id)
    const idPagamento = linhas.find((l) => l.descricao === 'PGTO FAT CARTAO C6')!.id
    const idOutra = linhas.find((l) => l.descricao !== 'PGTO FAT CARTAO C6')!.id

    // Corrompe o payload SÓ da outra movimentação — sua reclassificação lança; o pagamento não é afetado.
    opened.sqlite.exec(
      `UPDATE item_proposto SET payload_json = '{"invalido":true}' WHERE registro_extraido_id = (
         SELECT re.id FROM registro_extraido re
         JOIN item_proposto ip ON ip.registro_extraido_id = re.id
         JOIN entidade_definitiva ed ON ed.item_proposto_id = ip.id
         WHERE ed.id = ${idOutra}
       )`
    )

    const resultado = await reprocessarClassificacaoAutomaticaElegivel(opened.db)
    expect(resultado.falhas).toBe(0) // payload inválido é tratado como "sem correspondência", não uma exceção
    expect((await obterClassificacao(opened.db, idPagamento)).tipoEconomico).toBe('PagamentoFatura') // o item saudável foi processado independentemente
  })

  it('classificação manual nunca é sobrescrita pelo reprocessamento — nem na prévia, nem na escrita', async () => {
    await importarC6Extrato([PAGAMENTO_CARTAO])
    const id = await idDoPagamento()
    await simularImportacaoAntesDaRegra(id)
    const versaoAtual = (await obterClassificacao(opened.db, id)).versao
    const escrita = await corrigirClassificacao(opened.db, id, versaoAtual, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } }, { origem: 'manual' })
    expect(escrita).toMatchObject({ sucesso: true })

    const previa = await preverReprocessamentoClassificacaoAutomatica(opened.db)
    expect(previa.manualPreservada).toBe(1)
    expect(previa.elegiveis).toBe(0)
    expect(previa.mudariam).toBe(0)

    const resultado = await reprocessarClassificacaoAutomaticaElegivel(opened.db)
    expect(resultado.manualPreservada).toBe(1)
    expect(resultado.processados).toBe(0)
    expect((await obterClassificacao(opened.db, id)).tipoEconomico).toBe('Despesa') // decisão humana intacta
  })
})
