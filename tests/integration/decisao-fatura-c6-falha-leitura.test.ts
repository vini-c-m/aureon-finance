import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterFinanceiroMensal, listarMesesFinanceiroDisponiveis } from '../../app/application/financeiro-mensal.js'
import { consultarMovimentacoes, consultarCompetenciaC6Movimentacoes } from '../../app/application/consultas.js'
import { avaliarIndeterminacaoC6 } from '../../app/application/regime-leitura-santander.js'
import { declararCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * AUDITORIA — falha na leitura das decisões C6 (tabela corrompida/indisponível) com DUAS reemissões JÁ
 * declaradas equivalentes (uma escolhida). Home, Financeiro e Movimentações NUNCA podem voltar a somar as
 * duas reemissões, nem apresentar a ausência de C6 como zero confirmado.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-c6-falha-leitura-'))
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

function instalarCredencial(arquivo: string, senha: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  return senha
}

describe('AUDITORIA — falha na leitura das decisões C6 com reemissões já declaradas equivalentes', () => {
  it('Home, Financeiro e Movimentações: nenhuma tela soma as duas reemissões nem apresenta zero/cobertura confirmada', async () => {
    const senha = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-falha-leitura-c6-000')
    const bytesOriginais = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const bytes1 = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha }))
    const bytes2 = new Uint8Array([...new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha })), 0])

    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(bytes1)
    await proc(bytes2)
    const doc1 = identificarDocumentoFisico(bytes1).id
    const doc2 = identificarDocumentoFisico(bytes2).id

    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })

    // Confirma o estado ANTES da falha: sem duplicidade (só doc1 conta).
    const homeAntes = await obterResumoHome(opened.db)
    expect(homeAntes.saidasObservadas).toBe(1)
    expect(homeAntes.saidasValor).toBe('50.00')

    // Simula falha de leitura: as tabelas de decisão C6 ficam indisponíveis.
    opened.sqlite.exec('ALTER TABLE c6_fatura_competencia_decisao RENAME COLUMN estado TO estado_quebrado')

    const homeDepois = await obterResumoHome(opened.db)
    console.warn('[auditoria] Home após falha:', JSON.stringify({ saidasObservadas: homeDepois.saidasObservadas, saidasValor: homeDepois.saidasValor }))
    // NUNCA pode voltar a contar as duas reemissões (R$100,00) — nem apresentar R$0,00 como se fosse confirmado
    // SEM declarar a causa: a falha precisa ficar marcada como indeterminada (nunca "zero confirmado" silencioso).
    expect(homeDepois.saidasValor).not.toBe('100.00')
    expect(homeDepois.saidasObservadas).not.toBe(2)
    expect(homeDepois.competenciaC6Indeterminada).toBe(true)
    expect(homeDepois.insights).toEqual([]) // falha suprime insights, mesma disciplina de vigenciaSantander/competenciaItau

    const financeiro = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    console.warn(
      '[auditoria] Financeiro após falha:',
      JSON.stringify({ situacao: financeiro.despesasIdentificadas.situacao, total: financeiro.despesasIdentificadas.total, saidas: financeiro.fluxo.saidasValor })
    )
    expect(financeiro.fluxo.saidasValor).not.toBe('100.00')
    expect(financeiro.despesasIdentificadas.total).not.toBe('100.00')
    expect(financeiro.competenciaC6Indeterminada).toBe(true)
    expect(financeiro.comparativo).toEqual({ disponivel: false, motivo: 'competencia_c6_nao_confirmada' })
    // C6 é a ÚNICA fonte do mês: sem nada seguro para somar, a situação é `indisponivel` (nunca
    // `sem-movimentacoes` — isso seria declarar como fato confirmado uma ausência que não pôde ser verificada)
    // e `temCobertura` continua `true` (ausência de informação ≠ falso, "Semântica financeira").
    expect(financeiro.despesasIdentificadas.situacao).toBe('indisponivel')
    expect(financeiro.despesasIdentificadas.motivo).toBe('competencia-c6-nao-confirmada')
    expect(financeiro.despesasIdentificadas.total).toBeNull()
    expect(financeiro.temCobertura).toBe(true)

    const movimentacoes = await consultarMovimentacoes(opened.db, { ano: 2026, mes: 3 })
    console.warn('[auditoria] Movimentações após falha: quantidade =', movimentacoes.length)
    expect(movimentacoes.length).not.toBe(2) // nunca as duas reemissões juntas
    expect(movimentacoes.length).toBe(0) // falha exclui TODA compra C6 (fail-closed), nunca só a não-escolhida
    expect(await consultarCompetenciaC6Movimentacoes(opened.db)).toEqual({ indeterminado: true })
  })

  it('C6 falha COM outra instituição no mesmo mês: valores seguros de Banco A são preservados e identificados separadamente', async () => {
    const senha = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-falha-leitura-c6-multi-000')
    const bytesOriginais = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const bytes1 = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha }))
    const bytes2 = new Uint8Array([...new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha })), 0])

    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(bytes1)
    await proc(bytes2)
    // Banco A com uma saída de R$ 30,00 no MESMO mês (10/03/2026 é a competência da fatura C6 acima) — fonte
    // independente, sem qualquer regime de vigência/decisão sobre ela: deve permanecer confirmada mesmo com a
    // falha C6, nunca somada nem confundida com o valor C6.
    await proc(await construirBancoASintetico([['10/03/2026', 'Compra Despesa', 'X', '1', '-30,00', 'Saída']]))
    const doc1 = identificarDocumentoFisico(bytes1).id
    const doc2 = identificarDocumentoFisico(bytes2).id
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })

    opened.sqlite.exec('ALTER TABLE c6_fatura_competencia_decisao RENAME COLUMN estado TO estado_quebrado')

    const home = await obterResumoHome(opened.db)
    console.warn('[auditoria-multi] Home após falha:', JSON.stringify({ saidasObservadas: home.saidasObservadas, saidasValor: home.saidasValor }))
    // Só o Banco A é seguro (C6 excluído por completo) — nunca 0,00 (Banco A existe), nunca 80,00 (30 + 50 do
    // C6 excluído voltando a somar), nunca 100,00/130,00 (as duas reemissões somando de novo).
    expect(home.saidasObservadas).toBe(1)
    expect(home.saidasValor).toBe('30.00')
    expect(home.competenciaC6Indeterminada).toBe(true)

    const financeiro = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    console.warn(
      '[auditoria-multi] Financeiro após falha:',
      JSON.stringify({ situacao: financeiro.despesasIdentificadas.situacao, total: financeiro.despesasIdentificadas.total, saidas: financeiro.fluxo.saidasValor })
    )
    // Há movimentação segura no mês (Banco A): a situação é `cobertura-parcial` (nunca `indisponivel` — o
    // Banco A É seguro — e nunca `disponivel` — C6 continua incerto). O subtotal "Despesas identificadas"
    // continua `null` porque a saída Banco A não tem Tipo Econômico/prova de natureza atribuída neste banco
    // descartável (sem motor de regra treinado) — null aqui vem dessa ausência de prova, não da falha C6; o
    // total do FLUXO (Entradas/Saídas observadas, sem exigir prova de finalidade) é quem prova que o valor
    // do Banco A permanece confirmado e identificado à parte da incerteza C6.
    expect(financeiro.despesasIdentificadas.situacao).toBe('cobertura-parcial')
    expect(financeiro.despesasIdentificadas.motivo).toBe('competencia-c6-nao-confirmada')
    expect(financeiro.fluxo.saidasValor).toBe('30.00')
    expect(financeiro.competenciaC6Indeterminada).toBe(true)
    expect(financeiro.temCobertura).toBe(true)

    const movimentacoes = await consultarMovimentacoes(opened.db, { ano: 2026, mes: 3 })
    console.warn('[auditoria-multi] Movimentações após falha: quantidade =', movimentacoes.length)
    expect(movimentacoes.length).toBe(1) // só o Banco A — nunca as reemissões C6, nunca uma lista vazia
    expect(await consultarCompetenciaC6Movimentacoes(opened.db)).toEqual({ indeterminado: true })
  })

  it('C6 COMO ÚNICA FONTE do mês: falha na leitura não remove o mês do seletor sem aviso — sinal global declara meses C6 indeterminados', async () => {
    const senha = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-falha-leitura-c6-seletor-000')
    const bytesOriginais = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const bytes1 = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha }))
    const bytes2 = new Uint8Array([...new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha })), 0])

    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(bytes1)
    await proc(bytes2)
    const doc1 = identificarDocumentoFisico(bytes1).id
    const doc2 = identificarDocumentoFisico(bytes2).id
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })

    // ANTES da falha: março/2026 aparece no seletor (única evidência é a decisão C6) e o sinal global está limpo.
    const mesesAntes = await listarMesesFinanceiroDisponiveis(opened.db)
    expect(mesesAntes).toEqual(expect.arrayContaining([{ ano: 2026, mes: 3 }]))
    expect(await avaliarIndeterminacaoC6(opened.db)).toBe(false)

    opened.sqlite.exec('ALTER TABLE c6_fatura_competencia_decisao RENAME COLUMN estado TO estado_quebrado')

    // DEPOIS da falha: março/2026 some da lista (C6 era a ÚNICA evidência do mês — risco conhecido, sem solução
    // determinística de "inventar" o mês) — mas o sinal global (o que `main/index.ts` combina na resposta do
    // IPC `financeiro:mesesDisponiveis`) DECLARA que a leitura falhou, para o Financeiro nunca apresentar essa
    // lista reduzida como "todos os meses existentes confirmados".
    const mesesDepois = await listarMesesFinanceiroDisponiveis(opened.db)
    console.warn('[auditoria-seletor] meses após falha:', JSON.stringify(mesesDepois))
    expect(mesesDepois).not.toEqual(expect.arrayContaining([{ ano: 2026, mes: 3 }]))
    expect(await avaliarIndeterminacaoC6(opened.db)).toBe(true)
  })
})
