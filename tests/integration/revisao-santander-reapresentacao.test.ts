import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { listarFaturasForaDosTotais } from '../../app/persistence/repositorio-documentos.js'
import { listarDocumentosOrganizados } from '../../app/application/documentos-historico.js'
import {
  aceitarCartoesSantanderIpc,
  decidirLinhaSantanderIpc,
  incorporarRevisaoSantanderIpc,
  obterRevisaoSantanderIpc
} from '../../app/application/revisao-santander-ipc.js'
import type { RevisaoSantanderIpc } from '../../app/application/ipc-contract.js'
import { CARTAO_A, CARTAO_B, construirFaturaSantanderRevisao, type OpcoesFaturaSinteticaRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/**
 * Proteção contra duplicação de fatura Santander JÁ incorporada por revisão humana quando ela é reapresentada (bytes diferentes ou extração melhor que
 * agora concilia). `cartaoObservado` continua na identidade financeira; a equivalência só é concedida com DUAS provas juntas (lançamentos sem cartão +
 * impressão documental); suspeita sem prova completa é RETIDA, nunca vira fato novo; nada já incorporado é alterado. Banco e documentos descartáveis.
 */
let tempDir: string
let opened: OpenedDatabase
let caminho: string
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-reapresentacao-santander-'))
  caminho = path.join(tempDir, 'aureon.db')
  opened = openDatabase(caminho)
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
})

