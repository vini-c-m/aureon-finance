import type { OpenedDatabase } from '../persistence/database.js'
import { exigirCopia } from './recuperar-santander-em-copia.js'
import { processarArquivoComEvidencia } from './processar-documento.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { chaveDoFato } from '../domain/equivalencia-fatos.js'
import { avaliarIdentidadeConta } from '../persistence/repositorio-identidade-conta.js'
import { assinarProva, conferirProva, inventario, conferirProvasNoBoot, type DominioContinuidade } from '../persistence/continuidade-documental.js'

/** Atesta fatos extraídos AGORA do original exato, não os HMACs antigos.
 * Sem completar a recuperação de fatos, a prova é recusada. Sem inferência
 * de conta/cartão por nome, valor ou quantidade. Não exposta por IPC. */
export async function provarContinuidadeDocumentalEmCopia(banco: OpenedDatabase, original: Uint8Array, chave: Uint8Array) {
  exigirCopia(banco)
  const documento = identificarDocumentoFisico(original).id
  if (await avaliarIdentidadeConta(banco.db, chave) !== 'ok') throw new Error('chave-atual-incompativel')
  conferirProvasNoBoot(banco.sqlite, chave)
  const evidencia = await processarArquivoComEvidencia(new Uint8Array(original), { chaveIdentidadeConta: chave })
  const c = evidencia.capacidades[0], escopo = c?.aoPersistir?.escopoContinuidade as { contaId?: string; identidadeId?: string; portadoresIds?: string[]; secoesNaoExtraidas?: string[] } | undefined
  if (!c || evidencia.capacidades.length !== 1 || !['santander', 'itau-fatura'].includes(c.formato) || !escopo) throw new Error('original-nao-comprova-identidade')
  const dominio: DominioContinuidade = c.formato === 'santander' ? 'santander' : 'fatura'
  if (dominio === 'fatura' && (!escopo.identidadeId || !escopo.portadoresIds?.length || escopo.secoesNaoExtraidas?.length)) throw new Error('original-nao-comprova-identidade')
  return banco.db.transaction().execute(async trx => {
    if (await avaliarIdentidadeConta(trx, chave) !== 'ok') throw new Error('chave-atual-incompativel')
    const ancora = (await inventario(trx))?.find(d => d.documento === documento && d.dominio === dominio)
    if (!ancora?.identidade) throw new Error('original-historico-nao-comprovado')
    const processamentos = await trx.selectFrom('documento_processamento').select('id').where('documento_fisico_id', '=', documento).where('formato', '=', c.formato).orderBy('processamento_versao', 'desc').execute()
    const registros = processamentos.length ? await trx.selectFrom('registro_extraido').select(['tipo', 'payload_json']).where('processamento_id', '=', processamentos[0]!.id).execute() : []
    const observados = registros.map(r => chaveDoFato([r.tipo, JSON.parse(r.payload_json)])).sort()
    const reextraidos = c.registros.map(r => chaveDoFato([r.tipo, r.payload])).sort()
    if (JSON.stringify(observados) !== JSON.stringify(reextraidos)) throw new Error('fatos-historicos-divergentes-ou-incompletos')
    const anteriores = await trx.selectFrom('continuidade_documental_chave').selectAll().where('dominio', '=', dominio).where('identidade_historica', '=', ancora.identidade).execute()
    for (const p of anteriores) {
      conferirProva(p, chave)
      if (p.identidade_nova !== (escopo.contaId ?? escopo.identidadeId)) throw new Error('identidade-historica-divergente')
    }
    const corpo = { documento_prova_id: documento, dominio, identidade_historica: ancora.identidade, identidade_nova: (escopo.contaId ?? escopo.identidadeId)!, escopo_atual_json: JSON.stringify(escopo), hmac_antigo_reautenticado: 0 }
    const assinatura = assinarProva(corpo, chave)
    const existente = await trx.selectFrom('continuidade_documental_chave').selectAll().where('documento_prova_id', '=', documento).executeTakeFirst()
    if (existente) {
      conferirProva(existente, chave)
      if (existente.assinatura !== assinatura) throw new Error('prova-documental-divergente')
      return { registrada: false, hmacAntigoReautenticado: false }
    }
    await trx.insertInto('continuidade_documental_chave').values({ ...corpo, assinatura }).execute()
    return { registrada: true, hmacAntigoReautenticado: false }
  })
}
