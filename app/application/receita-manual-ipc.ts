import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { dinheiroDeTextoDecimal, formatarDinheiro } from '../domain/dinheiro.js'
import type { Periodo } from '../domain/periodo.js'
import { ReceitaManualInvalidaError } from '../domain/receita-manual.js'
import { listarDecisoes, listarHistoricoDecisao, obterReceitaPorChave } from '../persistence/repositorio-receita-manual.js'
import {
  cadastrarReceitaManual,
  cancelarReceitaManual,
  decidirCoincidencia,
  editarReceitaManual,
  historicoReceitaManual,
  listarReceitasManuais,
  obterReceitaManual,
  revogarDecisaoCoincidencia,
  ReceitaManualError,
  type CandidatoDocumentalDto,
  type ReceitaManualAvaliada
} from './receita-manual.js'
import type {
  CandidatoReceitaManualIpc,
  CadastrarReceitaManualIpcInput,
  CancelarReceitaManualIpcInput,
  DecidirCoincidenciaIpcInput,
  DesfazerDecisaoIpcInput,
  EditarReceitaManualIpcInput,
  HistoricoReceitaManualIpc,
  ReceitaManualIpc,
  ResultadoReceitaManualIpc
} from './ipc-contract.js'

/**
 * Receitas manuais — fronteira de IPC. NENHUM id interno sai daqui: a receita é referenciada
 * pela `chave` opaca gerada no cadastro; cada candidato documental por um `token` derivado (chave + identidade do candidato)
 * que o servidor revalida contra as fontes ATUAIS a cada ação; a decisão é desfeita pelo token do candidato. Dinheiro sai como
 * texto decimal exato e entra como texto (o renderer não calcula). Toda ação devolve a receita RELIDA e REVALIDADA — nunca
 * resolve coincidência por semelhança e nunca presume o desfecho.
 */

const dinheiro = (centavos: number) => formatarDinheiro({ centavos })

/** "1234,56", "1.234,56", "1234.56" ou "1234" → centavos inteiros; qualquer outra forma é recusada (nunca adivinha). */
export function parseValorInformado(texto: unknown): number {
  if (typeof texto !== 'string') throw new ReceitaManualInvalidaError('valor', 'valor deve ser texto')
  let t = texto.trim().replace(/\s+/g, '').replace(/^R\$/, '')
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(t)
  if (!m) throw new ReceitaManualInvalidaError('valor', 'valor inválido')
  return dinheiroDeTextoDecimal(`${m[1]}.${(m[2] ?? '').padEnd(2, '0')}`).centavos
}

function tokenDoCandidato(chave: string, ref: string): string {
  return createHash('sha256').update(`${chave}|${ref}`).digest('hex').slice(0, 24)
}

function rotuloOrigem(c: CandidatoDocumentalDto): string {
  if (c.tipo === 'renda-btg') {
    const natureza = c.origem === 'JurosSobreCapital' ? 'JCP' : c.origem === 'RendimentoFii' ? 'Rendimento de FII' : c.origem === 'RendimentoAcao' ? 'Rendimento de ação' : c.origem === 'Dividendo' ? 'Dividendo' : 'Provento'
    return `Provento BTG · ${natureza}`
  }
  if (c.origem === 'lancamento-santander') return 'Extrato Santander'
  if (c.origem === 'lancamento-c6') return 'Extrato C6'
  return 'Extrato bancário'
}

function paraCandidato(chave: string, c: CandidatoDocumentalDto): CandidatoReceitaManualIpc {
  return {
    token: tokenDoCandidato(chave, c.ref),
    origem: rotuloOrigem(c),
    descricao: c.descricao,
    data: c.dataIso,
    valor: dinheiro(c.valorCentavos),
    decisao: c.decisao === null ? null : c.decisao.tipo === 'vincular' ? 'vinculado' : 'distinto'
  }
}

const ROTULO_CAMPO: Record<string, HistoricoReceitaManualIpc['rotulo']> = {
  registro: 'registro',
  descricao: 'descricao',
  valorCentavos: 'valor',
  dataRecebimento: 'data',
  categoria: 'categoria',
  subcategoria: 'subcategoria',
  estado: 'estado'
}

async function historico(db: Kysely<Database>, receitaId: number): Promise<HistoricoReceitaManualIpc[]> {
  const campos = (await historicoReceitaManual(db, receitaId)).map<HistoricoReceitaManualIpc>((h) => {
    const rotulo = ROTULO_CAMPO[h.campo] ?? 'registro'
    const ehDinheiro = rotulo === 'valor'
    return {
      rotulo,
      anterior: ehDinheiro && h.valorAnterior !== null ? dinheiro(Number(h.valorAnterior)) : h.valorAnterior,
      novo: ehDinheiro && h.valorNovo !== null ? dinheiro(Number(h.valorNovo)) : h.valorNovo,
      dinheiro: ehDinheiro,
      motivo: null,
      quando: h.alteradoEm
    }
  })
  const eventos: HistoricoReceitaManualIpc[] = []
  for (const d of await listarDecisoes(db, receitaId, false)) {
    for (const h of await listarHistoricoDecisao(db, d.id)) {
      const rotulo: HistoricoReceitaManualIpc['rotulo'] =
        h.estadoNovo === 'ativa' ? (d.tipo === 'vincular' ? 'vinculo-registrado' : 'distinto-registrado') : h.estadoNovo === 'revogada' ? 'decisao-revogada' : h.estadoNovo === 'substituida' ? 'decisao-substituida' : 'decisao-invalidada'
      eventos.push({ rotulo, anterior: null, novo: null, dinheiro: false, motivo: h.estadoNovo === 'ativa' ? null : h.motivo, quando: h.alteradoEm })
    }
  }
  return [...campos, ...eventos].sort((a, b) => a.quando.localeCompare(b.quando))
}

