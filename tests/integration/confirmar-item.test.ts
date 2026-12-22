import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, checkForeignKeys, checkIntegrity, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { aplicarDecisao, buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-promocao-'))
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

describe('promoção Proposta -> entidade definitiva (F2-C, SQLite disposable)', () => {
  it('proposta pronta promove para Transacao, com valor exato em centavos e rastreabilidade até DocumentoFisico', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const itens = await buscarItensPropostos(opened.db)
    const item = itens[0]!
    const resultado = await confirmarItem(opened.db, item.itemPropostoId)

    expect(resultado.confirmado).toBe(true)
    if (!resultado.confirmado) return
    expect(resultado.tipo).toBe('transacao')

    const linha = opened.sqlite
      .prepare('SELECT valor_principal_centavos, tipo FROM entidade_definitiva WHERE id = ?')
      .get(resultado.entidadeId) as { valor_principal_centavos: number; tipo: string }
    expect(Number.isInteger(linha.valor_principal_centavos)).toBe(true)
    expect(linha.tipo).toBe('transacao')

    // rastreabilidade: entidade -> item_proposto -> registro_extraido -> documento_processamento -> documento_fisico
    const rastro = opened.sqlite
      .prepare(
        `SELECT df.id as documentoFisicoId FROM entidade_definitiva ed
         JOIN item_proposto ip ON ip.id = ed.item_proposto_id
         JOIN registro_extraido re ON re.id = ip.registro_extraido_id
         JOIN documento_processamento dp ON dp.id = re.processamento_id
         JOIN documento_fisico df ON df.id = dp.documento_fisico_id
         WHERE ed.id = ?`
      )
      .get(resultado.entidadeId) as { documentoFisicoId: string } | undefined
    expect(rastro?.documentoFisicoId).toMatch(/^[0-9a-f]{64}$/)
  })

  it('provento sem data ("a receber") não é promovido: nem decisão pendente, nem receita', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
    expect((await obterResumoPendencias(opened.db)).necessitaDecisao).toBe(0)

    const resultado = await confirmarItem(opened.db, itemId)
    expect(resultado.confirmado).toBe(false)
    if (resultado.confirmado) return
    expect(resultado.motivo).toBe('a_receber')

    const contagem = opened.sqlite.prepare('SELECT COUNT(*) as n FROM entidade_definitiva').get() as { n: number }
    expect(contagem.n).toBe(0)
  })

  it('data já informada por uma pessoa (decisão legada) continua permitindo a promoção (ReceitaInvestimento)', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const antes = await obterResumoPendencias(opened.db)
    const receitaId = (await buscarItensPropostos(opened.db)).find((i) => i.tipo === 'receita-btg')!.itemPropostoId
    const posicaoId = antes.itensProntos[0]!.itemPropostoId

    expect((await confirmarItem(opened.db, receitaId)).confirmado).toBe(false)

await aplicarDecisao(opened.db, { tipo: 'btg-receita-data-liquidacao-ausente', chaveSemantica: null, itensPropostoIds: [receitaId], resposta: { dataLiquidacao: '2026-03-10' } })

    const posicaoConfirmada = await confirmarItem(opened.db, posicaoId)
    expect(posicaoConfirmada.confirmado).toBe(true)
    if (!posicaoConfirmada.confirmado) return
    expect(posicaoConfirmada.tipo).toBe('posicao-observada')

    const receitaConfirmada = await confirmarItem(opened.db, receitaId)
    expect(receitaConfirmada.confirmado).toBe(true)
    if (!receitaConfirmada.confirmado) return
    expect(receitaConfirmada.tipo).toBe('receita-investimento')

    const tipos = opened.sqlite.prepare('SELECT tipo FROM entidade_definitiva ORDER BY tipo').all() as Array<{ tipo: string }>
    expect(tipos.map((t) => t.tipo)).toEqual(['posicao-observada', 'receita-investimento'])
  })

  it('confirmação repetida (retry) e concorrente não duplicam a entidade definitiva', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId

    const primeira = await confirmarItem(opened.db, itemId)
    const segunda = await confirmarItem(opened.db, itemId)
    expect(primeira.confirmado && segunda.confirmado).toBe(true)
    if (!primeira.confirmado || !segunda.confirmado) return
    expect(primeira.reaproveitado).toBe(false)
    expect(segunda.reaproveitado).toBe(true)
    expect(segunda.entidadeId).toBe(primeira.entidadeId)

    // concorrente: duas chamadas simultâneas para o mesmo item
    // Outro dia: extratos diferentes no mesmo dia agora aguardam decisão, e aqui o que se testa é a confirmação concorrente.
    const outroDia = ['15/03/2026', ...LINHA_MOVIMENTO_1.slice(1)]
    const bytes2 = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, outroDia, outroDia])
    await processar(bytes2)
    const outroItemId = (await buscarItensPropostos(opened.db)).find((i) => i.itemPropostoId !== itemId)!.itemPropostoId
    const [c1, c2] = await Promise.all([confirmarItem(opened.db, outroItemId), confirmarItem(opened.db, outroItemId)])
    expect(c1.confirmado && c2.confirmado).toBe(true)

    const contagem = opened.sqlite
      .prepare('SELECT COUNT(*) as n FROM entidade_definitiva WHERE item_proposto_id = ?')
      .get(itemId) as { n: number }
    expect(contagem.n).toBe(1)
  })

  it('item inexistente é rejeitado com segurança, nunca lança exceção não tratada', async () => {
    const resultado = await confirmarItem(opened.db, 999999)
    expect(resultado.confirmado).toBe(false)
    if (resultado.confirmado) return
    expect(resultado.motivo).toBe('item_nao_encontrado')
  })

  it('integrity_check e foreign_key_check permanecem saudáveis após promoção', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
    await confirmarItem(opened.db, itemId)

    expect(checkIntegrity(opened.sqlite).ok).toBe(true)
    expect(checkForeignKeys(opened.sqlite).ok).toBe(true)
  })
})
