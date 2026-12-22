import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { resolverCategoriaAtivo, resolverCategoriaAtivoPorNomeAbreviado, type ResultadoMapeamentoAtivo } from '../domain/mapeamento-categoria-ativo.js'
import { CATEGORIA_OPCOES, pareceCodigoOpcaoB3, SUBCATEGORIA_OPCOES } from '../domain/opcoes.js'
import { identificarAtivo } from '../domain/identidade-ativo.js'
import { resolverRegraAprendida } from '../domain/aprendizado-classificacao-patrimonial.js'
import { classeEstruturalDaPosicao, parPadraoDaPosicao, VERSAO_PAR_PADRAO_PATRIMONIAL } from '../domain/classificacao-patrimonial-estrutural.js'
import { atualizarProvenienciaPatrimonialAutomatica, corrigirClassificacao, obterOrigemClassificacao, type OpcoesOrigemCorrecao } from '../persistence/repositorio-classificacao.js'
import { obterChaveObservadaPosicao } from '../persistence/repositorio-consulta.js'
import { listarMapeamentosAtivosAtivos } from '../persistence/repositorio-mapeamento-ativo.js'
import { listarCatalogoBaseAtivo, listarEstruturalBaseAtivo, obterBaseAtiva } from '../persistence/repositorio-base-conhecimento.js'
import { listarRegrasAprendidasAtivas } from '../persistence/repositorio-regra-aprendida-patrimonial.js'
import type { AcoesCorrecaoClassificacao } from '../domain/classificacao.js'

/**
 * Orquestra a classificação patrimonial automática determinística (Fase 4
 * — taxonomia patrimonial), agora com a regra
 * manual aprendida como a fonte
 * de MAIOR precedência entre as automáticas. Ordem (E4 — base de conhecimento):
 * manual da ocorrência (checado primeiro) > manual aprendida > CATÁLOGO de ativos
 * (da versão ativa da base de conhecimento e/ou da planilha importada: Código Ativo/nome →
 * Categoria/Subcategoria) > regra estrutural: opção B3 (decisão de produto) >
 * classe ESTRUTURAL da base (código B3 de ação/BDR, bloco declarado pelo documento, indexador do Tesouro;
 * `classificacao-patrimonial-estrutural.ts`, com o par validado pelo catálogo do próprio usuário) > sem
 * classificação. As fontes são disjuntas por desenho (opção nunca é catalogada; a classe estrutural só
 * vale quando o catálogo não tem a chave), então a ordem entre elas nunca muda o resultado de um ativo.
 * Divergência entre o catálogo da base e o importado é conflito (fica para decisão). Nunca Tipo Econômico
 * (conceito de fluxo/Transacao, não se aplica a Posição).
 *
 * `resolverClassificacaoPatrimonial` é PURA (só lê); `aplicarClassificacaoPatrimonialPorRegra` grava, chamada por
 * `confirmarItemEReavaliar` logo depois que `entidade_definitiva` já existe — nunca a muta, só escreve em
 * `classificacao_financeira`/`classificacao_historico`. `reavaliarClassificacaoPatrimonial` reaplica as regras às
 * posições já importadas (instalação, atualização ou reversão da base) e NUNCA toca decisão manual.
 */
export type OrigemClassificacaoPatrimonial = 'manual_aprendida' | 'bdi' | 'catalogo_base' | 'regra_estrutural' | 'estrutural_base' | 'padrao_produto'

export type ResultadoClassificacaoPatrimonialAutomatica =
  | { tipo: 'aplicado'; categoria: string; subcategoria: string; versao: number; origem: OrigemClassificacaoPatrimonial }
  | {
      tipo: 'nao_aplicado'
      motivo: 'classificacao_manual_existente' | 'nao_e_posicao' | 'sem_chave_observada' | 'sem_correspondencia' | 'conflito' | 'conflito_versao'
    }

type MotivoNaoAplicado = Extract<ResultadoClassificacaoPatrimonialAutomatica, { tipo: 'nao_aplicado' }>['motivo']

type Resolucao =
  | { tipo: 'resolvido'; categoria: string; subcategoria: string; opcoesOrigem: OpcoesOrigemCorrecao; origem: OrigemClassificacaoPatrimonial; versaoAtual: number }
  | { tipo: 'nao_aplicavel'; motivo: MotivoNaoAplicado; origemAtual: { origem: string | null; versao: number } }

/** Posições identificadas por NOME (não por código): são as únicas em que o nome abreviado ou estendido de um fundo do catálogo é evidência (S7). */
const ORIGENS_TIPO_POR_NOME: ReadonlySet<string> = new Set(['posicao-ativos', 'posicao-xp', 'posicao-btg-fundos'])

