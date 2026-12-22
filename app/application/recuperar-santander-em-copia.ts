import { existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import type { OpenedDatabase } from '../persistence/database.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { chaveDoFato } from '../domain/equivalencia-fatos.js'
import { paraDinheiro } from '../domain/dinheiro.js'
import { paraLancamentoPropostoSantander } from '../domain/lancamento-proposto-santander.js'
import { extrairRegistrosSantander } from '../ingestion/santander/extrair.js'
import { extrairEscopoSantander } from '../ingestion/santander/escopo.js'
import { payloadPropostaSantander, payloadRegistroSantander } from '../persistence/mapeamento-payloads.js'
import { persistirCapacidade } from '../persistence/repositorio-processamento.js'
import { versaoAtual } from '../persistence/versoes-processamento.js'
import { confirmarItemEReavaliar } from './confirmar-item.js'

/** Ferramenta operacional SOMENTE em cópia. Não é ingestão de conta nova,
 * restauração de chave, verificação de HMAC nem reparo de retenção GCM.
 * Mantém os gates de produção e os escopos históricos integralmente intactos. */
export class RecuperacaoHistoricaRecusada extends Error {
  constructor(readonly motivo: string) { super(motivo) }
}
function recusar(motivo: string): never { throw new RecuperacaoHistoricaRecusada(motivo) }
const normalizar = (p: string) => realpathSync(p).toLowerCase()

export function exigirCopia(banco: OpenedDatabase): void {
  const alvo = process.env['AUREON_DISPOSABLE_DB_PATH']
  if (process.env['AUREON_TEST_MODE'] !== 'true' || process.env['AUREON_RECUPERACAO_HISTORICA'] !== 'copia' || !alvo || !path.isAbsolute(alvo)) recusar('copia-explicita-obrigatoria')
  const real = normalizar(banco.path)
  const principal = (banco.sqlite.pragma('database_list') as { name: string; file: string }[]).find((d) => d.name === 'main')
  if (!principal || normalizar(principal.file) !== real || normalizar(alvo!) !== real) recusar('copia-divergente')
  const appdata = process.env['APPDATA']
  if (appdata) {
    const diretorio = path.resolve(appdata, 'aureon-finance-portfolio')
    const producao = path.join(diretorio, 'aureon.db')
    const base = (existsSync(diretorio) ? normalizar(diretorio) : diretorio.toLowerCase()) + path.sep
    if (real.startsWith(base)) recusar('producao-proibida')
    if (existsSync(producao)) {
      const origem = statSync(producao), destino = statSync(banco.path)
      if (origem.dev === destino.dev && origem.ino === destino.ino) recusar('producao-proibida')
    }
  }
}

export async function recuperarSantanderEmCopia(banco: OpenedDatabase, bytes: Uint8Array) {
  exigirCopia(banco)
  const originais = new Uint8Array(bytes)
  const documentoId = identificarDocumentoFisico(originais).id
  const { db } = banco
  const processamentos = await db.selectFrom('documento_processamento').selectAll().where('documento_fisico_id', '=', documentoId).execute()
  if (!processamentos.length || processamentos.some((p) => p.formato !== 'santander' || p.capacidade !== 'unica')) recusar('documento-original-nao-identificado')
  const versao = versaoAtual('santander', 'unica')
  if (versao !== 2) recusar('contrato-fora-do-escopo-f01')
  const anterior = processamentos.find((p) => p.processamento_versao === 1)
  if (!anterior || processamentos.some((p) => p.processamento_versao > versao)) recusar('historico-incompativel')
  const atual = processamentos.find((p) => p.processamento_versao === versao)
  const escopo = await db.selectFrom('extrato_santander_escopo').selectAll().where('documento_fisico_id', '=', documentoId).executeTakeFirst()
  const referencia = await db.selectFrom('identidade_conta_referencia').select('estado').where('id', '=', 1).executeTakeFirst()
  if (!escopo || escopo.estado !== 'vigente' || referencia?.estado !== 'ok') recusar('vinculacao-historica-nao-resolvida')

  // A prova é documental: MESMOS bytes, extração completa e saldos impressos.
  // Nenhum identificador opaco é calculado, substituído ou considerado reautenticado.
  const extraido = await extrairRegistrosSantander(originais)
  const conferencia = extraido.conferenciaSaldos
  if (conferencia.estado !== 'conferida') recusar('saldos-nao-conferidos')
  const cabecalho = await extrairEscopoSantander(originais, extraido.registros.map((r) => ({ data: r.dataLancamento, descricao: r.descricaoLancamento, complemento: r.complemento, valorNormalizado: r.valorNormalizado })))
  if (cabecalho.estado !== 'ok' || cabecalho.escopo.competencia.ano !== escopo.competencia_ano || cabecalho.escopo.competencia.mes !== escopo.competencia_mes) recusar('cabecalho-divergente')
  const registros = extraido.registros.map((r) => ({ tipo: 'santander-conta-corrente', provenancia: r.provenancia, payload: payloadRegistroSantander(r), proposta: { tipo: 'lancamento-santander', payload: payloadPropostaSantander(paraLancamentoPropostoSantander(r)) } }))
  const antigos = await db.selectFrom('registro_extraido as re')
    .leftJoin('item_proposto as ip', 'ip.registro_extraido_id', 're.id')
    .leftJoin('entidade_definitiva as ed', 'ed.item_proposto_id', 'ip.id')
    .select(['re.tipo', 're.payload_json as observado', 'ip.tipo as propostaTipo', 'ip.payload_json as proposta', 'ed.tipo as entidadeTipo', 'ed.valor_principal_centavos as centavos', 'ed.payload_json as entidade'])
    .where('re.processamento_id', '=', anterior!.id).execute()
  if (!antigos.length || antigos.length !== escopo.lancamentos_quantidade) recusar('historico-incompleto')
  const disponiveis = [...registros]
  for (const antigo of antigos) {
    const indice = disponiveis.findIndex((r) => chaveDoFato(r.payload) === chaveDoFato(JSON.parse(antigo.observado)))
    if (indice < 0 || antigo.tipo !== 'santander-conta-corrente' || antigo.propostaTipo !== 'lancamento-santander' || antigo.entidadeTipo !== 'transacao' || !antigo.proposta || !antigo.entidade) recusar('fato-historico-divergente')
    const [registro] = disponiveis.splice(indice, 1)
    const p = registro!.proposta.payload
    if (chaveDoFato(JSON.parse(antigo.proposta!)) !== chaveDoFato(p) || antigo.centavos !== paraDinheiro(p.valor).centavos || chaveDoFato(JSON.parse(antigo.entidade!)) !== chaveDoFato({ data: p.data, descricaoLancamento: p.descricaoLancamento, complemento: p.complemento })) recusar('fato-historico-divergente')
  }
  if (atual) {
    const evidencias = await db.selectFrom('registro_extraido').select(['payload_json', 'provenancia_json']).where('processamento_id', '=', atual.id).orderBy('ordem').execute()
    if (evidencias.length !== registros.length || evidencias.some((r, i) => chaveDoFato(JSON.parse(r.payload_json)) !== chaveDoFato(registros[i]!.payload) || !(JSON.parse(r.provenancia_json) as { recuperacaoDocumental?: unknown }).recuperacaoDocumental)) recusar('processamento-atual-nao-reconstruido')
  }

  const persistido = atual ? { processamentoId: atual.id } : await persistirCapacidade(db, documentoId, 'santander', 'unica', registros.map((r) => ({ ...r, provenancia: { ...r.provenancia, recuperacaoDocumental: { criterio: 'mesmos-bytes-e-fatos-anteriores-conferidos', processamentoAnteriorId: anterior!.id, hmacReautenticado: false, pontosSaldoConferidos: extraido.conferenciaSaldos.estado === 'conferida' ? extraido.conferenciaSaldos.pontosVerificados : 0 } } })))
  // Só itens desta reconstrução: nunca promove pendências antigas nem reclassifica fatos já incorporados.
  const itens = await db.selectFrom('item_proposto as ip').innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .leftJoin('entidade_definitiva as ed', 'ed.item_proposto_id', 'ip.id').select('ip.id')
    .where('re.processamento_id', '=', persistido.processamentoId).where('ed.id', 'is', null).execute()
  for (const item of itens) {
    if (!(await confirmarItemEReavaliar(db, { itemPropostoId: item.id })).confirmado) recusar('promocao-pendente')
  }
  const confirmados = await db.selectFrom('entidade_definitiva as ed').innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id').innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .select('ed.valor_principal_centavos').where('dp.documento_fisico_id', '=', documentoId).execute()
  const valoresDocumento = extraido.registros.map((r) => paraDinheiro(r.valorNormalizado).centavos).sort((a, b) => a - b)
  const valoresConfirmados = confirmados.map((r) => r.valor_principal_centavos).sort((a, b) => a - b)
  if (JSON.stringify(valoresDocumento) !== JSON.stringify(valoresConfirmados)) recusar('reconciliacao-divergente')
  return { estado: atual ? 'ja-reconstruido' as const : 'reconstruido' as const, anterioresPreservados: antigos.length, registrosDocumento: registros.length, fatosAdicionais: registros.length - antigos.length, saldosConferidos: true, pontosSaldoConferidos: conferencia.pontosVerificados, linhasAntesDoPrimeiroSaldo: conferencia.linhasAntesDoPrimeiroSaldo, hmacReautenticado: false, retencaoRecuperada: false }
}
