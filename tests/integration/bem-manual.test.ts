import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import {
  cadastrarBemManualIpc,
  editarBemManualIpc,
  listarBensManuaisIpc,
  parseValorInformadoBem,
  removerBemManualIpc,
  validarCadastrarBemInput,
  validarEditarBemInput,
  validarRemoverBemInput
} from '../../app/application/bem-manual-ipc.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirBancoASintetico, LINHA_MOVIMENTO_1 } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Bem manual (requisito obrigatório da 1.0): cadastro idempotente, validação, edição com versão, remoção sem apagar, histórico,
 * persistência após reabrir o banco — e fronteira de domínio: é fonte SEPARADA, nunca soma nem altera nada documental.
 */
let tempDir: string
let opened: OpenedDatabase
const caminho = () => path.join(tempDir, 'aureon.db')

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-bem-manual-'))
  opened = openDatabase(caminho())
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows pode manter o handle por instantes; pasta descartável.
    }
  }
})

const apartamento = { chave: 'bem-apartamento-1', descricao: 'Apartamento centro', tipo: 'Imóvel', valor: '450.000,00', data: '2026-09-01' }
const carro = { chave: 'bem-carro-0001', descricao: 'Carro', tipo: 'Veículo', valor: '50000', data: '2026-09-02' }

describe('valor informado — nunca adivinha', () => {
  it.each([
    ['1.234,56', 123456],
    ['1234,56', 123456],
    ['1234.56', 123456],
    ['1234', 123400],
    ['R$ 10,5', 1050]
  ])('aceita %s', (texto, centavos) => expect(parseValorInformadoBem(texto)).toBe(centavos))
  it.each(['', 'abc', '1.2.3', '12,345', '-5', '5.500,'])('recusa "%s"', (texto) => expect(() => parseValorInformadoBem(texto)).toThrow())
})

describe('cadastro, leitura e idempotência', () => {
  it('cadastra, devolve o DTO sem id interno e calcula subtotal e participação no backend', async () => {
    const r1 = await cadastrarBemManualIpc(opened.db, apartamento)
    expect(r1).toMatchObject({ ok: true, reaproveitado: false })
    const r2 = await cadastrarBemManualIpc(opened.db, carro)
    expect(r2.ok).toBe(true)
    const lista = await listarBensManuaisIpc(opened.db)
    expect(lista.subtotalDeclarado).toBe('500000.00')
    const ap = lista.bens.find((b) => b.chave === apartamento.chave)!
    expect(ap).toMatchObject({ descricao: 'Apartamento centro', tipo: 'Imóvel', valor: '450000.00', data: '2026-09-01', estado: 'ativo', versao: 1, participacaoPercentual: 90 })
    expect(JSON.stringify(lista)).not.toMatch(/"id"|bem_id|valor_centavos/)
  })

  it('mesma chave + mesmos dados = reaproveitado (nunca duplica); mesma chave + dados diferentes = recusado', async () => {
    await cadastrarBemManualIpc(opened.db, apartamento)
    expect(await cadastrarBemManualIpc(opened.db, apartamento)).toMatchObject({ ok: true, reaproveitado: true })
    expect((await listarBensManuaisIpc(opened.db)).bens).toHaveLength(1)
    expect(await cadastrarBemManualIpc(opened.db, { ...apartamento, valor: '1,00' })).toEqual({ ok: false, motivo: 'chave-reutilizada-com-dados-diferentes' })
  })

  it('valida a fronteira: campos inválidos são recusados com o campo e nada é gravado', async () => {
    expect(await cadastrarBemManualIpc(opened.db, { ...apartamento, descricao: ' ' })).toEqual({ ok: false, motivo: 'campo-invalido', campo: 'descricao' })
    expect(await cadastrarBemManualIpc(opened.db, { ...apartamento, valor: 'abc' })).toEqual({ ok: false, motivo: 'campo-invalido', campo: 'valor' })
    expect(await cadastrarBemManualIpc(opened.db, { ...apartamento, data: '2026-13-40' })).toEqual({ ok: false, motivo: 'campo-invalido', campo: 'data' })
    expect(await cadastrarBemManualIpc(opened.db, { ...apartamento, chave: 'x' })).toEqual({ ok: false, motivo: 'campo-invalido', campo: 'chave' })
    expect(await listarBensManuaisIpc(opened.db)).toEqual({ bens: [], subtotalDeclarado: null })
    expect(validarCadastrarBemInput(null)).toMatchObject({ chave: '', valor: '' })
  })

  it('sem bens: subtotal ausente (null), nunca "0.00"', async () => {
    expect(await listarBensManuaisIpc(opened.db)).toEqual({ bens: [], subtotalDeclarado: null })
  })
})

