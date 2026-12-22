import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal, listarMesesFinanceiroDisponiveis } from '../../app/application/financeiro-mensal.js'
import {
  cadastrarMovimentacaoManual,
  cancelarMovimentacaoManual,
  editarMovimentacaoManual,
  historicoMovimentacaoManual,
  listarMovimentacoesManuais,
  marcarSaoDiferentes,
  MovimentacaoManualError
} from '../../app/application/movimentacao-manual.js'
import { MovimentacaoManualInvalidaError } from '../../app/domain/movimentacao-manual.js'
import { listarResumosDocumentos } from '../../app/persistence/repositorio-documentos.js'
import { construirC6Sintetico, type LinhaC6Sintetica } from '../unit/ingestion/c6/fixtures.js'

/**
 * M1/T1 — movimentação manual: entra no mês e na cadeia normal, é idempotente pela chave, nunca aparece como documento, vira "possivelmente já veio
 * no extrato" (fora dos totais) quando um extrato traz o mesmo lançamento e volta com "são diferentes". Banco descartável, documentos sintéticos pelo pipeline real.
 */
let tempDir: string
let opened: OpenedDatabase
const MARCO = { ano: 2026, mes: 3 }

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-mov-manual-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })

function instalarCredencial(arquivo: string, senha: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  return senha
}
const saida = (titulo: string, valor: number, data = '10/03/2026'): LinhaC6Sintetica => ({ dataLancamento: data, dataContabil: data, titulo, descricao: '', entrada: 0, saida: valor, saldoDoDia: 1000 })

async function importarExtratoC6(linhas: LinhaC6Sintetica[]) {
  const senha = instalarCredencial('c6-extrato-conta.dpapi', 'senha-teste-c6-extrato-000')
  await proc()(new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirC6Sintetico({ linhas })), { password: senha })))
}
const fluxo = async () => (await obterFinanceiroMensal(opened.db, MARCO)).fluxo
const nova = (chave: string, extra: Partial<{ descricao: string; valorCentavos: number; data: string; instituicao: string | null }> = {}) =>
  cadastrarMovimentacaoManual(opened.db, { chave, descricao: 'Mercado do bairro', valorCentavos: -5000, data: '2026-03-10', instituicao: 'C6', ...extra })

