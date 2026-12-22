import { mkdirSync } from 'node:fs'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { runMigrationsParcialSomenteParaTestes } from '../../app/persistence/migrations.js'

/**
 * Harness B0 — PERFIL LEGADO SINTÉTICO. Monta, numa pasta descartável, um banco do Aureon parado numa versão antiga de migrations (padrão
 * v43, a do perfil real anterior), com dados FICTÍCIOS: documentos, lançamentos, classificações automáticas e MANUAIS, histórico e uma receita manual.
 * Nenhum dado real, nenhum nome de pessoa ou instituição; os valores são inventados. Usado para provar "banco antigo → app atual" (migrations,
 * verificação pós-migração, portão de perfil) sem tocar em nenhum perfil real.
 */
export interface PerfilLegadoSintetico {
  diretorio: string
  caminhoBanco: string
  versao: number
  documentos: number
  lancamentos: number
  manuais: number
}

export function criarPerfilLegadoSintetico(diretorio: string, opcoes: { versao?: number; documentos?: number; lancamentosPorDocumento?: number } = {}): PerfilLegadoSintetico {
  const versao = opcoes.versao ?? 43
  const nDocs = opcoes.documentos ?? 3
  const porDoc = opcoes.lancamentosPorDocumento ?? 4
  mkdirSync(diretorio, { recursive: true })
  const caminhoBanco = path.join(diretorio, 'aureon.db')
  const db = new BetterSqlite3(caminhoBanco)
  db.pragma('foreign_keys = ON')
  runMigrationsParcialSomenteParaTestes(db, versao)
  const agora = '2026-03-01T12:00:00.000Z'
  let lancamentos = 0
  let manuais = 0
  const insDoc = db.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)')
  const insProc = db.prepare('INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, ?, ?, ?, ?)')
  const insReg = db.prepare('INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
  const insItem = db.prepare('INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, ?, ?, ?)')
  const insEnt = db.prepare('INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const insCls = db.prepare('INSERT INTO classificacao_financeira (entidade_definitiva_id, tipo_economico, categoria, subcategoria, atualizado_em, versao, origem) VALUES (?, ?, ?, ?, ?, 1, ?)')
  const insHist = db.prepare('INSERT INTO classificacao_historico (entidade_definitiva_id, campo, valor_anterior, valor_novo, alterado_em) VALUES (?, ?, ?, ?, ?)')
  const tudo = db.transaction(() => {
    for (let d = 0; d < nDocs; d++) {
      const docId = `sintetico-legado-${String(d + 1).padStart(3, '0')}`
      insDoc.run(docId, agora, `extrato-sintetico-${d + 1}.xlsx`)
      const proc = Number(insProc.run(docId, 'sintetico', 'transacoes', 1, agora).lastInsertRowid)
      for (let i = 0; i < porDoc; i++) {
        const valor = -((d + 1) * 1000 + i * 37)
        const payload = JSON.stringify({ data: `2026-02-${String(10 + i).padStart(2, '0')}`, descricao: `COMPRA FICTICIA ${d + 1}-${i + 1}`, valorCentavos: valor, origemTipo: 'Sintetico' })
        const reg = Number(insReg.run(proc, 'transacao', i, '{"origem":"sintetico"}', payload, agora).lastInsertRowid)
        const item = Number(insItem.run(reg, 'transacao', payload, agora).lastInsertRowid)
        const ent = Number(insEnt.run(item, 'transacao', valor, payload, agora, 2026, 2).lastInsertRowid)
        lancamentos += 1
        if (i % 2 === 0) {
          insCls.run(ent, 'Despesa', 'Alimentação', null, agora, 'manual')
          insHist.run(ent, 'categoria', null, 'Alimentação', agora)
          manuais += 1
        } else {
          insCls.run(ent, 'Despesa', null, null, agora, 'regra')
        }
      }
    }
  })
  tudo()
  db.close()
  return { diretorio, caminhoBanco, versao, documentos: nDocs, lancamentos, manuais }
}
