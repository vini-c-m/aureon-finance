import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  aplicarCorrecaoClassificacaoNaTransacao,
  obterClassificacao,
  obterHistorico,
  obterOrigemClassificacao,
  obterProvenienciaAprendidaTransacao,
  obterIdsClassificadosPorRegraAprendidaPatrimonial,
  ClassificacaoInvalidaError
} from '../persistence/repositorio-classificacao.js'
import { obterOrigemTipoEntidade } from '../persistence/repositorio-consulta.js'
import { ensinarTerceiros, registrarContradicaoTerceiros } from './regra-terceiros.js'
import { obterRegraPorId } from '../persistence/repositorio-regra-aprendida-transacao.js'
import { lerContextoAprendizadoCorrecao, obterSugestaoParaTransacao, registrarAprendizadoDaCorrecao } from './aprendizado-despesas.js'
import { regraAprendidaDecidiriaNovaOcorrencia } from './classificar-por-regra.js'

export { esquecerRegraAprendidaIpc, recusarSugestaoAprendidaIpc } from './aprendizado-despesas.js'
import { obterInstituicao } from '../domain/instituicao.js'
import type { AcaoCampo, AcoesCorrecaoClassificacao } from '../domain/classificacao.js'
import { buscarEquivalentesParaLote, aplicarClassificacaoEmLote } from './classificacao-lote.js'
import type { RegimeLeitura } from './regime-leitura-santander.js'
import { atualizarFinalidadeNaoIdentificada } from './reconhecer-finalidade-nao-identificada.js'
import type {
  AcaoCampoIpc,
  AplicarClassificacaoEmLoteInput,
  AplicarSugestaoInput,
  AplicarClassificacaoEmLoteResultadoIpc,
  BuscarEquivalentesResultadoIpc,
  ClassificacaoIpc,
  CorrigirClassificacaoInput,
  CorrigirClassificacaoResult,
  ResultadoEnsinoTerceirosIpc,
  HistoricoClassificacaoEntradaIpc
} from './ipc-contract.js'

/** Payload de IPC malformado — validação de fronteira defensiva, mesmo padrão dos demais handlers. */
export class PayloadClassificacaoInvalidoError extends Error {}

export function validarEntidadeDefinitivaId(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new PayloadClassificacaoInvalidoError('entidadeDefinitivaId inválido')
  }
  return raw
}

function validarAcaoCampoIpc(raw: unknown, nomeCampo: string): AcaoCampoIpc | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'object' || raw === null) {
    throw new PayloadClassificacaoInvalidoError(`${nomeCampo} inválido`)
  }
  const { acao } = raw as Record<string, unknown>
  if (acao === 'limpar') return { acao: 'limpar' }
  if (acao === 'definir') {
    const valor = (raw as Record<string, unknown>)['valor']
    if (typeof valor !== 'string' || valor.length === 0) {
      throw new PayloadClassificacaoInvalidoError(`${nomeCampo}.valor inválido`)
    }
    return { acao: 'definir', valor }
  }
  throw new PayloadClassificacaoInvalidoError(`${nomeCampo}.acao inválida`)
}

export function validarCorrigirClassificacaoInput(raw: unknown): CorrigirClassificacaoInput {
  if (typeof raw !== 'object' || raw === null) {
    throw new PayloadClassificacaoInvalidoError('payload ausente')
  }
  const input = raw as Record<string, unknown>
  const entidadeDefinitivaId = validarEntidadeDefinitivaId(input['entidadeDefinitivaId'])
  const versaoEsperada = input['versaoEsperada']
  if (typeof versaoEsperada !== 'number' || !Number.isInteger(versaoEsperada) || versaoEsperada < 0) {
    throw new PayloadClassificacaoInvalidoError('versaoEsperada inválida')
  }
  if (input['confirmarReaprendizado'] !== undefined && typeof input['confirmarReaprendizado'] !== 'boolean') throw new PayloadClassificacaoInvalidoError('confirmarReaprendizado inválido')
  // "Voltar a lembrar" não altera a movimentação — os campos de classificação são ignorados.
  if (input['confirmarReaprendizado'] === true) return { entidadeDefinitivaId, versaoEsperada, confirmarReaprendizado: true }
  return {
    entidadeDefinitivaId,
    versaoEsperada,
    tipoEconomico: validarAcaoCampoIpc(input['tipoEconomico'], 'tipoEconomico'),
    categoria: validarAcaoCampoIpc(input['categoria'], 'categoria'),
    subcategoria: validarAcaoCampoIpc(input['subcategoria'], 'subcategoria'),
    carteira: validarAcaoCampoIpc(input['carteira'], 'carteira'),
    terceiro: validarAcaoCampoIpc(input['terceiro'], 'terceiro'),
    soDestaVez: validarSoDestaVez(input['soDestaVez']),
    ensinarTerceiros: input['ensinarTerceiros'] === true ? true : undefined
  }
}