type Catalogo =
  | { tipo: 'sem_correspondencia' }
  | { tipo: 'conflito' }
  | { tipo: 'unica'; categoria: string; subcategoria: string; id: number; versao: number; fonte: 'base' | 'importada' }

/** Combina o catálogo da base com o importado: as duas fontes concordando é única (proveniência da base); divergindo é conflito. */
function combinarCatalogos(base: ResultadoMapeamentoAtivo, importado: ResultadoMapeamentoAtivo): Catalogo {
  if (base.tipo === 'conflito' || importado.tipo === 'conflito') return { tipo: 'conflito' }
  if (base.tipo === 'correspondencia_unica' && importado.tipo === 'correspondencia_unica') {
    if (base.categoria !== importado.categoria || base.subcategoria !== importado.subcategoria) return { tipo: 'conflito' }
  }
  if (base.tipo === 'correspondencia_unica') return { tipo: 'unica', categoria: base.categoria, subcategoria: base.subcategoria, id: base.mapeamentoId, versao: base.mapeamentoVersao, fonte: 'base' }
  if (importado.tipo === 'correspondencia_unica') return { tipo: 'unica', categoria: importado.categoria, subcategoria: importado.subcategoria, id: importado.mapeamentoId, versao: importado.mapeamentoVersao, fonte: 'importada' }
  return { tipo: 'sem_correspondencia' }
}

