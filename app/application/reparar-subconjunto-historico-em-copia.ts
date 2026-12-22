import type { OpenedDatabase } from '../persistence/database.js'
import { exigirCopia, recuperarSantanderEmCopia, RecuperacaoHistoricaRecusada } from './recuperar-santander-em-copia.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { chaveDoFato } from '../domain/equivalencia-fatos.js'
import { paraDinheiro } from '../domain/dinheiro.js'
import { extrairPosicaoAcoesBtg } from '../ingestion/btg/posicao.js'
import { extrairPosicaoXp } from '../ingestion/xp-posicao/extrair.js'
import { paraPosicaoProposta } from '../domain/proposta-btg.js'
import { paraPosicaoPropostaXp } from '../domain/proposta-xp.js'
import { payloadRegistroBtgPosicao, payloadPropostaBtgPosicao, payloadRegistroXpPosicao, payloadPropostaXpPosicao } from '../persistence/mapeamento-payloads.js'
import { persistirCapacidade, type RegistroParaPersistir } from '../persistence/repositorio-processamento.js'
import { versaoAtual } from '../persistence/versoes-processamento.js'
import { confirmarItemEReavaliar } from './confirmar-item.js'
import { converterParaEntidade } from '../persistence/repositorio-promocao.js'

export interface DocumentoReparoParcial {
  documentoSha256: string
  processamentoAnteriorId: number
  formato: 'santander' | 'btg' | 'xp-posicao'
  bytes: Uint8Array
}
function recusar(motivo: string): never { throw new RecuperacaoHistoricaRecusada(motivo) }
function entidadeConferida(tipoProposta: string, proposta: Record<string, unknown>, entidade: unknown) {
  const convertida = converterParaEntidade(tipoProposta, proposta)
  const payload = convertida.payload as Record<string, unknown>
  // Contrato BTG anterior ao enriquecimento: ausência comprovada em proposta
  // E entidade não vira um campo novo silenciosamente. Todos os demais campos
  // continuam sendo comparados integralmente, inclusive cada valor em centavos.
  if (tipoProposta === 'posicao-btg' && !Object.hasOwn(proposta, 'classeAtivo') && typeof entidade === 'object' && entidade !== null && !Object.hasOwn(entidade, 'classeAtivo')) delete payload.classeAtivo
  return { ...convertida, payload }
}
function snapshot(banco: OpenedDatabase) {
  const tabelas = banco.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]
  return Object.fromEntries(tabelas.map(({ name }) => [name, banco.sqlite.prepare(`SELECT rowid AS __rowid__, * FROM "${name}" ORDER BY rowid`).all() as Record<string, unknown>[]]))
}

/** Lote fechado: somente as quatro capacidades aprovadas pelo inventário.
 * Sem IPC, produção, conta nova, restauração criptográfica ou capacidades anexas.
 * Em qualquer falha a cópia é NÃO aprovada, ainda que contenha progresso parcial. */
export async function repararSubconjuntoHistoricoEmCopia(banco: OpenedDatabase, documentos: readonly DocumentoReparoParcial[]) {
  try { return await executarLote(banco, documentos) } catch (erro) {
    // Nunca propaga mensagem de parser/conversão contendo dados documentais.
    if (erro instanceof RecuperacaoHistoricaRecusada) throw erro
    throw new RecuperacaoHistoricaRecusada('erro-tecnico-lote-nao-aprovado')
  }
}