describe('edição com versão, histórico e remoção auditada', () => {
  it('edita com controle otimista de versão e registra o histórico por campo; versão antiga é recusada', async () => {
    await cadastrarBemManualIpc(opened.db, apartamento)
    const editado = await editarBemManualIpc(opened.db, { chave: apartamento.chave, versaoEsperada: 1, valor: '480.000,00', data: '2026-10-01' })
    expect(editado).toMatchObject({ ok: true })
    if (!editado.ok) return
    expect(editado.bem).toMatchObject({ valor: '480000.00', data: '2026-10-01', versao: 2 })
    expect(editado.bem.historico.map((h) => h.rotulo)).toEqual(['registro', 'valor', 'data'])
    expect(editado.bem.historico[1]).toMatchObject({ anterior: '450000.00', novo: '480000.00', dinheiro: true })
    expect(await editarBemManualIpc(opened.db, { chave: apartamento.chave, versaoEsperada: 1, descricao: 'Outro' })).toEqual({ ok: false, motivo: 'versao-antiga' })
    // editar sem mudar nada não escreve nem sobe a versão
    const igual = await editarBemManualIpc(opened.db, { chave: apartamento.chave, versaoEsperada: 2, valor: '480000,00' })
    expect(igual).toMatchObject({ ok: true })
    if (igual.ok) expect(igual.bem.versao).toBe(2)
  })

  it('remover não apaga: vira "removido", sai do subtotal, mantém o histórico; remover/editar de novo é recusado', async () => {
    await cadastrarBemManualIpc(opened.db, apartamento)
    await cadastrarBemManualIpc(opened.db, carro)
    const removido = await removerBemManualIpc(opened.db, { chave: carro.chave, versaoEsperada: 1, motivo: 'vendido' })
    expect(removido).toMatchObject({ ok: true, subtotalDeclarado: '450000.00' })
    const lista = await listarBensManuaisIpc(opened.db)
    const c = lista.bens.find((b) => b.chave === carro.chave)!
    expect(c).toMatchObject({ estado: 'removido', motivoRemocao: 'vendido', participacaoPercentual: null })
    expect(c.historico.map((h) => h.rotulo)).toEqual(['registro', 'estado'])
    expect(lista.bens.find((b) => b.chave === apartamento.chave)!.participacaoPercentual).toBe(100)
    expect(await removerBemManualIpc(opened.db, { chave: carro.chave, versaoEsperada: 2, motivo: null })).toEqual({ ok: false, motivo: 'bem-removido' })
    expect(await editarBemManualIpc(opened.db, { chave: carro.chave, versaoEsperada: 2, descricao: 'X' })).toEqual({ ok: false, motivo: 'bem-removido' })
    expect(await editarBemManualIpc(opened.db, { chave: 'inexistente-1', versaoEsperada: 1, descricao: 'X' })).toEqual({ ok: false, motivo: 'nao-encontrado' })
    expect(validarEditarBemInput({ chave: 'a', versaoEsperada: 'x' }).versaoEsperada).toBe(-1)
    expect(validarRemoverBemInput({ chave: 'a', versaoEsperada: 3 })).toEqual({ chave: 'a', versaoEsperada: 3, motivo: null })
  })
})

describe('persistência e fronteira de domínio', () => {
  it('sobrevive ao fechar e reabrir o banco', async () => {
    await cadastrarBemManualIpc(opened.db, apartamento)
    await editarBemManualIpc(opened.db, { chave: apartamento.chave, versaoEsperada: 1, valor: '1,00' })
    await closeDatabase(opened)
    opened = openDatabase(caminho())
    const lista = await listarBensManuaisIpc(opened.db)
    expect(lista.bens).toHaveLength(1)
    expect(lista.bens[0]).toMatchObject({ valor: '1.00', versao: 2 })
    expect(lista.bens[0]!.historico).toHaveLength(2)
  })

  it('é fonte SEPARADA: cadastrar/editar/remover não cria nenhum fato documental nem toca em posições, transações ou receitas', async () => {
    const proc = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
    await proc(await construirBancoASintetico([[...LINHA_MOVIMENTO_1]]), 'extrato.xlsx')
    await proc(construirAtivosSintetico(), 'ativos.xls')
    const n = (t: string) => (opened.sqlite.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as { c: number }).c
    const antes = ['documento_fisico', 'item_proposto', 'entidade_definitiva', 'classificacao_financeira', 'receita_manual'].map(n)
    await cadastrarBemManualIpc(opened.db, apartamento)
    await editarBemManualIpc(opened.db, { chave: apartamento.chave, versaoEsperada: 1, valor: '2,00' })
    await removerBemManualIpc(opened.db, { chave: apartamento.chave, versaoEsperada: 2, motivo: null })
    expect(['documento_fisico', 'item_proposto', 'entidade_definitiva', 'classificacao_financeira', 'receita_manual'].map(n)).toEqual(antes)
  })

  it('origem é sempre "manual" (CHECK no banco): não dá para forjar um bem como documental', () => {
    expect(() =>
      opened.sqlite
        .prepare(`INSERT INTO bem_manual (descricao, tipo, valor_centavos, data_referencia, origem, estado, chave_solicitacao, versao, criado_em, atualizado_em) VALUES ('x','y',1,'2026-01-01','documental','ativo','chave-forjada-1',1,'t','t')`)
        .run()
    ).toThrow()
  })
})