async function resolverClassificacaoPatrimonial(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<Resolucao> {
  const origemAtual = await obterOrigemClassificacao(db, entidadeDefinitivaId)
  const recusa = (motivo: MotivoNaoAplicado): Resolucao => ({ tipo: 'nao_aplicavel', motivo, origemAtual })
  if (origemAtual.origem === 'manual') return recusa('classificacao_manual_existente')

  const observado = await obterChaveObservadaPosicao(db, entidadeDefinitivaId)
  if (observado === null) return recusa('nao_e_posicao')
  if (observado.chave.trim() === '') return recusa('sem_chave_observada')

  // Regra manual aprendida — maior precedência entre as fontes automáticas, mas nunca sobrescreve manual (já recusado acima). Nunca varre o
  // histórico: só consulta a identidade desta entidade específica.
  const identidade = identificarAtivo(observado.chave, observado.origemTipo)
  const regraAprendida = resolverRegraAprendida(identidade, await listarRegrasAprendidasAtivas(db))
  if (regraAprendida.tipo === 'correspondencia_unica') {
    return {
      tipo: 'resolvido',
      categoria: regraAprendida.categoria,
      subcategoria: regraAprendida.subcategoria,
      origem: 'manual_aprendida',
      versaoAtual: origemAtual.versao,
      opcoesOrigem: { origem: 'manual', regraAprendidaPatrimonialId: regraAprendida.regraId, regraAprendidaPatrimonialVersaoAplicada: regraAprendida.regraVersao }
    }
  }

  const [catalogoBase, importados] = await Promise.all([listarCatalogoBaseAtivo(db), listarMapeamentosAtivosAtivos(db)])
  const catalogo = combinarCatalogos(resolverCategoriaAtivo(observado.chave, catalogoBase), resolverCategoriaAtivo(observado.chave, importados))
  if (catalogo.tipo === 'conflito') return recusa('conflito')
  if (catalogo.tipo === 'unica') {
    return {
      tipo: 'resolvido',
      categoria: catalogo.categoria,
      subcategoria: catalogo.subcategoria,
      origem: catalogo.fonte === 'base' ? 'catalogo_base' : 'bdi',
      versaoAtual: origemAtual.versao,
      opcoesOrigem:
        catalogo.fonte === 'base'
          ? { origem: 'regra', regraBaseId: catalogo.id, regraBaseVersaoAplicada: catalogo.versao }
          : { origem: 'regra', mapeamentoAtivoId: catalogo.id, mapeamentoAtivoVersaoAplicada: catalogo.versao }
    }
  }

  // Nome abreviado/estendido de um fundo do catálogo (S7): só para posições identificadas por NOME (não por código) e só quando todas as entradas que casam concordam no par.
  if (ORIGENS_TIPO_POR_NOME.has(observado.origemTipo)) {
    const porNome = combinarCatalogos(resolverCategoriaAtivoPorNomeAbreviado(observado.chave, catalogoBase), resolverCategoriaAtivoPorNomeAbreviado(observado.chave, importados))
    if (porNome.tipo === 'unica') {
      return {
        tipo: 'resolvido',
        categoria: porNome.categoria,
        subcategoria: porNome.subcategoria,
        origem: porNome.fonte === 'base' ? 'catalogo_base' : 'bdi',
        versaoAtual: origemAtual.versao,
        opcoesOrigem:
          porNome.fonte === 'base'
            ? { origem: 'regra', regraBaseId: porNome.id, regraBaseVersaoAplicada: porNome.versao }
            : { origem: 'regra', mapeamentoAtivoId: porNome.id, mapeamentoAtivoVersaoAplicada: porNome.versao }
      }
    }
  }

  // Fontes secundárias, independentes do catálogo. Opção B3 nunca aparece catalogada (ausência estrutural do instrumento, não lacuna de dado) —
  // nunca herda a Categoria/Subcategoria do ativo-objeto.
  if (pareceCodigoOpcaoB3(observado.chave)) {
    return { tipo: 'resolvido', categoria: CATEGORIA_OPCOES, subcategoria: SUBCATEGORIA_OPCOES, origem: 'regra_estrutural', versaoAtual: origemAtual.versao, opcoesOrigem: { origem: 'regra' } }
  }
  const classe = classeEstruturalDaPosicao({ origemTipo: observado.origemTipo, classeDeclarada: observado.classeDeclarada, chave: observado.chave })
  if (classe !== null) {
    const par = (await listarEstruturalBaseAtivo(db)).get(classe)
    if (par !== undefined) {
      return {
        tipo: 'resolvido',
        categoria: par.categoria,
        subcategoria: par.subcategoria,
        origem: 'estrutural_base',
        versaoAtual: origemAtual.versao,
        opcoesOrigem: { origem: 'regra', regraBaseId: par.id, regraBaseVersaoAplicada: par.versao }
      }
    }
  }
  // D2 (pós-, opção b restrita): SEM nenhuma versão da base ativa, a evidência estrutural/declarada recebe o par da taxonomia PADRÃO do produto. Com a base
  // ativa nunca atua (a taxonomia do usuário governa e a reavaliação da ativação substitui ou retira este par). Perde para qualquer fonte acima e para decisão manual.
  if ((await obterBaseAtiva(db)) === null) {
    const padrao = parPadraoDaPosicao({ origemTipo: observado.origemTipo, classeDeclarada: observado.classeDeclarada, chave: observado.chave })
    if (padrao !== null) {
      return {
        tipo: 'resolvido',
        categoria: padrao.categoria,
        subcategoria: padrao.subcategoria,
        origem: 'padrao_produto',
        versaoAtual: origemAtual.versao,
        opcoesOrigem: { origem: 'regra', regraPadraoChave: padrao.chave, regraPadraoVersaoAplicada: VERSAO_PAR_PADRAO_PATRIMONIAL }
      }
    }
  }
  return recusa('sem_correspondencia')
}

export async function aplicarClassificacaoPatrimonialPorRegra(
  db: Kysely<Database>,
  entidadeDefinitivaId: number
): Promise<ResultadoClassificacaoPatrimonialAutomatica> {
  const r = await resolverClassificacaoPatrimonial(db, entidadeDefinitivaId)
  if (r.tipo === 'nao_aplicavel') return { tipo: 'nao_aplicado', motivo: r.motivo }

  const acoes: AcoesCorrecaoClassificacao = {
    categoria: { acao: 'definir', valor: r.categoria },
    subcategoria: { acao: 'definir', valor: r.subcategoria }
  }
  const resultado = await corrigirClassificacao(db, entidadeDefinitivaId, r.versaoAtual, acoes, r.opcoesOrigem)
  if (!resultado.sucesso) return { tipo: 'nao_aplicado', motivo: 'conflito_versao' }
  return { tipo: 'aplicado', categoria: r.categoria, subcategoria: r.subcategoria, versao: resultado.versao, origem: r.origem }
}

/**
 * Depois que o usuário classifica UMA posição (e a regra do ativo é criada/atualizada), as posições JÁ importadas da MESMA identidade de ativo
 * que seguem SEM classificação (outros meses/documentos) recebem a mesma regra — hoje só as futuras a recebiam, e o mesmo ativo recorrente
 * era decidido de novo a cada mês. Escopo estreito: só posição SEM categoria e sem decisão manual; só quando a fonte que decide é a regra
 * aprendida (catálogo/estrutural não entram aqui); nunca altera classificação existente, manual ou automática. Idempotente. A titularidade
 * da posição não participa: classe do ativo ≠ propriedade (titulares A e B seguem separados).
 */
export async function aplicarRegraAprendidaAsPosicoesSemClassificacao(db: Kysely<Database>, exceto: number): Promise<number> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .leftJoin('classificacao_financeira as cf', 'cf.entidade_definitiva_id', 'ed.id')
    .select(['ed.id as id'])
    .where('ed.tipo', '=', 'posicao-observada')
    .where('ed.excluida_em', 'is', null)
    .where('ed.id', '!=', exceto)
    .where('cf.categoria', 'is', null)
    .where((eb) => eb.or([eb('cf.origem', 'is', null), eb('cf.origem', '!=', 'manual')]))
    .orderBy('ed.id')
    .execute()
  let propagadas = 0
  for (const l of linhas) {
    const res = await resolverClassificacaoPatrimonial(db, l.id)
    if (res.tipo !== 'resolvido' || res.origem !== 'manual_aprendida') continue
    const gravado = await corrigirClassificacao(db, l.id, res.versaoAtual, { categoria: { acao: 'definir', valor: res.categoria }, subcategoria: { acao: 'definir', valor: res.subcategoria } }, res.opcoesOrigem)
    if (gravado.sucesso) propagadas += 1
  }
  return propagadas
}

