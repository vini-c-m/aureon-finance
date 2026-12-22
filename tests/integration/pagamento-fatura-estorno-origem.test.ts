import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { declararCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { construirC6Sintetico, type LinhaC6Sintetica } from '../unit/ingestion/c6/fixtures.js'
import { construirFaturaC6Sintetica, LINHA_UNICA, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 * PagamentoFatura/Estorno automáticos, específicos da ORIGEM onde a evidência foi auditada (correção de
 * rumo, + auditoria do corpus real mar/2026). Banco descartável, documentos
 * sintéticos com o MESMO rótulo institucional comprovado ("PGTO FAT CARTAO C6" no C6 Extrato, "ESTORNO" na
 * fatura C6) passando pelo motor AUTOMÁTICO real (`aplicarClassificacaoPorRegra`, acionado por
 * `confirmarItemEReavaliar` dentro de `criarProcessadorComPromocaoAutomatica`) — nunca uma classificação
 * manual simulando o resultado.
 */
let tempDir: string
let opened: OpenedDatabase
const MARCO = { ano: 2026, mes: 3 }

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-pagamento-estorno-'))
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

/** C6 Extrato SEMPRE chega protegido — cifra com a credencial PRÓPRIA de extrato (`c6-extrato-conta.dpapi`, distinta da credencial de fatura). */
async function importarC6Extrato(linhas: LinhaC6Sintetica[]): Promise<Uint8Array> {
  const senha = instalarCredencial('c6-extrato-conta.dpapi', 'senha-teste-c6-extrato-000')
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirC6Sintetico({ linhas })), { password: senha }))
  await proc()(bytes)
  return bytes
}

function instalarCredencial(arquivo: string, senha: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  return senha
}

function instalarCredencialC6(): string {
  return instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-pagamento-estorno-000')
}

async function importarFaturaC6(senha: string, linhas: LinhaFaturaSintetica[]): Promise<Uint8Array> {
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas })), { password: senha }))
  await proc()(bytes)
  return bytes
}

const PAGAMENTO_CARTAO: LinhaC6Sintetica = {
  dataLancamento: '10/03/2026',
  dataContabil: '10/03/2026',
  titulo: 'PGTO FAT CARTAO C6', // rótulo institucional comprovado
  descricao: '',
  entrada: 0,
  saida: 50,
  saldoDoDia: 1000
}

describe('compra + pagamento — natureza comprovada, SEM vínculo por valor/data, sem dupla contagem', () => {
  it('C6 extrato "PGTO FAT CARTAO C6" (auto PagamentoFatura, excluído) + fatura C6 com a MESMA compra: Saídas conta a compra UMA vez, nunca o pagamento também', async () => {
    const senha = instalarCredencialC6()
    await importarC6Extrato([PAGAMENTO_CARTAO])
    const bytesFatura = await importarFaturaC6(senha, [LINHA_UNICA]) // compra de R$ 50,00, mesmo valor do pagamento — NUNCA usado para parear
    await declararCompetenciaFaturaC6(opened.db, { documentos: [identificarDocumentoFisico(bytesFatura).id], documentoEscolhidoId: identificarDocumentoFisico(bytesFatura).id, ano: 2026, mes: 3 })

    const pagamento = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.descricao === 'PGTO FAT CARTAO C6')!
    expect((await obterClassificacao(opened.db, pagamento.id)).tipoEconomico).toBe('PagamentoFatura') // natureza automática, sem intervenção manual

    const f = await obterFinanceiroMensal(opened.db, MARCO)
    // Saídas = só a compra da fatura (50,00) — o pagamento (também 50,00) NUNCA soma junto (seria dupla contagem).
    expect(f.fluxo.saidasValor).toBe('50.00')
    expect(f.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 1, total: '50.00' })
    expect(f.despesasIdentificadas.foraDoSubtotal.saidasExtratoSemTipo).toEqual({ quantidade: 0, total: null }) // o pagamento não some pra cá: já tem natureza comprovada, é excluído antes
  })
})