async function paraIpc(db: Kysely<Database>, r: ReceitaManualAvaliada, chave: string): Promise<ReceitaManualIpc> {
  return {
    chave,
    descricao: r.descricao,
    valor: dinheiro(r.valorCentavos),
    data: r.dataRecebimento,
    categoria: r.categoria,
    subcategoria: r.subcategoria,
    estado: r.estadoRegistro,
    versao: r.versao,
    criadoEm: r.criadoEm,
    atualizadoEm: r.atualizadoEm,
    coincidencia:
      r.coincidencia === null
        ? null
        : {
            estado: r.coincidencia.estado,
            candidatos: r.coincidencia.candidatos.map((c) => paraCandidato(chave, c)),
            fontes: { transacoes: r.coincidencia.fontes.transacoes, btg: r.coincidencia.fontes.btg }
          },
    entraNaSoma: r.elegivelParaSomaFutura,
    historico: await historico(db, r.id)
  }
}

/** Lista as receitas do MÊS (data efetiva de recebimento), ativas e canceladas, cada uma relida e revalidada. */
export async function listarReceitasManuaisIpc(db: Kysely<Database>, periodo: Periodo): Promise<ReceitaManualIpc[]> {
  const prefixo = `${periodo.ano}-${String(periodo.mes).padStart(2, '0')}-`
  const avaliadas = (await listarReceitasManuais(db, { incluirCanceladas: true })).filter((r) => r.dataRecebimento.startsWith(prefixo))
  const saida: ReceitaManualIpc[] = []
  for (const r of avaliadas) {
    const linha = await db.selectFrom('receita_manual').select('chave_solicitacao').where('id', '=', r.id).executeTakeFirstOrThrow()
    saida.push(await paraIpc(db, r, linha.chave_solicitacao))
  }
  return saida
}

function falha(erro: unknown): ResultadoReceitaManualIpc {
  if (erro instanceof ReceitaManualInvalidaError) return { ok: false, motivo: 'campo-invalido', campo: erro.campo }
  if (erro instanceof ReceitaManualError) return { ok: false, motivo: erro.codigo }
  console.error('[aureon] falha em ação de receita manual.')
  return { ok: false, motivo: 'erro' }
}

async function resposta(db: Kysely<Database>, chave: string, reaproveitada?: boolean): Promise<ResultadoReceitaManualIpc> {
  const linha = await obterReceitaPorChave(db, chave)
  if (!linha) return { ok: false, motivo: 'nao-encontrada' }
  const r = (await obterReceitaManual(db, linha.id))!
  return { ok: true, receita: await paraIpc(db, r, chave), ...(reaproveitada === undefined ? {} : { reaproveitada }) }
}

const textoOuUndefined = (v: unknown, campo: string): string | undefined => {
  if (v === undefined) return undefined
  if (typeof v !== 'string') throw new ReceitaManualInvalidaError('descricao', `${campo} inválido`)
  return v
}

export async function cadastrarReceitaManualIpc(db: Kysely<Database>, entrada: CadastrarReceitaManualIpcInput): Promise<ResultadoReceitaManualIpc> {
  try {
    const { reaproveitada } = await cadastrarReceitaManual(db, {
      chaveSolicitacao: entrada.chave,
      descricao: entrada.descricao,
      valorCentavos: parseValorInformado(entrada.valor),
      dataRecebimento: entrada.data,
      categoria: entrada.categoria,
      subcategoria: entrada.subcategoria ?? null
    })
    return await resposta(db, entrada.chave, reaproveitada)
  } catch (e) {
    return falha(e)
  }
}

export async function editarReceitaManualIpc(db: Kysely<Database>, entrada: EditarReceitaManualIpcInput): Promise<ResultadoReceitaManualIpc> {
  try {
    const linha = await obterReceitaPorChave(db, entrada.chave)
    if (!linha) return { ok: false, motivo: 'nao-encontrada' }
    await editarReceitaManual(db, {
      id: linha.id,
      versaoEsperada: entrada.versaoEsperada,
      ...(entrada.descricao !== undefined ? { descricao: textoOuUndefined(entrada.descricao, 'descrição')! } : {}),
      ...(entrada.valor !== undefined ? { valorCentavos: parseValorInformado(entrada.valor) } : {}),
      ...(entrada.data !== undefined ? { dataRecebimento: entrada.data } : {}),
      ...(entrada.categoria !== undefined ? { categoria: entrada.categoria } : {}),
      ...(entrada.subcategoria !== undefined ? { subcategoria: entrada.subcategoria } : {})
    })
    return await resposta(db, entrada.chave)
  } catch (e) {
    return falha(e)
  }
}

