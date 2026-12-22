import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { obterClassificacao, corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarRegras } from '../../app/persistence/repositorio-regras.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Organização financeira: uma Transacao válida sem
 * Categoria/Tipo Econômico nunca deve aparecer como duplo vazio quando
 * direção/meio são observáveis. Cobre exatamente os cenários pedidos:
 * PIX entrada/saída, meio desconhecido, direção pelo valor, Tipo/
 * Categoria permanecem `null` no domínio, apresentação nunca inventa
 * finalidade, Categoria/Tipo existentes prevalecem, nenhuma Pendência é
 * criada.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-apresentacao-movimentacao-'))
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

function linhaBancoA(descricao: string, valor: string, direcao: 'Entrada' | 'Saída') {
  return ['02/03/2026', descricao, 'Detalhe Teste', '12345', valor, direcao] as const
}

async function confirmarUnica(db: OpenedDatabase['db'], descricao: string, valor: string, direcao: 'Entrada' | 'Saída') {
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linhaBancoA(descricao, valor, direcao)])
  await criarProcessadorComPersistencia(db)(bytes)
  await promoverItensElegiveis(db)
  const [transacao] = await listarTransacoesConfirmadas(db)
  return transacao!
}

describe('apresentação de movimentações sem finalidade identificada', () => {
  it('PIX saída: direção + meio observados, finalidade explicitamente não identificada', async () => {
    const t = await confirmarUnica(opened.db, 'PIX - ENVIADO', '-200,00', 'Saída')
    expect(t.direcaoObservada).toBe('saida')
    expect(t.apresentacaoAusente).toEqual({ principal: 'Saída via PIX', secundario: 'Finalidade não identificada', meio: 'pix' })
  })

  it('PIX entrada: direção + meio observados', async () => {
    const t = await confirmarUnica(opened.db, 'PIX - RECEBIDO', '200,00', 'Entrada')
    expect(t.direcaoObservada).toBe('entrada')
    expect(t.apresentacaoAusente).toEqual({ principal: 'Entrada via PIX', secundario: 'Finalidade não identificada', meio: 'pix' })
  })

  it('TED quando comprovado', async () => {
    const t = await confirmarUnica(opened.db, 'RECEBIMENTO DE TED', '500,00', 'Entrada')
    expect(t.apresentacaoAusente).toEqual({ principal: 'Entrada via TED', secundario: 'Finalidade não identificada', meio: 'ted' })
  })

  it('meio desconhecido: só direção, nunca um meio inventado', async () => {
    const t = await confirmarUnica(opened.db, 'BB CONSÓRCIO - PRESTAÇÃO', '-100,00', 'Saída')
    expect(t.apresentacaoAusente).toEqual({ principal: 'Saída não classificada', secundario: null, meio: null })
  })

  it('correção pós-demo: boleto (auditoria Santander real) — meio comprovado, finalidade não identificada', async () => {
    const t = await confirmarUnica(opened.db, 'PAGAMENTO DE BOLETO OUTROS BANCOS', '-150,00', 'Saída')
    expect(t.apresentacaoAusente).toEqual({ principal: 'Saída via boleto', secundario: 'Finalidade não identificada', meio: 'boleto' })
  })

  it('direção vem do sinal do valor, não do texto declarado', async () => {
    const entrada = await confirmarUnica(opened.db, 'COMPRA MERCADO XYZ', '30,00', 'Entrada')
    expect(entrada.direcaoObservada).toBe('entrada')
    expect(entrada.apresentacaoAusente).toEqual({ principal: 'Entrada não classificada', secundario: null, meio: null })
  })

  it('Tipo Econômico e Categoria permanecem null no domínio — a apresentação nunca escreve nada', async () => {
    const t = await confirmarUnica(opened.db, 'PIX - ENVIADO', '-200,00', 'Saída')
    const classificacao = await obterClassificacao(opened.db, t.id)
    expect(classificacao).toMatchObject({ tipoEconomico: null, categoria: null, subcategoria: null })
    expect(t.tipoEconomico).toBeNull()
    expect(t.categoria).toBeNull()
  })

  it('apresentação nunca inventa finalidade específica (nunca Despesa/Receita/Categoria)', async () => {
    const t = await confirmarUnica(opened.db, 'PIX - ENVIADO', '-200,00', 'Saída')
    expect(t.apresentacaoAusente!.principal).not.toMatch(/despesa|receita|categoria/i)
    expect(t.apresentacaoAusente!.secundario).not.toMatch(/despesa|receita/i)
  })

  it('Categoria já existente prevalece — apresentacaoAusente vira null', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Transferências', subcategoria: 'PIX' }])
    // Chave ESPECÍFICA: "pix - enviado" sozinha é palavra genérica de operação bancária e fica em revisão — nunca classifica sozinha.
    await importarRegras(opened.db, [{ palavraChave: 'pix - enviado loja sintetica', categoria: 'Transferências', subcategoria: 'PIX' }])
    const t = await confirmarUnica(opened.db, 'PIX - ENVIADO LOJA SINTETICA', '-200,00', 'Saída')
    expect(t.categoria).toBe('Transferências')
    expect(t.apresentacaoAusente).toBeNull()
  })

  it('Tipo Econômico já existente (manual) prevalece — apresentacaoAusente vira null mesmo sem Categoria', async () => {
    const t = await confirmarUnica(opened.db, 'PIX - ENVIADO', '-200,00', 'Saída')
    await corrigirClassificacao(opened.db, t.id, t.versao, { tipoEconomico: { acao: 'definir', valor: 'Estorno' } })
    const [atualizada] = await listarTransacoesConfirmadas(opened.db)
    expect(atualizada!.tipoEconomico).toBe('Estorno')
    expect(atualizada!.categoria).toBeNull()
    expect(atualizada!.apresentacaoAusente).toBeNull()
  })

  it('nenhuma Pendência é criada por ausência de finalidade/categoria', async () => {
    await confirmarUnica(opened.db, 'PIX - ENVIADO', '-200,00', 'Saída')
    const resumo = await obterResumoPendencias(opened.db)
    expect(resumo.necessitaDecisao).toBe(0)
    expect(resumo.grupos).toHaveLength(0)
  })
})
