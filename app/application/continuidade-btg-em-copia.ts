import type { OpenedDatabase } from '../persistence/database.js'
import { exigirCopia } from './recuperar-santander-em-copia.js'
import { calcularKcvIdentidadeConta, avaliarIdentidadeConta } from '../persistence/repositorio-identidade-conta.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { extrairEscopoContaCorrenteBtg } from '../ingestion/btg/escopo-conta-corrente.js'
import { chaveDoFato } from '../domain/equivalencia-fatos.js'
import { assinarInventario } from '../persistence/continuidade-documental.js'

/** Operação explícita e única, SOMENTE cópia. Não grava chave em disco, não
 * altera cofre, retenção, escopos ou decisões históricas; não exposta por IPC. */
export async function substituirReferenciaEmCopia(banco: OpenedDatabase, novaChave: Uint8Array, motivo: 'perda-confirmada') {
  exigirCopia(banco)
  if (motivo !== 'perda-confirmada' || novaChave.length < 32) throw new Error('rotacao-nao-autorizada')
  return banco.db.transaction().execute(async trx => {
    const anterior = await trx.selectFrom('identidade_conta_referencia').selectAll().where('id', '=', 1).executeTakeFirst()
    if (!anterior || anterior.estado !== 'ok') throw new Error('referencia-indisponivel')
    const kcv = calcularKcvIdentidadeConta(novaChave)
    const historico = await trx.selectFrom('identidade_conta_referencia_historico').selectAll().where('id', '=', 1).executeTakeFirst()
    if (historico) {
      if (historico.kcv_novo !== kcv || anterior.kcv !== kcv) throw new Error('rotacao-ja-executada')
      return { rotacionada: false }
    }
    if (anterior.kcv === kcv) throw new Error('chave-nao-substituida')
    const contas = await trx.selectFrom('extrato_conta_escopo').select('conta_id').distinct().orderBy('conta_id').execute()
    const agora = new Date().toISOString()
    await trx.insertInto('identidade_conta_referencia_historico').values({ id: 1, referencia_anterior_json: JSON.stringify(anterior), kcv_novo: kcv, contas_btg_anteriores_json: JSON.stringify(contas.map(c => c.conta_id)), motivo, estado: 'substituida', criado_em: agora }).execute()
    const santander = await trx.selectFrom('extrato_santander_escopo').select(['documento_fisico_id', 'conta_id', 'competencia_ano', 'competencia_mes']).execute()
    const faturas = await trx.selectFrom('fatura_escopo').select(['documento_fisico_id', 'identidade_id', 'instituicao']).execute()
    const documentos_json = JSON.stringify([
      ...santander.map(s => ({ documento: s.documento_fisico_id, dominio: 'santander', identidade: s.conta_id, ano: s.competencia_ano, mes: s.competencia_mes })),
      ...faturas.map(f => ({ documento: f.documento_fisico_id, dominio: 'fatura', identidade: f.identidade_id, instituicao: f.instituicao }))
    ])
    await trx.insertInto('rotacao_inventario_documental').values({ id: 1, documentos_json, assinatura: assinarInventario(documentos_json, novaChave) }).execute()
    const atualizada = await trx.updateTable('identidade_conta_referencia').set({ kcv, atualizado_em: agora }).where('id', '=', 1).where('kcv', '=', anterior.kcv).where('estado', '=', 'ok').executeTakeFirst()
    if (Number(atualizada.numUpdatedRows) !== 1) throw new Error('referencia-mudou-durante-rotacao')
    return { rotacionada: true }
  })
}

/** Associação por SHA-256 integral e escopo estruturado do ORIGINAL. Não usa
 * nome/titular, coincidência de renda ou digest antigo como autenticação. */
export async function provarContinuidadeBtgEmCopia(banco: OpenedDatabase, original: Uint8Array, novaChave: Uint8Array) {
  exigirCopia(banco)
  if (await avaliarIdentidadeConta(banco.db, novaChave) !== 'ok') throw new Error('chave-atual-incompativel')
  const documento = identificarDocumentoFisico(original).id
  const extraido = await extrairEscopoContaCorrenteBtg(new Uint8Array(original), novaChave)
  return banco.db.transaction().execute(async trx => {
    if (await avaliarIdentidadeConta(trx, novaChave) !== 'ok') throw new Error('chave-atual-incompativel')
    const rotacao = await trx.selectFrom('identidade_conta_referencia_historico').selectAll().where('id', '=', 1).executeTakeFirst()
    const antigo = await trx.selectFrom('extrato_conta_escopo').selectAll().where('documento_fisico_id', '=', documento).executeTakeFirst()
    if (!rotacao || rotacao.kcv_novo !== calcularKcvIdentidadeConta(novaChave) || !antigo || !(JSON.parse(rotacao.contas_btg_anteriores_json) as string[]).includes(antigo.conta_id)) throw new Error('original-historico-nao-comprovado')
    if (extraido.integridade.bloqueantes.length || antigo.periodo_inicio !== extraido.periodoInicio || antigo.periodo_fim !== extraido.periodoFim || antigo.emitido_em !== extraido.emitidoEm || antigo.saldo_abertura_centavos !== extraido.saldoAberturaCentavos || antigo.saldo_fechamento_centavos !== extraido.saldoFechamentoCentavos || chaveDoFato(JSON.parse(antigo.dias_json)) !== chaveDoFato(extraido.dias)) throw new Error('escopo-documental-divergente')
    const existente = await trx.selectFrom('btg_continuidade_chave').selectAll().where('conta_historica_id', '=', antigo.conta_id).executeTakeFirst()
    if (existente) {
      if (existente.conta_nova_id !== extraido.contaId) throw new Error('prova-incompativel')
      return { registrada: false, hmacAntigoReautenticado: false }
    }
    await trx.insertInto('btg_continuidade_chave').values({ conta_historica_id: antigo.conta_id, conta_nova_id: extraido.contaId, documento_prova_id: documento, rotacao_id: 1, criterio: 'mesmos-bytes-e-escopo-conferido', hmac_antigo_reautenticado: 0, criado_em: new Date().toISOString() }).execute()
    return { registrada: true, hmacAntigoReautenticado: false }
  })
}