function validarSoDestaVez(raw: unknown): boolean | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'boolean') throw new PayloadClassificacaoInvalidoError('soDestaVez inválido')
  return raw
}

/** Ausência do campo (IPC) = preservar (domínio); presença sempre carrega uma ação explícita. */
function paraAcaoCampo<T extends string>(acaoIpc: AcaoCampoIpc | undefined): AcaoCampo<T> | undefined {
  if (acaoIpc === undefined) return undefined
  if (acaoIpc.acao === 'limpar') return { acao: 'limpar' }
  return { acao: 'definir', valor: acaoIpc.valor as T }
}

export async function obterClassificacaoIpc(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<ClassificacaoIpc> {
  const [classificacao, origemTipo, origemClassificacao, proveniencia] = await Promise.all([
    obterClassificacao(db, entidadeDefinitivaId),
    obterOrigemTipoEntidade(db, entidadeDefinitivaId),
    obterOrigemClassificacao(db, entidadeDefinitivaId),
    obterProvenienciaAprendidaTransacao(db, entidadeDefinitivaId)
  ])
  const regraAprendida = proveniencia === null ? null : await obterRegraPorId(db, proveniencia.regraId)
  return {
    tipoEconomico: classificacao.tipoEconomico,
    categoria: classificacao.categoria,
    subcategoria: classificacao.subcategoria,
    carteira: classificacao.carteira,
    ...(classificacao.tipoEconomico === 'CompraTerceiros' ? { terceiro: classificacao.terceiro ?? null } : {}),
    instituicao: origemTipo === null ? null : obterInstituicao(origemTipo),
    versao: classificacao.versao,
    origem: origemClassificacao.origem,
    aprendidaDeDecisaoAnterior: proveniencia !== null || (await obterIdsClassificadosPorRegraAprendidaPatrimonial(db, [entidadeDefinitivaId])).has(entidadeDefinitivaId),
    regraAprendidaAtiva: regraAprendida?.estado.status === 'ativa',
    sugestaoAprendida: await obterSugestaoParaTransacao(db, entidadeDefinitivaId).catch(() => null)
  }
}

export function validarAplicarSugestaoInput(raw: unknown): AplicarSugestaoInput {
  if (typeof raw !== 'object' || raw === null) throw new PayloadClassificacaoInvalidoError('payload ausente')
  const input = raw as Record<string, unknown>
  const versaoEsperada = input['versaoEsperada']
  if (typeof versaoEsperada !== 'number' || !Number.isInteger(versaoEsperada) || versaoEsperada < 0) throw new PayloadClassificacaoInvalidoError('versaoEsperada inválida')
  return { entidadeDefinitivaId: validarEntidadeDefinitivaId(input['entidadeDefinitivaId']), versaoEsperada, soDestaVez: validarSoDestaVez(input['soDestaVez']) }
}

/**
 * Confirma a sugestão de uma regra candidata pela MESMA correção humana de sempre (`corrigirClassificacaoIpc`): o alvo vem do backend (a
 * regra candidata atual), nunca do renderer; "Aplicar e lembrar" conta como decisão humana (pode ativar a regra, conforme S1) e
 * "Só desta vez" aplica sem contar como evidência.
 */
export async function aplicarSugestaoIpc(db: Kysely<Database>, input: AplicarSugestaoInput, regime: RegimeLeitura = {}): Promise<CorrigirClassificacaoResult> {
  const sugestao = await obterSugestaoParaTransacao(db, input.entidadeDefinitivaId)
  if (sugestao === null) return { sucesso: false, motivo: 'invalido', mensagem: 'Esta sugestão não está mais disponível.' }
  return corrigirClassificacaoIpc(
    db,
    {
      entidadeDefinitivaId: input.entidadeDefinitivaId,
      versaoEsperada: input.versaoEsperada,
      categoria: { acao: 'definir', valor: sugestao.categoria },
      subcategoria: { acao: 'definir', valor: sugestao.subcategoria },
      ...(sugestao.tipoEconomico === null ? {} : { tipoEconomico: { acao: 'definir' as const, valor: sugestao.tipoEconomico } }),
      soDestaVez: input.soDestaVez === true
    },
    regime
  )
}

export async function historicoClassificacaoIpc(
  db: Kysely<Database>,
  entidadeDefinitivaId: number
): Promise<HistoricoClassificacaoEntradaIpc[]> {
  return obterHistorico(db, entidadeDefinitivaId)
}

/**
 * Orquestra a correção auditada. Traduz o contrato de IPC
 * (ausência de campo = preservar) para o contrato de domínio (ação
 * explícita por campo) e nunca repassa mensagem técnica de erro ao
 * renderer — só o resultado tipado seguro.
 */
/**
 * Correção INDIVIDUAL, fora do lote. Para Itaú E Santander, o regime é revalidado DENTRO da mesma transação
 * da escrita (`corrigirClassificacao` → `aplicarCorrecaoClassificacaoNaTransacao`), nunca como um pré-check
 * separado — fecha a corrida entre "abrir o editor" e "salvar". A
 * lacuna do Santander (auditada e reportada na fatia anterior — correção individual de extrato não vigente
 * era aceita sem verificação) está fechada aqui, com a mesma disciplina já usada para o Itaú.
 */
export async function corrigirClassificacaoIpc(
  db: Kysely<Database>,
  input: CorrigirClassificacaoInput,
  regime: RegimeLeitura = {}
): Promise<CorrigirClassificacaoResult> {
  const acoes: AcoesCorrecaoClassificacao = {
    tipoEconomico: paraAcaoCampo(input.tipoEconomico),
    categoria: paraAcaoCampo(input.categoria),
    subcategoria: paraAcaoCampo(input.subcategoria),
    carteira: paraAcaoCampo(input.carteira),
    terceiro: paraAcaoCampo(input.terceiro)
  }

  if (input.confirmarReaprendizado === true) return voltarALembrarIpc(db, input)
  try {
    // Correção da ocorrência + o que ela significa para o conhecimento aprendido, na MESMA transação (atomicidade). A leitura da
    // proveniência vem ANTES da escrita, que a limpa. Falha de vigência/versão devolve sem tocar o conhecimento.
    const { resultado, aprendizado, terceiros } = await db.transaction().execute(async (trx) => {
      const contexto = await lerContextoAprendizadoCorrecao(trx, input.entidadeDefinitivaId)
      // A regra de terceiros que classificou esta compra (se houver) é lida ANTES da escrita, que limpa a proveniência.
      const provTerceiros = await trx.selectFrom('classificacao_financeira').select(['regra_terceiros_id']).where('entidade_definitiva_id', '=', input.entidadeDefinitivaId).executeTakeFirst()
      const correcao = await aplicarCorrecaoClassificacaoNaTransacao(trx, input.entidadeDefinitivaId, input.versaoEsperada, acoes, undefined, {
        filtroVigenciaItauAtivo: regime.filtroVigenciaItau === true,
        filtroVigenciaSantanderAtivo: regime.filtroVigenciaSantander === true
      })
      if (!correcao.sucesso) return { resultado: correcao, aprendizado: 'nenhum' as const, terceiros: undefined }
      const resumo = await registrarAprendizadoDaCorrecao(trx, {
        entidadeDefinitivaId: input.entidadeDefinitivaId,
        contexto,
        alterado: correcao.alterado,
        soDestaVez: input.soDestaVez === true,
        categoriaDefinidaNestaCorrecao: input.categoria?.acao === 'definir' || input.subcategoria?.acao === 'definir',
        // O aviso só diz "vai lembrar" quando a regra realmente decidiria uma ocorrência nova igual
        sonda: regraAprendidaDecidiriaNovaOcorrencia
      })
      // Compras de terceiros: contradição suspende a regra que classificou; ensinar cria/atualiza a regra — tudo na MESMA transação.
      let terceiros: ResultadoEnsinoTerceirosIpc | undefined
      const final = await obterClassificacao(trx, input.entidadeDefinitivaId)
      if (provTerceiros?.regra_terceiros_id != null && input.soDestaVez !== true) {
        if (await registrarContradicaoTerceiros(trx, { regraId: provTerceiros.regra_terceiros_id, entidadeDefinitivaId: input.entidadeDefinitivaId, final: { tipoEconomico: final.tipoEconomico, terceiro: final.terceiro ?? null } })) terceiros = 'regra-suspensa'
      }
      if (input.ensinarTerceiros === true && final.tipoEconomico === 'CompraTerceiros' && final.terceiro != null) {
        const e = await ensinarTerceiros(trx, { entidadeDefinitivaId: input.entidadeDefinitivaId, terceiro: final.terceiro, categoria: final.categoria !== null && final.subcategoria !== null ? final.categoria : null, subcategoria: final.categoria !== null && final.subcategoria !== null ? final.subcategoria : null })
        terceiros = e.resultado
      }
      return { resultado: correcao, aprendizado: resumo, terceiros }
    })
    if (!resultado.sucesso) {
      if (resultado.motivo === 'fatura_nao_vigente') {
        return { sucesso: false, motivo: 'fatura_nao_vigente', mensagem: 'Esta fatura não é a que está em uso no grupo (há outra reemissão escolhida ou o grupo ainda não tem escolha). A correção não foi salva.' }
      }
      if (resultado.motivo === 'fatura_vigencia_indeterminada') {
        return { sucesso: false, motivo: 'fatura_vigencia_indeterminada', mensagem: 'Não foi possível confirmar qual versão desta fatura está em uso agora. A correção não foi salva.' }
      }
      if (resultado.motivo === 'extrato_santander_nao_vigente') {
        return { sucesso: false, motivo: 'extrato_santander_nao_vigente', mensagem: 'Este extrato não é o que está em uso no mês (há outra reemissão escolhida). A correção não foi salva.' }
      }
      if (resultado.motivo === 'extrato_santander_vigencia_nao_definida') {
        return {
          sucesso: false,
          motivo: 'extrato_santander_vigencia_nao_definida',
          mensagem: 'Ainda não está definido qual extrato Santander vale neste mês (conflito, extrato não avaliado ou sem cobertura registrada). A correção não foi salva.'
        }
      }
      if (resultado.motivo === 'extrato_santander_vigencia_indeterminada') {
        return { sucesso: false, motivo: 'extrato_santander_vigencia_indeterminada', mensagem: 'Não foi possível confirmar qual versão deste extrato está em uso agora. A correção não foi salva.' }
      }
      return { sucesso: false, motivo: 'conflito_versao', mensagem: 'Esta classificação foi alterada em outro lugar. Recarregue e tente novamente.' }
    }
    // Decisão humana sobre um PIX/TED desfaz o estado "Finalidade não identificada" desse lançamento (a leitura já o ignora; aqui o registro derivado também é atualizado).
    if (resultado.alterado) await atualizarFinalidadeNaoIdentificada(db)
    return { sucesso: true, versao: resultado.versao, alterado: resultado.alterado, aprendizado, ...(terceiros !== undefined ? { terceiros } : {}) }
  } catch (error) {
    if (error instanceof ClassificacaoInvalidaError) {
      const terceiros = /terceiro/i.test(error.message)
      return { sucesso: false, motivo: 'invalido', mensagem: terceiros ? 'Compra de terceiros vale só para compras de fatura de cartão e exige o nome da pessoa. Nada foi alterado.' : 'Não foi possível salvar esta correção.' }
    }
    throw error
  }
}

/**
 * "Voltar a lembrar" (pedido explícito do aviso, depois de salvar): reaprende a regra esquecida ou suspensa com a classificação que a pessoa salvou NESTA
 * movimentação. Não altera a movimentação; a versão precisa ser a mesma do salvamento (outra alteração no meio → recusa, nada muda). Repetir o pedido não grava nada.
 */
async function voltarALembrarIpc(db: Kysely<Database>, input: CorrigirClassificacaoInput): Promise<CorrigirClassificacaoResult> {
  return db.transaction().execute(async (trx) => {
    const atual = await obterClassificacao(trx, input.entidadeDefinitivaId)
    if (atual.versao !== input.versaoEsperada) return { sucesso: false as const, motivo: 'conflito_versao' as const, mensagem: 'Esta classificação foi alterada em outro lugar. Recarregue e tente novamente.' }
    const aprendizado = await registrarAprendizadoDaCorrecao(trx, {
      entidadeDefinitivaId: input.entidadeDefinitivaId,
      contexto: { regraAnteriorId: null },
      alterado: false,
      soDestaVez: false,
      categoriaDefinidaNestaCorrecao: true,
      pedido: 'voltar-a-lembrar',
      sonda: regraAprendidaDecidiriaNovaOcorrencia
    })
    return { sucesso: true as const, versao: atual.versao, alterado: false, aprendizado }
  })
}

export function validarAplicarClassificacaoEmLoteInput(raw: unknown): AplicarClassificacaoEmLoteInput {
  if (typeof raw !== 'object' || raw === null) {
    throw new PayloadClassificacaoInvalidoError('payload ausente')
  }
  const input = raw as Record<string, unknown>
  const idsRaw = input['entidadeDefinitivaIds']
  if (!Array.isArray(idsRaw) || idsRaw.length === 0 || !idsRaw.every((id) => typeof id === 'number' && Number.isInteger(id))) {
    throw new PayloadClassificacaoInvalidoError('entidadeDefinitivaIds inválido')
  }
  const tipoLote = validarAcaoCampoIpc(input['tipoEconomico'], 'tipoEconomico')
  // Compra de terceiros exige o nome da pessoa e nunca é replicada por semelhança de descrição: tem aprendizado próprio, com identidade segura.
  if (tipoLote?.acao === 'definir' && tipoLote.valor === 'CompraTerceiros') throw new PayloadClassificacaoInvalidoError('compra de terceiros não é aplicada em lote por semelhança')
  return {
    entidadeDefinitivaIds: idsRaw,
    tipoEconomico: tipoLote,
    categoria: validarAcaoCampoIpc(input['categoria'], 'categoria'),
    subcategoria: validarAcaoCampoIpc(input['subcategoria'], 'subcategoria'),
    carteira: validarAcaoCampoIpc(input['carteira'], 'carteira')
  }
}

export async function buscarEquivalentesIpc(db: Kysely<Database>, entidadeDefinitivaId: number, regime: RegimeLeitura = {}): Promise<BuscarEquivalentesResultadoIpc> {
  return buscarEquivalentesParaLote(db, entidadeDefinitivaId, regime)
}

/**
 * Orquestra a classificação em lote (correção pós-demo, item 10) — o
 * chamador (renderer) já obteve confirmação explícita do usuário antes de
 * invocar isto; aqui só traduz o contrato de IPC para o de domínio, mesmo
 * princípio de `corrigirClassificacaoIpc`.
 */
export async function aplicarClassificacaoEmLoteIpc(
  db: Kysely<Database>,
  input: AplicarClassificacaoEmLoteInput,
  regime: RegimeLeitura = {}
): Promise<AplicarClassificacaoEmLoteResultadoIpc> {
  const acoes: AcoesCorrecaoClassificacao = {
    tipoEconomico: paraAcaoCampo(input.tipoEconomico),
    categoria: paraAcaoCampo(input.categoria),
    subcategoria: paraAcaoCampo(input.subcategoria),
    carteira: paraAcaoCampo(input.carteira)
  }
  return aplicarClassificacaoEmLote(db, input.entidadeDefinitivaIds, acoes, regime)
}