async function executarLote(banco: OpenedDatabase, documentos: readonly DocumentoReparoParcial[]) {
  exigirCopia(banco)
  if (documentos.length !== 4 || new Set(documentos.map(d => d.documentoSha256)).size !== 4 || documentos.filter(d => d.formato === 'santander').length !== 1 || documentos.filter(d => d.formato === 'btg').length !== 1 || documentos.filter(d => d.formato === 'xp-posicao').length !== 2) recusar('subconjunto-invalido')
  const preparados: { documento: DocumentoReparoParcial; capacidade: string; registros: RegistroParaPersistir[] }[] = []
  // Todo o preflight antes da primeira gravação: sem substituições por nomes/contas.
  for (const documento of documentos) {
    if (identificarDocumentoFisico(documento.bytes).id !== documento.documentoSha256) recusar('bytes-fora-do-manifesto')
    const capacidade = documento.formato === 'santander' ? 'unica' : 'posicao'
    const anterior = await banco.db.selectFrom('documento_processamento').selectAll().where('id', '=', documento.processamentoAnteriorId).executeTakeFirst()
    if (!anterior || anterior.documento_fisico_id !== documento.documentoSha256 || anterior.formato !== documento.formato || anterior.capacidade !== capacidade || anterior.processamento_versao !== 1 || versaoAtual(documento.formato, capacidade) !== 2) recusar('manifesto-historico-divergente')
    let registros: RegistroParaPersistir[] = []
    if (documento.formato === 'btg') registros = (await extrairPosicaoAcoesBtg(new Uint8Array(documento.bytes))).registros.map(r => ({ tipo: 'btg-posicao-acoes', provenancia: r.provenancia, payload: payloadRegistroBtgPosicao(r), proposta: { tipo: 'posicao-btg', payload: payloadPropostaBtgPosicao(paraPosicaoProposta(r)) } }))
    if (documento.formato === 'xp-posicao') registros = (await extrairPosicaoXp(new Uint8Array(documento.bytes))).registros.map(r => ({ tipo: 'xp-posicao-fundo', provenancia: r.provenancia, payload: payloadRegistroXpPosicao(r), proposta: { tipo: 'posicao-xp', payload: payloadPropostaXpPosicao(paraPosicaoPropostaXp(r)) } }))
    if (documento.formato !== 'santander') {
      const atual = await banco.db.selectFrom('documento_processamento').select('id').where('documento_fisico_id', '=', documento.documentoSha256).where('capacidade', '=', capacidade).where('processamento_versao', '=', 2).executeTakeFirst()
      if (atual) {
        const atuais = await banco.db.selectFrom('registro_extraido').select('payload_json').where('processamento_id', '=', atual.id).orderBy('ordem').execute()
        if (atuais.length !== registros.length || atuais.some((r, i) => chaveDoFato(JSON.parse(r.payload_json)) !== chaveDoFato(registros[i]!.payload))) recusar('extracao-atual-divergente')
      }
      const antigos = await banco.db.selectFrom('registro_extraido as re')
        .leftJoin('item_proposto as ip', 'ip.registro_extraido_id', 're.id')
        .leftJoin('entidade_definitiva as ed', 'ed.item_proposto_id', 'ip.id')
        .select(['re.payload_json', 're.provenancia_json', 're.tipo', 'ip.tipo as tipoProposta', 'ip.payload_json as proposta', 'ed.tipo as tipoEntidade', 'ed.payload_json as entidade', 'ed.valor_principal_centavos as centavos'])
        .where('re.processamento_id', '=', anterior.id).execute()
      const disponiveis = [...registros]
      for (const antigo of antigos) {
        const payload = JSON.parse(antigo.payload_json) as Record<string, unknown>
        const origem = JSON.parse(antigo.provenancia_json) as Record<string, unknown>
        const indice = disponiveis.findIndex(r => {
          const novo = r.payload as Record<string, unknown>, proveniencia = r.provenancia as Record<string, unknown>
          return r.tipo === antigo.tipo && Object.entries(origem).every(([k, v]) => chaveDoFato(proveniencia[k]) === chaveDoFato(v)) && chaveDoFato(Object.fromEntries(Object.keys(payload).map(k => [k, novo[k]]))) === chaveDoFato(payload)
        })
        if (indice < 0) recusar('posicao-historica-divergente')
        if (!antigo.proposta || !antigo.entidade || !antigo.tipoProposta) recusar('posicao-historica-nao-confirmada')
        const proposta = JSON.parse(antigo.proposta) as Record<string, unknown>
        const esperada = disponiveis[indice]!.proposta!
        if (antigo.tipoProposta !== esperada.tipo || chaveDoFato(proposta) !== chaveDoFato(Object.fromEntries(Object.keys(proposta).map(k => [k, (esperada.payload as Record<string, unknown>)[k]])))) recusar('proposta-historica-divergente')
        const definitiva = entidadeConferida(antigo.tipoProposta, proposta, JSON.parse(antigo.entidade))
        if (antigo.tipoEntidade !== definitiva.tipo || antigo.centavos !== definitiva.valorPrincipal.centavos || chaveDoFato(JSON.parse(antigo.entidade)) !== chaveDoFato(definitiva.payload)) recusar('entidade-historica-divergente')
        disponiveis.splice(indice, 1)
      }
    }
    preparados.push({ documento, capacidade, registros })
  }
  const antes = snapshot(banco)
  const ids = new Set(documentos.map(d => d.documentoSha256))
  const santander = preparados.find(p => p.documento.formato === 'santander')!
  const f01 = await recuperarSantanderEmCopia(banco, santander.documento.bytes)
  for (const { documento, capacidade, registros } of preparados.filter(p => p.documento.formato !== 'santander')) {
    const r = await persistirCapacidade(banco.db, documento.documentoSha256, documento.formato, capacidade, registros)
    const itens = await banco.db.selectFrom('item_proposto as ip').innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id').leftJoin('entidade_definitiva as ed', 'ed.item_proposto_id', 'ip.id').select('ip.id').where('re.processamento_id', '=', r.processamentoId).where('ed.id', 'is', null).execute()
    for (const item of itens) if (!(await confirmarItemEReavaliar(banco.db, { itemPropostoId: item.id })).confirmado) recusar('promocao-pendente')
    const evidencias = await banco.db.selectFrom('registro_extraido').select(['id', 'payload_json', 'provenancia_json']).where('processamento_id', '=', r.processamentoId).orderBy('ordem').execute()
    const consumidas = new Set<number>()
    for (const [i, evidencia] of evidencias.entries()) {
      if (!registros[i] || chaveDoFato(JSON.parse(evidencia.payload_json)) !== chaveDoFato(registros[i]!.payload)) recusar('linha-extraida-divergente')
      const proveniencia = JSON.parse(evidencia.provenancia_json) as { equivalencia?: { registroEquivalenteId: number } }
      const alvo = proveniencia.equivalencia?.registroEquivalenteId ?? evidencia.id
      const entidade = await banco.db.selectFrom('item_proposto as ip').innerJoin('entidade_definitiva as ed', 'ed.item_proposto_id', 'ip.id').innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id').innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
        .select(['ed.id', 'ed.tipo', 'ed.payload_json', 'ed.valor_principal_centavos', 'ip.tipo as propostaTipo', 'ip.payload_json as proposta', 'dp.documento_fisico_id', 'dp.capacidade']).where('ip.registro_extraido_id', '=', alvo).executeTakeFirst()
      if (!entidade || consumidas.has(entidade.id) || entidade.documento_fisico_id !== documento.documentoSha256 || entidade.capacidade !== capacidade) recusar('vinculo-financeiro-divergente')
      consumidas.add(entidade.id)
      const proposta = JSON.parse(entidade.proposta) as Record<string, unknown>
      const esperada = registros[i]!.proposta!
      if (entidade.propostaTipo !== esperada.tipo || chaveDoFato(proposta) !== chaveDoFato(Object.fromEntries(Object.keys(proposta).map(k => [k, (esperada.payload as Record<string, unknown>)[k]])))) recusar('linha-proposta-divergente')
      const definitiva = entidadeConferida(entidade.propostaTipo, proposta, JSON.parse(entidade.payload_json))
      if (entidade.tipo !== definitiva.tipo || entidade.valor_principal_centavos !== definitiva.valorPrincipal.centavos || chaveDoFato(JSON.parse(entidade.payload_json)) !== chaveDoFato(definitiva.payload)) recusar('linha-definitiva-divergente')
    }
    const entidades = await banco.db.selectFrom('entidade_definitiva as ed').innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id').innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id').innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id').select('ed.valor_principal_centavos').where('dp.documento_fisico_id', '=', documento.documentoSha256).where('dp.capacidade', '=', capacidade).execute()
    const valoresEsperados = registros.map(r => {
      const p = r.payload as Record<string, unknown>
      const valor = documento.formato === 'btg' ? p.saldoBruto : p.valorPosicao
      if (typeof valor !== 'number' || !Number.isFinite(valor)) recusar('valor-posicao-invalido')
      return paraDinheiro(valor).centavos
    }).sort((a, b) => a - b)
    if (JSON.stringify(valoresEsperados) !== JSON.stringify(entidades.map(r => r.valor_principal_centavos).sort((a, b) => a - b))) recusar('reconciliacao-posicao-divergente')
  }
  const depois = snapshot(banco)
  for (const [tabela, linhas] of Object.entries(antes)) {
    const atuais = new Map(depois[tabela]!.map(r => [r.__rowid__, JSON.stringify(r)]))
    if (linhas.some(r => atuais.get(r.__rowid__) !== JSON.stringify(r))) recusar('historico-alterado')
  }
  const antigosProcessamentos = new Set(antes.documento_processamento!.map(r => r.id))
  if (depois.documento_processamento!.some(r => !antigosProcessamentos.has(r.id) && (!ids.has(r.documento_fisico_id as string) || !preparados.some(p => p.documento.documentoSha256 === r.documento_fisico_id && p.capacidade === r.capacidade)))) recusar('escrita-fora-do-subconjunto')
  if (banco.sqlite.pragma('integrity_check', { simple: true }) !== 'ok' || (banco.sqlite.pragma('foreign_key_check') as unknown[]).length) recusar('integridade-divergente')
  const anteriores = new Set(antes.entidade_definitiva!.map(r => r.id))
  const adicionais = depois.entidade_definitiva!.filter(r => !anteriores.has(r.id))
  return { estado: 'simulacao-parcial-aprovada' as const, documentos: 4, f01, anterioresPreservados: true, valoresPosicoesConferidos: true, capacidadesAdicionaisForaDoLote: 0, movimentacoesAdicionais: adicionais.filter(r => r.tipo === 'transacao').length, posicoesAdicionais: adicionais.filter(r => r.tipo === 'posicao-observada').length, hmacReautenticado: false, rolloutProducaoAutorizado: false }
}