const conta = (tabela: string) => opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${tabela}`).pluck().get() as number
let seq = 0
const chave = () => `chave-reap-${++seq}-${Math.random().toString(36).slice(2)}`
const processar = () => criarProcessadorComPromocaoAutomatica(opened.db)

async function importar(opcoes: OpcoesFaturaSinteticaRevisao, nome: string) {
  const resultado = await processar()(construirFaturaSantanderRevisao(opcoes), nome)
  if (!resultado.reconhecido || resultado.modelo !== 'fatura-santander' || !resultado.documentoFisicoId) throw new Error('fatura sintética deveria ser reconhecida')
  return { resultado, documentoFisicoId: resultado.documentoFisicoId }
}

const obter = async (id: string): Promise<RevisaoSantanderIpc> => (await obterRevisaoSantanderIpc(opened.db, id))!
const linhaDe = (r: RevisaoSantanderIpc, descricao: string) => r.linhas.find((l) => l.descricao === descricao)!

/**
 * A fatura retida (camada de texto perdeu um dígito) revisada e incorporada: LOJA DOIS = 250,00 e LOJA TRES no cartão decidido (padrão B, o cartão por ordem de
 * leitura que o subtotal impresso prova numa reapresentação corrigida; A = decisão HUMANA contrária à prova, o caso que a guarda de reapresentação protege).
 */
async function incorporarOriginal(opcoes: OpcoesFaturaSinteticaRevisao = {}, cartaoDaTresDecidido: string = CARTAO_B) {
  const { documentoFisicoId } = await importar({ valorLojaDois: '25,00', ...opcoes }, 'original.pdf')
  const revisao = await obter(documentoFisicoId)
  await decidirLinhaSantanderIpc(opened.db, { registroId: linhaDe(revisao, 'LOJA DOIS').registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: 250, cartao: null }, versaoEsperada: 0, chaveSolicitacao: chave() })
  // O valor da LOJA TRES também espera decisão (o VALOR TOTAL do cartão B não fecha com o dígito perdido): a pessoa o confirma e escolhe o cartão (B = ordem de leitura).
  await decidirLinhaSantanderIpc(opened.db, { registroId: linhaDe(revisao, 'LOJA TRES').registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: null, cartao: cartaoDaTresDecidido }, versaoEsperada: 0, chaveSolicitacao: chave() })
  expect(await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)).toMatchObject({ resultado: 'incorporada', itensCriados: 3 })
  return documentoFisicoId
}

const retrato = () => ({
  itens: opened.sqlite.prepare('SELECT * FROM item_proposto ORDER BY id').all(),
  entidades: opened.sqlite.prepare('SELECT * FROM entidade_definitiva ORDER BY id').all(),
  decisoes: opened.sqlite.prepare('SELECT * FROM santander_revisao_decisao ORDER BY registro_extraido_id').all(),
  historico: opened.sqlite.prepare('SELECT * FROM santander_revisao_decisao_historico ORDER BY id').all(),
  promocoes: opened.sqlite.prepare('SELECT * FROM santander_revisao_promocao ORDER BY documento_fisico_id').all()
})
const cartaoDaTres = () => (JSON.parse(opened.sqlite.prepare("SELECT payload_json FROM item_proposto WHERE payload_json LIKE '%LOJA TRES%'").pluck().get() as string) as { cartaoObservado: string }).cartaoObservado

describe('1–2 · fatura incorporada por revisão e reapresentada com bytes diferentes e extração corrigida (agora concilia sozinha)', () => {
  it('o subtotal impresso prova o cartão B e a revisão decidiu B: mesmo conteúdo financeiro = equivalência ordinária, sem fato novo e sem alterar nada', async () => {
    await incorporarOriginal()
    expect(cartaoDaTres()).toBe(CARTAO_B)
    const antes = retrato()

    const { resultado, documentoFisicoId } = await importar({ valorLojaDois: '250,00', bytesDiferentes: true }, 'corrigida.pdf')
    expect(resultado.reconciliacao).toBe('exata')
    expect((resultado as { reaproveitado?: boolean }).reaproveitado).toBe(true) // nada novo foi criado
    expect((resultado as { retidaPorPossivelReapresentacao?: boolean }).retidaPorPossivelReapresentacao).toBeUndefined()
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)
    expect(retrato()).toEqual(antes)
    const equivalencias = opened.sqlite.prepare("SELECT provenancia_json FROM registro_extraido WHERE provenancia_json LIKE '%\"equivalencia\"%'").pluck().all() as string[]
    expect(equivalencias.length).toBe(3)
    expect(equivalencias.every((p) => (JSON.parse(p) as { equivalencia: { criterio: string } }).equivalencia.criterio === 'snapshot')).toBe(true)
    expect((await listarFaturasForaDosTotais(opened.db)).has(documentoFisicoId)).toBe(false)
  })

  it('a nova extração PROVA o cartão B pelo subtotal e a revisão decidiu A (decisão humana contrária): mesmos lançamentos + mesma impressão documental = equivalente, sem fato novo e sem alterar nada', async () => {
    await incorporarOriginal({}, CARTAO_A)
    expect(cartaoDaTres()).toBe(CARTAO_A)
    const antes = retrato()

    // Fatura corrigida: concilia sozinha (250,00), bytes diferentes. Sem a proteção, "LOJA TRES" entraria de novo com o cartão B (chave diferente).
    const { resultado, documentoFisicoId } = await importar({ valorLojaDois: '250,00', bytesDiferentes: true }, 'corrigida.pdf')
    expect(resultado.reconciliacao).toBe('exata')
    expect((resultado as { reaproveitado?: boolean }).reaproveitado).toBe(true) // nada novo foi criado
    expect((resultado as { retidaPorPossivelReapresentacao?: boolean }).retidaPorPossivelReapresentacao).toBeUndefined()
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)
    expect(retrato()).toEqual(antes) // fatos, decisões, histórico e incorporação intactos
    expect(cartaoDaTres()).toBe(CARTAO_A)
    // A equivalência fica na proveniência do registro (evidência), apontando para o fato ORIGINAL — nunca encadeada.
    const equivalencias = opened.sqlite.prepare("SELECT provenancia_json FROM registro_extraido WHERE provenancia_json LIKE '%\"equivalencia\"%'").pluck().all() as string[]
    expect(equivalencias.length).toBe(3)
    expect(equivalencias.every((p) => (JSON.parse(p) as { equivalencia: { criterio: string } }).equivalencia.criterio === 'impressao-documental-sem-cartao')).toBe(true)
    expect((await listarFaturasForaDosTotais(opened.db)).has(documentoFisicoId)).toBe(false)
  })

  it('uma terceira apresentação da mesma fatura corrigida (outros bytes) continua equivalente aos fatos ORIGINAIS: nada se encadeia nem se acumula', async () => {
    await incorporarOriginal({}, CARTAO_A)
    await importar({ valorLojaDois: '250,00', bytesDiferentes: true }, 'corrigida.pdf')
    const antes = retrato()
    const terceira = await processar()(new Uint8Array([...construirFaturaSantanderRevisao({ valorLojaDois: '250,00', bytesDiferentes: true }), 0x0a]), 'corrigida-2.pdf')
    expect((terceira as { reaproveitado?: boolean }).reaproveitado).toBe(true)
    expect(retrato()).toEqual(antes)
  })
})

describe('3 · reimportação da mesma versão', () => {
  it('mesmos bytes do original incorporado e da reapresentação equivalente: reaproveitado, sem registro novo, sem reabrir revisão', async () => {
    await incorporarOriginal()
    await importar({ valorLojaDois: '250,00', bytesDiferentes: true }, 'corrigida.pdf')
    const registros = conta('registro_extraido')
    const antes = retrato()
    const original = await importar({ valorLojaDois: '25,00' }, 'original-de-novo.pdf')
    const corrigida = await importar({ valorLojaDois: '250,00', bytesDiferentes: true }, 'corrigida-de-novo.pdf')
    expect((original.resultado as { reaproveitado?: boolean }).reaproveitado).toBe(true)
    expect((corrigida.resultado as { reaproveitado?: boolean }).reaproveitado).toBe(true)
    expect(conta('registro_extraido')).toBe(registros)
    expect(retrato()).toEqual(antes)
  })
})

describe('4 · faturas diferentes com lançamentos parecidos: nada é eliminado', () => {
  it('outra fatura (outro vencimento, resumo e uma compra diferente) que compartilha duas compras: segue o fluxo normal e cria os seus próprios fatos', async () => {
    await incorporarOriginal()
    const { resultado } = await importar({ valorLojaDois: '250,00', outraTerceiraCompra: true, vencimento: '15/05/2026', bytesDiferentes: true }, 'outra-fatura.pdf')
    expect(resultado.reconciliacao).toBe('exata')
    expect((resultado as { retidaPorPossivelReapresentacao?: boolean }).retidaPorPossivelReapresentacao).toBeUndefined()
    expect(conta('item_proposto')).toBe(6)
    expect(conta('entidade_definitiva')).toBe(6)
  })

  it('lançamentos legitimamente idênticos DENTRO de um documento seguem distintos (multiconjunto): duas faturas incorporadas não se fundem por semelhança parcial', async () => {
    await incorporarOriginal()
    await importar({ valorLojaDois: '250,00', outraTerceiraCompra: true, vencimento: '15/05/2026', bytesDiferentes: true }, 'outra.pdf')
    const descricoes = opened.sqlite.prepare("SELECT json_extract(payload_json,'$.descricao') d FROM item_proposto ORDER BY id").pluck().all() as string[]
    expect(descricoes.filter((d) => d === 'LOJA UM')).toHaveLength(2) // uma compra por fatura: as duas existem
  })

  it('MESMA fatura impressa (cabeçalho e resumo iguais) com lançamentos diferentes: retida para análise, sem fato novo e sem tocar no incorporado', async () => {
    await incorporarOriginal()
    const antes = retrato()
    // Mesmos totais impressos (380,00), mas LOJA UM 120,00 e LOJA DOIS 230,00: concilia sozinha e NÃO é a mesma leitura da fatura incorporada.
    const { resultado, documentoFisicoId } = await importar({ valorLojaUm: '120,00', valorLojaDois: '230,00', bytesDiferentes: true }, 'mesma-impressao-outros-lancamentos.pdf')
    expect((resultado as { retidaPorPossivelReapresentacao?: boolean }).retidaPorPossivelReapresentacao).toBe(true)
    expect(conta('item_proposto')).toBe(3)
    expect(retrato()).toEqual(antes)
    expect((await listarFaturasForaDosTotais(opened.db)).get(documentoFisicoId)).toBe('possivel-reapresentacao')
    const historico = await listarDocumentosOrganizados(opened.db)
    expect(historico.find((d) => d.documentoFisicoId === documentoFisicoId)?.foraDosTotais).toEqual({ motivo: 'possivel-reapresentacao' })
  })

  it('MESMOS lançamentos mas cabeçalho diferente (vencimento), com a decisão humana divergente da prova: sem prova documental, retida para análise (nunca presumida nova nem equivalente)', async () => {
    await incorporarOriginal({}, CARTAO_A)
    const antes = retrato()
    const { resultado, documentoFisicoId } = await importar({ valorLojaDois: '250,00', vencimento: '15/05/2026', bytesDiferentes: true }, 'mesmos-lancamentos-outro-vencimento.pdf')
    expect((resultado as { retidaPorPossivelReapresentacao?: boolean }).retidaPorPossivelReapresentacao).toBe(true)
    expect(conta('item_proposto')).toBe(3)
    expect(retrato()).toEqual(antes)
    expect((await listarFaturasForaDosTotais(opened.db)).get(documentoFisicoId)).toBe('possivel-reapresentacao')
  })

  it('sem nenhuma fatura incorporada por revisão a proteção não existe: o fluxo normal é exatamente o de antes (fatura que concilia cria os seus fatos)', async () => {
    const { resultado } = await importar({ valorLojaDois: '250,00' }, 'normal.pdf')
    expect(resultado.reconciliacao).toBe('exata')
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)
    const { resultado: parecida } = await importar({ valorLojaDois: '250,00', vencimento: '15/05/2026', bytesDiferentes: true }, 'parecida.pdf')
    // Fatura normal já importada (não revisada): vale a equivalência financeira de sempre (mesmo conteúdo = mesmo fato), inalterada por esta fatia.
    expect((parecida as { reaproveitado?: boolean }).reaproveitado).toBe(true)
    expect(conta('item_proposto')).toBe(3)
  })
})

describe('revisão da reapresentação (ainda retida por divergência) contra a fatura já incorporada', () => {
  // A MESMA fatura impressa (cabeçalho e resumo iguais) já representada por um documento com lançamentos nos totais não
  // oferece revisão própria — a apresentação nova é só evidência. Nenhuma decisão (de cartão ou de valor) pode, portanto, criar fato novo nem conflito.
  it('mesma fatura impressa reapresentada (bytes diferentes, ainda divergente): a revisão dela não é oferecida e nada já incorporado muda', async () => {
    await incorporarOriginal()
    const antes = retrato()
    const { documentoFisicoId: id } = await importar({ valorLojaDois: '25,00', bytesDiferentes: true }, 'reapresentada.pdf')
    expect(await obterRevisaoSantanderIpc(opened.db, id)).toBeNull()
    await expect(decidirLinhaSantanderIpc(opened.db, { registroId: 1, tipo: 'rejeitada', campos: null, versaoEsperada: 0, chaveSolicitacao: chave() })).rejects.toThrow()
    expect(await incorporarRevisaoSantanderIpc(opened.db, id)).toEqual({ resultado: 'recusada', motivo: 'documento-nao-revisavel' })
    expect(retrato()).toEqual(antes)
    expect(cartaoDaTres()).toBe(CARTAO_B) // o fato já incorporado não foi modificado
  })
})

describe('5 · reinício e preservação', () => {
  it('depois de reiniciar, o original incorporado, a equivalência e a retenção continuam; reimportar não muda nada', async () => {
    await incorporarOriginal({}, CARTAO_A)
    await importar({ valorLojaDois: '250,00', bytesDiferentes: true }, 'corrigida.pdf')
    const retida = await importar({ valorLojaDois: '250,00', vencimento: '15/05/2026', bytesDiferentes: true }, 'retida.pdf')
    const antes = retrato()
    const registros = conta('registro_extraido')

    await closeDatabase(opened)
    opened = openDatabase(caminho)
    expect(retrato()).toEqual(antes)
    expect((await listarFaturasForaDosTotais(opened.db)).get(retida.documentoFisicoId)).toBe('possivel-reapresentacao')

    const denovo = await importar({ valorLojaDois: '250,00', vencimento: '15/05/2026', bytesDiferentes: true }, 'retida-de-novo.pdf')
    expect((denovo.resultado as { reaproveitado?: boolean }).reaproveitado).toBe(true)
    expect((denovo.resultado as { retidaPorPossivelReapresentacao?: boolean }).retidaPorPossivelReapresentacao).toBe(true) // a retenção aparece também no reaproveitamento
    expect(conta('registro_extraido')).toBe(registros)
    expect(retrato()).toEqual(antes)
  })
})

describe('6 · nenhuma duplicação nem perda financeira no conjunto', () => {
  it('contagem final: 3 fatos da fatura revisada, mais nenhum de suas reapresentações, e o total financeiro incorporado não muda', async () => {
    await incorporarOriginal()
    const total = () => opened.sqlite.prepare('SELECT SUM(valor_principal_centavos) FROM entidade_definitiva').pluck().get() as number
    const antes = total()
    await importar({ valorLojaDois: '250,00', bytesDiferentes: true }, 'a.pdf')
    await importar({ valorLojaDois: '25,00', bytesDiferentes: true }, 'b.pdf') // retida por divergência, sem proposta
    await importar({ valorLojaDois: '250,00', vencimento: '15/05/2026', bytesDiferentes: true }, 'c.pdf') // retida por possível reapresentação
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)
    expect(total()).toBe(antes)
  })
})
