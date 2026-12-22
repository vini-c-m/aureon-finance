import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { dinheiroDeTextoDecimal, formatarDinheiro } from '../domain/dinheiro.js'
import { BemManualInvalidoError, resumirDeclarado } from '../domain/bem-manual.js'
import { historicoDoBem, obterBemPorChave, type BemManualLinha } from '../persistence/repositorio-bem-manual.js'
import { BemManualError, cadastrarBemManual, editarBemManual, listarBensManuais, removerBemManual } from './bem-manual.js'
import type {
  BemManualIpc,
  CadastrarBemManualIpcInput,
  EditarBemManualIpcInput,
  HistoricoBemManualIpc,
  ListagemBensManuaisIpc,
  RemoverBemManualIpcInput,
  ResultadoBemManualIpc
} from './ipc-contract.js'

/**
 * Bens manuais — fronteira de IPC (requisito obrigatório da 1.0). Nenhum id interno sai daqui: o bem é
 * referenciado pela `chave` opaca gerada no cadastro (também a chave de idempotência). Dinheiro sai como texto decimal exato e entra
 * como texto (o renderer não calcula). O subtotal DECLARADO e a participação de cada bem nele são calculados AQUI (inteiros, só entre
 * bens manuais ativos) — nunca é um patrimônio total, nunca soma fonte documental e é `null` sem bens (ausência ≠ zero).
 */

const dinheiro = (centavos: number) => formatarDinheiro({ centavos })

/** "1234,56", "1.234,56", "1234.56" ou "1234" → centavos inteiros; qualquer outra forma é recusada (nunca adivinha). */
export function parseValorInformadoBem(texto: unknown): number {
  if (typeof texto !== 'string') throw new BemManualInvalidoError('valor', 'valor deve ser texto')
  let t = texto.trim().replace(/\s+/g, '').replace(/^R\$/, '')
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(t)
  if (!m) throw new BemManualInvalidoError('valor', 'valor inválido')
  return dinheiroDeTextoDecimal(`${m[1]}.${(m[2] ?? '').padEnd(2, '0')}`).centavos
}

const ROTULO_CAMPO: Record<string, HistoricoBemManualIpc['rotulo']> = {
  registro: 'registro',
  descricao: 'descricao',
  tipo: 'tipo',
  valorCentavos: 'valor',
  dataReferencia: 'data',
  estado: 'estado'
}

async function historico(db: Kysely<Database>, bemId: number): Promise<HistoricoBemManualIpc[]> {
  return (await historicoDoBem(db, bemId)).map<HistoricoBemManualIpc>((h) => {
    const rotulo = ROTULO_CAMPO[h.campo] ?? 'registro'
    const ehDinheiro = rotulo === 'valor'
    return {
      rotulo,
      anterior: ehDinheiro && h.valorAnterior !== null ? dinheiro(Number(h.valorAnterior)) : h.valorAnterior,
      novo: ehDinheiro && h.valorNovo !== null ? dinheiro(Number(h.valorNovo)) : h.valorNovo,
      dinheiro: ehDinheiro,
      quando: h.alteradoEm
    }
  })
}

async function paraIpc(db: Kysely<Database>, l: BemManualLinha, pontosBase: number | null): Promise<BemManualIpc> {
  return {
    chave: l.chaveSolicitacao,
    descricao: l.descricao,
    tipo: l.tipo,
    valor: dinheiro(l.valorCentavos),
    data: l.dataReferencia,
    estado: l.estado,
    versao: l.versao,
    criadoEm: l.criadoEm,
    atualizadoEm: l.atualizadoEm,
    motivoRemocao: l.motivoRemocao,
    participacaoPercentual: pontosBase === null ? null : pontosBase / 100,
    historico: await historico(db, l.id)
  }
}

/** Todos os bens (ativos e removidos, para auditoria), o subtotal declarado dos ATIVOS e a participação de cada ativo nele. */
export async function listarBensManuaisIpc(db: Kysely<Database>): Promise<ListagemBensManuaisIpc> {
  const linhas = await listarBensManuais(db, true)
  const ativos = linhas.filter((l) => l.estado === 'ativo')
  const resumo = resumirDeclarado(ativos.map((l) => ({ chave: l.chaveSolicitacao, valorCentavos: l.valorCentavos })))
  const pontos = new Map(resumo.participacoes.map((p) => [p.chave, p.pontosBase]))
  const bens: BemManualIpc[] = []
  for (const l of linhas) bens.push(await paraIpc(db, l, l.estado === 'ativo' ? (pontos.get(l.chaveSolicitacao) ?? null) : null))
  return { bens, subtotalDeclarado: resumo.subtotalCentavos === null ? null : dinheiro(resumo.subtotalCentavos) }
}