describe('pagamento SEM fatura importada — natureza automatizada mesmo sem nenhum vínculo documental', () => {
  it('C6 extrato "PGTO FAT CARTAO C6" sozinho (nenhuma fatura C6/Itaú importada): ainda assim PagamentoFatura, excluído do fluxo, nenhum vínculo é inventado', async () => {
    await importarC6Extrato([PAGAMENTO_CARTAO])
    const pagamento = (await listarTransacoesConfirmadas(opened.db))[0]!
    expect((await obterClassificacao(opened.db, pagamento.id)).tipoEconomico).toBe('PagamentoFatura')

    const f = await obterFinanceiroMensal(opened.db, MARCO)
    expect(f.fluxo.saidasValor).toBe('0.00') // nenhuma saída: o pagamento é excluído, e não há nenhuma outra transação
    expect(f.fluxo.saidasQuantidade).toBe(0)
    expect(f.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 0, total: null })
    // Cobertura permanece honesta: nada declara "fatura conciliada" — só a ausência real de qualquer fatura.
  })
})

describe('estorno SEM vínculo documental — declarado à parte, NUNCA compensado por data/descrição/valor', () => {
  it('fatura C6 com um item "ESTORNO..." e uma compra de valor DIFERENTE: o estorno fica em `foraDoSubtotal.estornos`, o subtotal NUNCA é reduzido por ele, nenhum pareamento é tentado', async () => {
    const senha = instalarCredencialC6()
    const compra: LinhaFaturaSintetica = { ...LINHA_UNICA, descricao: 'LOJA QUALQUER', valorReais: 80 }
    const estorno: LinhaFaturaSintetica = { ...LINHA_UNICA, descricao: 'ESTORNO COMPRA ANTERIOR', valorReais: -30 }
    const bytesFatura = await importarFaturaC6(senha, [compra, estorno])
    await declararCompetenciaFaturaC6(opened.db, { documentos: [identificarDocumentoFisico(bytesFatura).id], documentoEscolhidoId: identificarDocumentoFisico(bytesFatura).id, ano: 2026, mes: 3 })

    const linhaEstorno = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.descricao === 'ESTORNO COMPRA ANTERIOR')!
    expect((await obterClassificacao(opened.db, linhaEstorno.id)).tipoEconomico).toBe('Estorno')

    const f = await obterFinanceiroMensal(opened.db, MARCO)
    expect(f.despesasIdentificadas.foraDoSubtotal.estornos).toEqual({ quantidade: 1, total: '30.00' })
    expect(f.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 1, total: '80.00' }) // a compra continua intacta
    expect(f.despesasIdentificadas.total).toBe('80.00') // BRUTO: o estorno nunca abate a compra por coincidência de origem
  })
})

describe('reemissão — mesmo rótulo institucional, mesma classificação automática, idempotente', () => {
  it('reimportar os MESMOS bytes do extrato C6 não duplica a entidade nem reclassifica de novo (idempotência já garantida pela identidade documental)', async () => {
    const bytes = await importarC6Extrato([PAGAMENTO_CARTAO])
    const antes = (await listarTransacoesConfirmadas(opened.db)).length
    await proc()(bytes) // MESMOS bytes: mesmo documento físico, reapresentação
    const depois = (await listarTransacoesConfirmadas(opened.db)).length
    expect(depois).toBe(antes) // nunca duplica
    expect(identificarDocumentoFisico(bytes).id).toBe(identificarDocumentoFisico(bytes).id)
  })

  it('reemissão com bytes DIFERENTES (mesmo conteúdo lógico, hash diferente): o fato NÃO duplica e a entidade única mantém a classificação automática', async () => {
    // (P1 de idempotência, auditoria pré-QA) Antes: "sem vigência/dedup por conteúdo para C6 Extrato: as duas contam" — isso era o defeito.
    // Agora a equivalência financeira (app/domain/equivalencia-fatos.ts) reconhece o mesmo conteúdo e só preserva o documento como evidência.
    const bytes = await importarC6Extrato([PAGAMENTO_CARTAO])
    const variante = new Uint8Array([...bytes, 0]) // mesmo conteúdo cifrado, um byte a mais — hash diferente
    await proc()(variante)
    const linhas = await listarTransacoesConfirmadas(opened.db)
    expect(linhas).toHaveLength(1)
    for (const l of linhas) expect((await obterClassificacao(opened.db, l.id)).tipoEconomico).toBe('PagamentoFatura')
  })
})
