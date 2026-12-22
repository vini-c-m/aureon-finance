import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { classificarPosicaoPatrimonialComAprendizadoIpc } from '../../app/application/classificacao-patrimonial-manual-ipc.js'
import { obterAtivosSemClassificacao } from '../../app/application/ativos-sem-classificacao.js'
import { importarTaxonomiaPatrimonial } from '../../app/persistence/repositorio-taxonomia-patrimonial.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'

/** S8 — fila de ativos sem classificação e proposta de confirmação única. Fixtures 100% sintéticas. */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-fila-sem-classificacao-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* handle do SQLite no Windows */
    }
  }
})

const FII = { categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário' }
const ACOES = { categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }

/** Planilha Ativos sintética (mesma estrutura HTML dos exemplares reais, colunas da variante com Operação/Corretora). */
function ativosHtml(linhas: Array<{ ativo: string; setor: string; total: string }>): Uint8Array {
  const cab = '<th>Ativo</th><th>Qtd</th><th>Preço médio</th><th>Preço de aquisição</th><th>Operação</th><th>Corretora</th><th>Opção</th><th>Total investido</th><th>Preço atual</th><th>Total atual</th><th>Ganho</th><th>% Ganho</th><th>Setor</th>'
  const tr = (l: { ativo: string; setor: string; total: string }) =>
    `<tr><td>${l.ativo}</td><td>10</td><td>R$ 10,00</td><td>R$ 10,00</td><td>Comprado</td><td>(Todas)</td><td></td><td>R$ 100,00</td><td>R$ 10,00</td><td>R$ ${l.total}</td><td>R$ 0,00</td><td>0,00 %</td><td>${l.setor}</td></tr>`
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><meta http-equiv="content-type" content="application/vnd.ms-excel; charset=UTF-8"><head></head><body><div class="Section1"><table><thead><tr>${cab}</tr></thead><tbody>${linhas.map(tr).join('')}<tr><td>${linhas.length} ativos</td><td></td><td>Total:</td><td></td><td></td><td></td><td></td><td>R$ 0,00</td><td></td><td>R$ 0,00</td><td>R$ 0,00</td><td>0,00 %</td><td></td></tr></tbody></table></div></body></html>`
  return new TextEncoder().encode(html)
}

async function importarAtivos(linhas: Array<{ ativo: string; setor: string; total: string }>): Promise<void> {
  await criarProcessadorComPersistencia(opened.db)(ativosHtml(linhas))
  for (const i of (await buscarItensPropostos(opened.db)).filter((x) => x.tipo === 'posicao-ativos')) await confirmarItem(opened.db, i.itemPropostoId)
}
async function importarBtgAcao(codigo: string): Promise<void> {
  await criarProcessadorComPersistencia(opened.db)(await construirBtgSintetico({ linhasPosicao: [{ codigo, acao: 'FUNDO TESTE', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }], incluirReceita: false }))
  const item = (await buscarItensPropostos(opened.db)).filter((x) => x.tipo === 'posicao-btg').at(-1)!
  await confirmarItem(opened.db, item.itemPropostoId)
}
const idAtivos = (nome: string): number => opened.sqlite.prepare("SELECT ed.id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id WHERE ip.tipo = 'posicao-ativos' AND json_extract(ed.payload_json, '$.ativo') = ?").pluck().get(nome) as number
async function classificar(id: number, par: { categoria: string; subcategoria: string }): Promise<void> {
  const versao = (opened.sqlite.prepare('SELECT COALESCE((SELECT versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?), 0)').pluck().get(id) as number) ?? 0
  const r = await classificarPosicaoPatrimonialComAprendizadoIpc(opened.db, { entidadeDefinitivaId: id, versaoEsperada: versao, categoria: par.categoria, subcategoria: par.subcategoria })
  expect(r.sucesso).toBe(true)
}

describe('fila de ativos sem classificação', () => {
  it('agrupa por ATIVO: o mesmo código em Ativos e no BTG é um item só, com as duas fontes; classificado some da fila', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [FII, ACOES])
    await importarAtivos([{ ativo: 'ZZZZ11', setor: 'Outros', total: '100,00' }, { ativo: 'Fundo Exemplo Sem Codigo', setor: 'Fundo Multimercado', total: '50,00' }])
    await importarBtgAcao('ZZZZ11')
    const fila = await obterAtivosSemClassificacao(opened.db)
    expect(fila.estado).toBe('ok')
    const z = fila.ativos.find((a) => a.rotulo.toLowerCase() === 'zzzz11')!
    expect(z).toMatchObject({ fontes: ['Ativos', 'BTG'], ocorrencias: 2 })
    expect(fila.ativos).toHaveLength(2)

    await classificar(z.entidadeReferenciaId, FII) // uma decisão: vale para as DUAS ocorrências
    const depois = await obterAtivosSemClassificacao(opened.db)
    expect(depois.ativos.map((a) => a.rotulo.toLowerCase())).toEqual(['fundo exemplo sem codigo'])
  })

  it('proposta de FII: só com >= 2 outros códigos JÁ classificados com o mesmo tipo declarado e o MESMO par; nunca aplicada sozinha', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [FII, ACOES])
    await importarAtivos([
      { ativo: 'AAAA11', setor: 'Papeis', total: '10,00' },
      { ativo: 'BBBB11', setor: 'Papeis', total: '10,00' },
      { ativo: 'CCCC11', setor: 'Papeis', total: '10,00' },
      { ativo: 'DDDD11', setor: 'Papeis', total: '10,00' },
      { ativo: 'EEEE11', setor: 'Lajes Corporativas', total: '10,00' },
      { ativo: 'FFFF4', setor: 'Papeis', total: '10,00' }
    ])
    // sem nenhuma evidência classificada: nenhuma proposta
    expect((await obterAtivosSemClassificacao(opened.db)).propostas).toEqual([])
    await classificar(idAtivos('AAAA11'), FII)
    expect((await obterAtivosSemClassificacao(opened.db)).propostas).toEqual([]) // só 1 código: pouco
    await classificar(idAtivos('BBBB11'), FII)

    const fila = await obterAtivosSemClassificacao(opened.db)
    expect(fila.propostas).toHaveLength(1)
    const p = fila.propostas[0]!
    expect(p).toMatchObject({ categoria: FII.categoria, subcategoria: FII.subcategoria })
    expect(p.evidencia).toContain('Papeis')
    const rotulosProposta = p.ativos.map((ref) => fila.ativos.find((a) => a.ref === ref)!.rotulo).sort()
    expect(rotulosProposta).toEqual(['CCCC11', 'DDDD11']) // mesmo tipo ("Papeis") e código em 11; EEEE11 (outro tipo, sem evidência) e FFFF4 (não é 11) ficam de fora
    // nada foi aplicado sozinho
    expect(fila.ativos.map((a) => a.rotulo).sort()).toEqual(['CCCC11', 'DDDD11', 'EEEE11', 'FFFF4'])
  })

  it('evidência divergente (peers em pares diferentes) não propõe nada', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [FII, ACOES])
    await importarAtivos([
      { ativo: 'AAAA11', setor: 'Papeis', total: '10,00' },
      { ativo: 'BBBB11', setor: 'Papeis', total: '10,00' },
      { ativo: 'CCCC11', setor: 'Papeis', total: '10,00' }
    ])
    await classificar(idAtivos('AAAA11'), FII)
    await classificar(idAtivos('BBBB11'), ACOES)
    expect((await obterAtivosSemClassificacao(opened.db)).propostas).toEqual([])
  })

  it('confirmar a proposta (a decisão que a pessoa toma, ativo a ativo) classifica e esvazia a fila; a decisão vale também para o BTG do mesmo código', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [FII, ACOES])
    await importarAtivos([
      { ativo: 'AAAA11', setor: 'Papeis', total: '10,00' },
      { ativo: 'BBBB11', setor: 'Papeis', total: '10,00' },
      { ativo: 'CCCC11', setor: 'Papeis', total: '10,00' }
    ])
    await importarBtgAcao('CCCC11')
    await classificar(idAtivos('AAAA11'), FII)
    await classificar(idAtivos('BBBB11'), FII)
    const fila = await obterAtivosSemClassificacao(opened.db)
    // o BTG não tem tipo "Papeis": a evidência do BTG ("Fundos Listados"/classe do bloco) não existe aqui — a proposta exige TODAS as ocorrências com evidência
    expect(fila.propostas).toEqual([])
    const c = fila.ativos.find((a) => a.rotulo.toLowerCase() === 'cccc11')!
    expect(c.fontes).toEqual(['Ativos', 'BTG'])
  })

  it('falha de leitura é estado próprio, nunca "nenhum ativo sem classificação"', async () => {
    opened.sqlite.pragma('foreign_keys = OFF')
    opened.sqlite.exec('ALTER TABLE entidade_definitiva RENAME TO entidade_definitiva_quebrada')
    const fila = await obterAtivosSemClassificacao(opened.db)
    expect(fila).toEqual({ estado: 'erro', ativos: [], propostas: [] })
  })
})