function falha(erro: unknown): ResultadoBemManualIpc {
  if (erro instanceof BemManualInvalidoError) return { ok: false, motivo: 'campo-invalido', campo: erro.campo }
  if (erro instanceof BemManualError) {
    return { ok: false, motivo: erro.codigo === 'conflito-de-versao' ? 'versao-antiga' : erro.codigo }
  }
  console.error('[aureon] falha em ação de bem manual.')
  return { ok: false, motivo: 'erro' }
}

async function resposta(db: Kysely<Database>, chave: string, reaproveitado?: boolean): Promise<ResultadoBemManualIpc> {
  const l = await obterBemPorChave(db, chave)
  if (!l) return { ok: false, motivo: 'nao-encontrado' }
  const lista = await listarBensManuaisIpc(db)
  const dto = lista.bens.find((b) => b.chave === chave)!
  return { ok: true, bem: dto, subtotalDeclarado: lista.subtotalDeclarado, ...(reaproveitado === undefined ? {} : { reaproveitado }) }
}

export async function cadastrarBemManualIpc(db: Kysely<Database>, entrada: CadastrarBemManualIpcInput): Promise<ResultadoBemManualIpc> {
  try {
    const { reaproveitado } = await cadastrarBemManual(db, {
      chaveSolicitacao: entrada.chave,
      descricao: entrada.descricao,
      tipo: entrada.tipo,
      valorCentavos: parseValorInformadoBem(entrada.valor),
      dataReferencia: entrada.data
    })
    return await resposta(db, entrada.chave, reaproveitado)
  } catch (e) {
    return falha(e)
  }
}

export async function editarBemManualIpc(db: Kysely<Database>, entrada: EditarBemManualIpcInput): Promise<ResultadoBemManualIpc> {
  try {
    await editarBemManual(db, {
      chave: entrada.chave,
      versaoEsperada: entrada.versaoEsperada,
      ...(entrada.descricao !== undefined ? { descricao: entrada.descricao } : {}),
      ...(entrada.tipo !== undefined ? { tipo: entrada.tipo } : {}),
      ...(entrada.valor !== undefined ? { valorCentavos: parseValorInformadoBem(entrada.valor) } : {}),
      ...(entrada.data !== undefined ? { dataReferencia: entrada.data } : {})
    })
    return await resposta(db, entrada.chave)
  } catch (e) {
    return falha(e)
  }
}

export async function removerBemManualIpc(db: Kysely<Database>, entrada: RemoverBemManualIpcInput): Promise<ResultadoBemManualIpc> {
  try {
    await removerBemManual(db, { chave: entrada.chave, versaoEsperada: entrada.versaoEsperada, motivo: entrada.motivo ?? null })
    return await resposta(db, entrada.chave)
  } catch (e) {
    return falha(e)
  }
}

// ---------------------------------------------------------------------------- validação de fronteira (IPC)

const texto = (v: unknown) => (typeof v === 'string' ? v : '')
const versao = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : -1)

export function validarCadastrarBemInput(bruto: unknown): CadastrarBemManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return { chave: texto(b['chave']), descricao: texto(b['descricao']), tipo: texto(b['tipo']), valor: texto(b['valor']), data: texto(b['data']) }
}

export function validarEditarBemInput(bruto: unknown): EditarBemManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return {
    chave: texto(b['chave']),
    versaoEsperada: versao(b['versaoEsperada']),
    ...(b['descricao'] !== undefined ? { descricao: texto(b['descricao']) } : {}),
    ...(b['tipo'] !== undefined ? { tipo: texto(b['tipo']) } : {}),
    ...(b['valor'] !== undefined ? { valor: texto(b['valor']) } : {}),
    ...(b['data'] !== undefined ? { data: texto(b['data']) } : {})
  }
}

export function validarRemoverBemInput(bruto: unknown): RemoverBemManualIpcInput {
  const b = (bruto ?? {}) as Record<string, unknown>
  return { chave: texto(b['chave']), versaoEsperada: versao(b['versaoEsperada']), motivo: b['motivo'] === undefined || b['motivo'] === null ? null : texto(b['motivo']) }
}