export interface ResultadoReavaliacaoPatrimonial {
  /** Posições automáticas que ganharam ou mudaram de classificação. */
  reavaliadas: number
  /** Posições automáticas que perderam a classificação porque nenhuma regra atual a sustenta. */
  retiradas: number
  semMudanca: number
  /** Mesmo par, outra fonte decidindo agora (ex.: padrão do produto → base ativada): só a proveniência auditável foi atualizada. */
  provenienciaAtualizada: number
  manualPreservada: number
  falhas: number
}

/**
 * Reaplica o catálogo e as classes estruturais às posições JÁ importadas — depois de instalar, atualizar ou reverter a base. Só toca classificação
 * AUTOMÁTICA (origem 'regra') ou ausente; decisão manual (inclusive a reaplicada por aprendizado) nunca é alterada. Idempotente: sem mudança de
 * regra, nada é gravado. Uma classificação automática que nenhuma regra sustenta mais é RETIRADA; conflito ou ausência de regra nunca inventa categoria.
 */
export async function reavaliarClassificacaoPatrimonial(db: Kysely<Database>): Promise<ResultadoReavaliacaoPatrimonial> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .leftJoin('classificacao_financeira as cf', 'cf.entidade_definitiva_id', 'ed.id')
    .select(['ed.id as id', 'cf.origem as origem', 'cf.categoria as categoria', 'cf.subcategoria as subcategoria', 'cf.regra_base_id as regraBaseId', 'cf.mapeamento_ativo_id as mapeamentoAtivoId', 'cf.regra_padrao_chave as regraPadraoChave'])
    .where('ed.tipo', '=', 'posicao-observada')
    .where('ed.excluida_em', 'is', null)
    .orderBy('ed.id')
    .execute()
  const r: ResultadoReavaliacaoPatrimonial = { reavaliadas: 0, retiradas: 0, semMudanca: 0, provenienciaAtualizada: 0, manualPreservada: 0, falhas: 0 }
  for (const l of linhas) {
    if (l.origem === 'manual') {
      r.manualPreservada += 1
      continue
    }
    const res = await resolverClassificacaoPatrimonial(db, l.id)
    if (res.tipo === 'resolvido') {
      if (res.categoria === l.categoria && res.subcategoria === l.subcategoria) {
        const o = res.opcoesOrigem
        const mesmaFonte = (o.regraBaseId ?? null) === l.regraBaseId && (o.mapeamentoAtivoId ?? null) === l.mapeamentoAtivoId && (o.regraPadraoChave ?? null) === l.regraPadraoChave
        if (!mesmaFonte && l.origem === 'regra' && o.origem === 'regra' && (await atualizarProvenienciaPatrimonialAutomatica(db, l.id, res.versaoAtual, o)).atualizada) r.provenienciaAtualizada += 1
        else r.semMudanca += 1
        continue
      }
      const gravado = await corrigirClassificacao(db, l.id, res.versaoAtual, { categoria: { acao: 'definir', valor: res.categoria }, subcategoria: { acao: 'definir', valor: res.subcategoria } }, res.opcoesOrigem)
      if (gravado.sucesso) r.reavaliadas += 1
      else r.falhas += 1
      continue
    }
    if (res.motivo === 'classificacao_manual_existente') {
      r.manualPreservada += 1
      continue
    }
    if (l.origem === 'regra' && l.categoria !== null) {
      const gravado = await corrigirClassificacao(db, l.id, res.origemAtual.versao, { categoria: { acao: 'limpar' }, subcategoria: { acao: 'limpar' } }, { origem: 'regra' })
      if (gravado.sucesso) r.retiradas += 1
      else r.falhas += 1
      continue
    }
    r.semMudanca += 1
  }
  return r
}
