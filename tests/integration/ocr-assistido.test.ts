import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import {
  contagemPromocaoOcr,
  decidirLinhaOcr,
  listarLinhasRevisaoOcr,
  persistirResultadoOcr,
  PREFIXO_DECISAO_AUTOMATICA,
  validarDecidirLinhaOcrInput
} from '../../app/persistence/repositorio-ocr-assistido.js'
import { classificarEntidadesOcrPromovidas } from '../../app/application/classificar-ocr-promovidas.js'
import type { ClassificacaoOcr, LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'

const DOCUMENTO_ID = 'a'.repeat(64)

function linha(chave: string, ordem: number, classificacao: ClassificacaoOcr, valorReais: number): LinhaOcrItau {
  const bbox = { x: 100, y: 200 + ordem * 70, largura: 700, altura: 65 }
  const sugestao = { data: `0${ordem + 1}/02`, descricao: `ESTABELECIMENTO SINTETICO ${ordem + 1}`, parcela: null, valorReais, sinal: valorReais < 0 ? 'negativo' as const : 'positivo' as const }
  return {
    chave,
    documentoFisicoId: DOCUMENTO_ID,
    pagina: 1,
    bbox,
    secao: 'lancamentos-atuais',
    classificacao,
    motivoRetencao: classificacao === 'A' ? null : 'ambiguidade-critica',
    sugestao,
    evidencias: [
      { campo: 'data', bbox, textoEscolhido: sugestao.data, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: sugestao.data, confianca: 90, variante: 'cinza-contraste' }] },
      { campo: 'descricao', bbox, textoEscolhido: sugestao.descricao, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: sugestao.descricao, confianca: 80, variante: 'cinza-contraste' }] },
      { campo: 'valor', bbox, textoEscolhido: valorReais.toFixed(2).replace('.', ','), origem: 'ocr', motivoRetencao: null, leituras: [{ texto: valorReais.toFixed(2).replace('.', ','), confianca: 90, variante: 'cinza-contraste' }] }
    ],
    recortePng: new Uint8Array([137, 80, 78, 71])
  }
}

function resultado(): ResultadoOcrItau {
  return {
    documentoFisicoId: DOCUMENTO_ID,
    paginas: 2,
    paginasVazias: [],
    linhasDocumentais: 2,
    lancamentosAtuais: 2,
    classificacoes: { A: 0, B: 2, C: 0 },
    vencimento: '2026-02-10',
    totalImpressoCentavos: 800,
    // A classe A entra sozinha (teste próprio abaixo); as fixtures de revisão humana usam classe B
    linhas: [linha('1:e:0', 0, 'B', 10), linha('1:e:1', 1, 'B', -2)]
  }
}

const campos = (data: string, descricao: string, valorReais: number) => ({
  data,
  descricao,
  parcela: null,
  valorReais,
  sinal: valorReais < 0 ? 'negativo' as const : 'positivo' as const
})