describe('Movimentação manual (M1/T1)', () => {
  it('cadastrada entra no mês como Saída pelo contrato canônico, com origem manual e histórico', async () => {
    const { avaliada, reaproveitada } = await nova('manual-1')
    expect(reaproveitada).toBe(false)
    expect(avaliada).toMatchObject({ possivelmenteJaVeioNoExtrato: false, linha: { estado: 'ativa', valorCentavos: -5000, instituicao: 'C6' } })
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 1, saidasValor: '50.00', entradasQuantidade: 0 })
    expect((opened.sqlite.prepare("SELECT origem FROM movimentacao_manual").get() as { origem: string }).origem).toBe('manual')
    expect((await historicoMovimentacaoManual(opened.db, 'manual-1')).map((h) => h.evento)).toEqual(['criada'])
  })

  it('valor positivo é Entrada; valor zero, data inválida e descrição vazia são recusados (nada é inferido)', async () => {
    await nova('manual-entrada', { valorCentavos: 12345, descricao: 'Reembolso' })
    expect(await fluxo()).toMatchObject({ entradasQuantidade: 1, entradasValor: '123.45', saidasQuantidade: 0 })
    await expect(nova('manual-zero', { valorCentavos: 0 })).rejects.toBeInstanceOf(MovimentacaoManualInvalidaError)
    await expect(nova('manual-data', { data: '2026-02-30' })).rejects.toBeInstanceOf(MovimentacaoManualInvalidaError)
    await expect(nova('manual-desc', { descricao: '   ' })).rejects.toBeInstanceOf(MovimentacaoManualInvalidaError)
  })

  it('a mesma chave não duplica (idempotência) e a cadeia não aparece na lista de documentos', async () => {
    await nova('manual-2')
    const outra = await nova('manual-2', { valorCentavos: -9999 })
    expect(outra.reaproveitada).toBe(true)
    expect(outra.avaliada.linha.valorCentavos).toBe(-5000)
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM movimentacao_manual').get() as { n: number }).n).toBe(1)
    expect((opened.sqlite.prepare("SELECT COUNT(*) n FROM entidade_definitiva").get() as { n: number }).n).toBe(1)
    expect((await listarResumosDocumentos(opened.db)).length).toBe(0)
  })

  it('extrato que JÁ trouxe o lançamento: a manual nasce "possivelmente já veio" e fora dos totais; o documental conta', async () => {
    await importarExtratoC6([saida('MERCADO TESTE', 50)])
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 1, saidasValor: '50.00' })
    const { avaliada } = await nova('manual-3')
    expect(avaliada.possivelmenteJaVeioNoExtrato).toBe(true)
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 1, saidasValor: '50.00' }) // não soma de novo
    expect((await historicoMovimentacaoManual(opened.db, 'manual-3')).map((h) => h.evento)).toEqual(['criada', 'possivelmente-ja-veio-no-extrato'])
  })

  it('extrato importado DEPOIS da manual: a manual passa a "possivelmente já veio" e sai dos totais; nada é apagado', async () => {
    await nova('manual-4')
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 1, saidasValor: '50.00' })
    await importarExtratoC6([saida('MERCADO TESTE', 50)])
    const [m] = await listarMovimentacoesManuais(opened.db)
    expect(m!.possivelmenteJaVeioNoExtrato).toBe(true)
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 1, saidasValor: '50.00' })
    expect((opened.sqlite.prepare("SELECT COUNT(*) n FROM entidade_definitiva WHERE excluida_em IS NOT NULL").get() as { n: number }).n).toBe(1) // oculta, não apagada
  })

  it('valor, data, sentido ou instituição diferentes NÃO coincidem', async () => {
    await importarExtratoC6([saida('MERCADO TESTE', 50)])
    await nova('manual-5a', { valorCentavos: -5001 })
    await nova('manual-5b', { data: '2026-03-11' })
    await nova('manual-5c', { valorCentavos: 5000, descricao: 'Estorno combinado' })
    await nova('manual-5d', { instituicao: 'Santander' })
    expect((await listarMovimentacoesManuais(opened.db)).some((m) => m.possivelmenteJaVeioNoExtrato)).toBe(false)
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 4 }) // 1 do extrato + 3 manuais de saída (a de entrada soma em Entradas)
  })

  it('"são diferentes" reinclui a manual nos totais e a coincidência não volta', async () => {
    await importarExtratoC6([saida('MERCADO TESTE', 50)])
    const { avaliada } = await nova('manual-6')
    expect(avaliada.possivelmenteJaVeioNoExtrato).toBe(true)
    const depois = await marcarSaoDiferentes(opened.db, { chave: 'manual-6', versao: avaliada.linha.versao })
    expect(depois.possivelmenteJaVeioNoExtrato).toBe(false)
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 2, saidasValor: '100.00' })
    await importarExtratoC6([saida('MERCADO TESTE', 50), saida('OUTRO', 7)]) // novo documento: não reavalia quem já foi decidido
    expect((await listarMovimentacoesManuais(opened.db))[0]!.possivelmenteJaVeioNoExtrato).toBe(false)
    await expect(marcarSaoDiferentes(opened.db, { chave: 'manual-6', versao: 1 })).rejects.toBeInstanceOf(MovimentacaoManualError)
  })

  it('cancelar exige motivo, tira do mês sem apagar e guarda histórico; versão velha é conflito', async () => {
    const { avaliada } = await nova('manual-7')
    await expect(cancelarMovimentacaoManual(opened.db, { chave: 'manual-7', versao: avaliada.linha.versao, motivo: '  ' })).rejects.toBeInstanceOf(MovimentacaoManualInvalidaError)
    await expect(cancelarMovimentacaoManual(opened.db, { chave: 'manual-7', versao: 99, motivo: 'lancei errado' })).rejects.toMatchObject({ codigo: 'conflito-versao' })
    const cancelada = await cancelarMovimentacaoManual(opened.db, { chave: 'manual-7', versao: avaliada.linha.versao, motivo: 'lancei errado' })
    expect(cancelada.linha).toMatchObject({ estado: 'cancelada', cancelamentoMotivo: 'lancei errado' })
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 0 })
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM movimentacao_manual').get() as { n: number }).n).toBe(1)
    expect((await historicoMovimentacaoManual(opened.db, 'manual-7')).map((h) => h.evento)).toEqual(['criada', 'cancelada'])
    await expect(cancelarMovimentacaoManual(opened.db, { chave: 'manual-7', versao: 2, motivo: 'de novo' })).rejects.toMatchObject({ codigo: 'ja-cancelada' })
  })

  it('editar cancela a anterior ("editada") e registra a nova ligada a ela; só a nova conta no mês', async () => {
    const { avaliada } = await nova('manual-8')
    const nova8 = await editarMovimentacaoManual(opened.db, { chave: 'manual-8', versao: avaliada.linha.versao, chaveNova: 'manual-8b', descricao: 'Mercado do bairro', valorCentavos: -5500, data: '2026-03-10', instituicao: 'C6' })
    expect(nova8.linha).toMatchObject({ valorCentavos: -5500, estado: 'ativa', substituiId: avaliada.linha.id })
    expect(await fluxo()).toMatchObject({ saidasQuantidade: 1, saidasValor: '55.00' })
    expect((await historicoMovimentacaoManual(opened.db, 'manual-8')).map((h) => h.evento)).toEqual(['criada', 'cancelada'])
    expect((await historicoMovimentacaoManual(opened.db, 'manual-8b')).map((h) => h.evento)).toEqual(['criada-substituindo'])
  })

  it('um mês que só tem movimentação manual é selecionável e mostra a manual', async () => {
    await nova('manual-9', { data: '2026-05-04' })
    expect(await listarMesesFinanceiroDisponiveis(opened.db)).toContainEqual({ ano: 2026, mes: 5 })
    expect((await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 5 })).fluxo).toMatchObject({ saidasQuantidade: 1 })
  })
})