export async function cancelarReceitaManualIpc(db: Kysely<Database>, entrada: CancelarReceitaManualIpcInput): Promise<ResultadoReceitaManualIpc> {
  try {
    const linha = await obterReceitaPorChave(db, entrada.chave)
    if (!linha) return { ok: false, motivo: 'nao-encontrada' }
    await cancelarReceitaManual(db, { id: linha.id, versaoEsperada: entrada.versaoEsperada, motivo: entrada.motivo ?? null })
    return await resposta(db, entrada.chave)
  } catch (e) {
    return falha(e)
  }
}

/** Resolve o token contra os candidatos ATUAIS (revalidação): token de candidato que não existe mais é recusado. */
async function resolverToken(db: Kysely<Database>, chave: string, token: string) {
  const linha = await obterReceitaPorChave(db, chave)
  if (!linha) return null
  const atual = await obterReceitaManual(db, linha.id)
  const candidato = atual?.coincidencia?.candidatos.find((c) => tokenDoCandidato(chave, c.ref) === token)
  return candidato ? { receitaId: linha.id, candidato } : null
}

export async function decidirCoincidenciaIpc(db: Kysely<Database>, entrada: DecidirCoincidenciaIpcInput): Promise<ResultadoReceitaManualIpc> {
  try {
    if (entrada.decisao !== 'vincular' && entrada.decisao !== 'distinto') return { ok: false, motivo: 'erro' }
    const alvo = await resolverToken(db, entrada.chave, entrada.candidato)
    if (!alvo) return (await obterReceitaPorChave(db, entrada.chave)) ? { ok: false, motivo: 'candidato-inexistente' } : { ok: false, motivo: 'nao-encontrada' }
    await decidirCoincidencia(db, { receitaId: alvo.receitaId, candidatoRef: alvo.candidato.ref, decisao: entrada.decisao, chaveSolicitacao: entrada.solicitacao })
    return await resposta(db, entrada.chave)
  } catch (e) {
    return falha(e)
  }
}

export async function desfazerDecisaoIpc(db: Kysely<Database>, entrada: DesfazerDecisaoIpcInput): Promise<ResultadoReceitaManualIpc> {
  try {
    const alvo = await resolverToken(db, entrada.chave, entrada.candidato)
    const decisaoId = alvo?.candidato.decisao?.id
    if (!alvo || decisaoId === undefined) return { ok: false, motivo: 'decisao-inexistente' }
    await revogarDecisaoCoincidencia(db, decisaoId)
    return await resposta(db, entrada.chave)
  } catch (e) {
    return falha(e)
  }
}

// ---------------------------------------------------------------------------- validação de fronteira (IPC)

const texto = (v: unknown) => (typeof v === 'string' ? v : '')

export function validarCadastrarInput(bruto: unknown): CadastrarReceitaManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return {
    chave: texto(b['chave']),
    descricao: texto(b['descricao']),
    valor: texto(b['valor']),
    data: texto(b['data']),
    categoria: texto(b['categoria']),
    subcategoria: b['subcategoria'] === null || b['subcategoria'] === undefined ? null : texto(b['subcategoria'])
  }
}

export function validarEditarInput(bruto: unknown): EditarReceitaManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  const versao = b['versaoEsperada']
  return {
    chave: texto(b['chave']),
    versaoEsperada: typeof versao === 'number' && Number.isInteger(versao) ? versao : -1,
    ...(b['descricao'] !== undefined ? { descricao: texto(b['descricao']) } : {}),
    ...(b['valor'] !== undefined ? { valor: texto(b['valor']) } : {}),
    ...(b['data'] !== undefined ? { data: texto(b['data']) } : {}),
    ...(b['categoria'] !== undefined ? { categoria: texto(b['categoria']) } : {}),
    ...(b['subcategoria'] !== undefined ? { subcategoria: b['subcategoria'] === null ? null : texto(b['subcategoria']) } : {})
  }
}

export function validarCancelarInput(bruto: unknown): CancelarReceitaManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  const versao = b['versaoEsperada']
  return { chave: texto(b['chave']), versaoEsperada: typeof versao === 'number' && Number.isInteger(versao) ? versao : -1, motivo: b['motivo'] === undefined || b['motivo'] === null ? null : texto(b['motivo']) }
}

export function validarDecidirInput(bruto: unknown): DecidirCoincidenciaIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return { chave: texto(b['chave']), candidato: texto(b['candidato']), decisao: texto(b['decisao']) as 'vincular' | 'distinto', solicitacao: texto(b['solicitacao']) }
}

export function validarDesfazerInput(bruto: unknown): DesfazerDecisaoIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return { chave: texto(b['chave']), candidato: texto(b['candidato']) }
}