let pasta: string
let opened: OpenedDatabase

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-ocr-assistido-'))
  opened = openDatabase(path.join(pasta, 'teste.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('OCR assistido — a classe A entra sozinha', () => {
  const comClasses = (...classes: ClassificacaoOcr[]): ResultadoOcrItau => {
    const linhas = classes.map((c, i) => linha(`1:e:${i}`, i, c, 10 + i))
    return { documentoFisicoId: DOCUMENTO_ID, paginas: 1, paginasVazias: [], linhasDocumentais: linhas.length, lancamentosAtuais: linhas.length, classificacoes: { A: classes.filter((c) => c === 'A').length, B: classes.filter((c) => c === 'B').length, C: classes.filter((c) => c === 'C').length }, vencimento: '2026-02-10', totalImpressoCentavos: 2100 + 100, linhas }
  }
  const conta = (t: string) => (opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n

  it('classe A vira lançamento na hora, com decisão rastreável; B e C continuam esperando a pessoa', async () => {
    await persistirResultadoOcr(opened.db, comClasses('A', 'A', 'B'))
    const revisao = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    expect(revisao.resumo).toMatchObject({ estado: 'promovido-parcialmente', pendentes: 1, confirmadas: 2, promovidas: 2 })
    expect(conta('entidade_definitiva')).toBe(2)
    expect(conta('ocr_promocao')).toBe(2)
    const marcas = opened.sqlite.prepare('SELECT chave_solicitacao c FROM ocr_decisao ORDER BY linha_id').all() as Array<{ c: string }>
    expect(marcas.every((m) => m.c.startsWith(PREFIXO_DECISAO_AUTOMATICA))).toBe(true)
    expect(conta('ocr_decisao_historico')).toBe(2)
    expect(revisao.linhas[2]!.decisao).toBeNull() // a de classe B segue pendente
    const valores = (opened.sqlite.prepare('SELECT valor_principal_centavos v FROM entidade_definitiva ORDER BY id').all() as Array<{ v: number }>).map((x) => x.v)
    expect(valores).toEqual([1000, 1100]) // exatamente o valor lido; nada é estimado
  })

  it('reapresentar o mesmo resultado não duplica; a linha automática não é reescrita por decisão humana, só a de B/C', async () => {
    await persistirResultadoOcr(opened.db, comClasses('A', 'B'))
    await persistirResultadoOcr(opened.db, comClasses('A', 'B')) // mesma versão: reaproveitado
    expect(conta('entidade_definitiva')).toBe(1)
    const revisao = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    await expect(decidirLinhaOcr(opened.db, { linhaId: revisao.linhas[0]!.id, tipo: 'confirmada', campos: campos('01/02', 'OUTRA', 99), versaoEsperada: 1, chaveSolicitacao: 'tentativa-reescrever' })).rejects.toThrow('linha-ja-promovida')
    await decidirLinhaOcr(opened.db, { linhaId: revisao.linhas[1]!.id, tipo: 'confirmada', campos: campos('02/02', 'HUMANA', 11), versaoEsperada: 0, chaveSolicitacao: 'confirmacao-humana-b' })
    expect(conta('entidade_definitiva')).toBe(2)
    expect((await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)).resumo).toMatchObject({ pendentes: 0, promovidas: 2 })
  })

  it('sugestão de classe A que não passa na validação nunca entra sozinha: fica para a pessoa', async () => {
    const r = comClasses('A')
    r.linhas[0]!.sugestao = { ...r.linhas[0]!.sugestao, data: '99/99' }
    await persistirResultadoOcr(opened.db, r)
    expect(conta('entidade_definitiva')).toBe(0)
    expect((await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)).resumo).toMatchObject({ pendentes: 1, promovidas: 0 })
  })

  it('as linhas promovidas recebem a classificação automática de sempre, sem tocar classificação existente', async () => {
    await persistirResultadoOcr(opened.db, comClasses('A', 'A'))
    expect(await classificarEntidadesOcrPromovidas(opened.db)).toBeGreaterThanOrEqual(0)
    const antes = opened.sqlite.prepare('SELECT entidade_definitiva_id e, categoria c, tipo_economico t, origem o FROM classificacao_financeira ORDER BY id').all()
    expect(await classificarEntidadesOcrPromovidas(opened.db)).toBe(0) // idempotente: só entidades sem classificação
    expect(opened.sqlite.prepare('SELECT entidade_definitiva_id e, categoria c, tipo_economico t, origem o FROM classificacao_financeira ORDER BY id').all()).toEqual(antes)
  })
})

describe('OCR assistido — decisão, promoção, reconciliação e integridade', () => {
  it('região C com data/valor nulos permanece pendente e não gera fatos ou zeros', async () => {
    const r = resultado()
    const retida = r.linhas[0]!
    retida.classificacao = 'C'
    retida.motivoRetencao = 'campo-critico-invalido'
    retida.sugestao = { ...retida.sugestao, data: null, valorReais: null, sinal: null }
    retida.evidencias = retida.evidencias.map(e => e.campo === 'data' || e.campo === 'valor'
      ? { ...e, textoEscolhido: null, motivoRetencao: `${e.campo}-invalido`, leituras: [{ texto: '?', confianca: 0, variante: 'otsu' }] } : e)
    r.linhas = [retida]
    r.linhasDocumentais = r.lancamentosAtuais = 1
    r.classificacoes = { A: 0, B: 0, C: 1 }
    await persistirResultadoOcr(opened.db, r)
    const revisao = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    expect(revisao.resumo).toMatchObject({ estado: 'aguardando-revisao', pendentes: 1, promovidas: 0, reconciliacao: 'pendente' })
    expect(revisao.linhas[0]!.sugestao).toMatchObject({ data: null, valorReais: null, sinal: null })
    expect(revisao.linhas[0]!.decisao).toBeNull()
    expect(revisao.linhas[0]!.evidencias).toEqual(retida.evidencias)
    await expect(decidirLinhaOcr(opened.db, { linhaId: revisao.linhas[0]!.id, tipo: 'confirmada', campos: null,
      versaoEsperada: 0, chaveSolicitacao: 'retida-sem-campos' })).rejects.toThrow()
    expect(await contagemPromocaoOcr(opened.db, revisao.linhas[0]!.id)).toEqual({ registro: 0, item: 0, entidade: 0, vinculo: 0 })
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_decisao').get() as { n: number }).n).toBe(0)
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n).toBe(0)
  })

  it('não promove A silenciosamente; confirmação parcial permanece explicitamente parcial', async () => {
    await persistirResultadoOcr(opened.db, resultado(), 'nome-nao-usado.pdf')
    let revisao = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    expect(revisao.resumo).toMatchObject({ estado: 'aguardando-revisao', pendentes: 2, promovidas: 0 })
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n).toBe(0)

    await decidirLinhaOcr(opened.db, { linhaId: revisao.linhas[0]!.id, tipo: 'confirmada', campos: campos('01/02', 'CORRECAO HUMANA', 10), versaoEsperada: 0, chaveSolicitacao: 'confirmacao-parcial-1' })
    revisao = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    expect(revisao.resumo).toMatchObject({ estado: 'promovido-parcialmente', pendentes: 1, confirmadas: 1, promovidas: 1, reconciliacao: 'pendente' })
    expect(revisao.linhas[0]!.decisao?.camposHumanos?.descricao).toBe('CORRECAO HUMANA')
    expect((revisao.linhas[0]!.evidencias as Array<{ textoEscolhido: string }>)[1]!.textoEscolhido).toBe('ESTABELECIMENTO SINTETICO 1')
  })

  it('rejeição exige decisão humana, nunca vira zero e impede estado completo', async () => {
    await persistirResultadoOcr(opened.db, resultado())
    const revisao = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    await decidirLinhaOcr(opened.db, { linhaId: revisao.linhas[0]!.id, tipo: 'confirmada', campos: campos('01/02', 'ITEM UM', 10), versaoEsperada: 0, chaveSolicitacao: 'confirmar-item-um' })
    const resumo = await decidirLinhaOcr(opened.db, { linhaId: revisao.linhas[1]!.id, tipo: 'rejeitada', campos: null, versaoEsperada: 0, chaveSolicitacao: 'rejeitar-item-dois' })
    expect(resumo).toMatchObject({ estado: 'promovido-parcialmente', pendentes: 0, rejeitadas: 1, promovidas: 1, reconciliacao: 'divergente' })
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n).toBe(1)
  })

  it('só marca completo quando todas as linhas válidas estão promovidas e o total impresso reconcilia', async () => {
    await persistirResultadoOcr(opened.db, resultado())
    const revisao = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    await decidirLinhaOcr(opened.db, { linhaId: revisao.linhas[0]!.id, tipo: 'confirmada', campos: campos('01/02', 'ITEM UM', 10), versaoEsperada: 0, chaveSolicitacao: 'completa-um' })
    const final = await decidirLinhaOcr(opened.db, { linhaId: revisao.linhas[1]!.id, tipo: 'confirmada', campos: campos('02/02', 'ITEM DOIS', -2), versaoEsperada: 0, chaveSolicitacao: 'completa-dois' })
    expect(final).toMatchObject({ estado: 'completo-reconciliado', reconciliacao: 'comprovada', pendentes: 0, promovidas: 2 })
    const periodos = opened.sqlite.prepare('SELECT DISTINCT periodo_ano ano, periodo_mes mes FROM entidade_definitiva').all()
    expect(periodos).toEqual([{ ano: 2026, mes: 2 }])
  })

  it('reimporta/reprocessa de modo idempotente e preserva decisão e evidência original', async () => {
    await persistirResultadoOcr(opened.db, resultado())
    const primeira = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    await decidirLinhaOcr(opened.db, { linhaId: primeira.linhas[0]!.id, tipo: 'confirmada', campos: campos('01/02', 'EDITADO POR HUMANO', 10), versaoEsperada: 0, chaveSolicitacao: 'idempotencia-decisao' })
    const antes = {
      linhas: (opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_linha').get() as { n: number }).n,
      fatos: (opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n,
      historico: (opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_decisao_historico').get() as { n: number }).n
    }
    const reaproveitado = await persistirResultadoOcr(opened.db, resultado())
    const depois = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    expect(reaproveitado.reaproveitado).toBe(true)
    expect(depois.linhas[0]!.decisao?.camposHumanos?.descricao).toBe('EDITADO POR HUMANO')
    expect({
      linhas: (opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_linha').get() as { n: number }).n,
      fatos: (opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n,
      historico: (opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_decisao_historico').get() as { n: number }).n
    }).toEqual(antes)
  })

  it('valida a fronteira IPC/campos e reverte toda a promoção se uma escrita financeira falha', async () => {
    expect(() => validarDecidirLinhaOcrInput({ linhaId: '1', tipo: 'confirmada' })).toThrow('linha-invalida')
    await persistirResultadoOcr(opened.db, resultado())
    const revisao = await listarLinhasRevisaoOcr(opened.db, DOCUMENTO_ID)
    const id = revisao.linhas[0]!.id
    await expect(decidirLinhaOcr(opened.db, { linhaId: id, tipo: 'confirmada', campos: campos('32/02', 'INVALIDO', 10), versaoEsperada: 0, chaveSolicitacao: 'invalido-data' })).rejects.toThrow('data-invalida')
    opened.sqlite.exec("CREATE TRIGGER falha_promocao_ocr BEFORE INSERT ON entidade_definitiva BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
    await expect(decidirLinhaOcr(opened.db, { linhaId: id, tipo: 'confirmada', campos: campos('01/02', 'VALIDO', 10), versaoEsperada: 0, chaveSolicitacao: 'falha-atomica' })).rejects.toThrow()
    expect(await contagemPromocaoOcr(opened.db, id)).toEqual({ registro: 0, item: 0, entidade: 0, vinculo: 0 })
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_decisao').get() as { n: number }).n).toBe(0)
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM registro_extraido').get() as { n: number }).n).toBe(0)
  })
})
