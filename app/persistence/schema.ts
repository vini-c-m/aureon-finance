import type { Generated } from 'kysely'

/**
 * Schema desta fundação. F0 trouxe só a tabela de prova (`app_meta`). F2-A
 *  adiciona a fundação
 * persistente do pipeline documental: identidade de `DocumentoFisico`,
 * continuidade por capacidade (`documento_processamento`) e os estágios
 * 1/2 do pipeline (`registro_extraido` / `item_proposto` —
 * ). Nenhuma entidade
 * definitiva (`Transacao`/`PosicaoObservada`/`ReceitaInvestimento`) existe
 * ainda.
 */

export interface SchemaMigrationsTable {
  version: number
  applied_at: string
}

/** Tabela de prova de FK — não é entidade de domínio financeiro. */
export interface AppMetaTable {
  id: number
  migration_version: number
  note: string
}

/**
 * `id` é sempre `sha256(bytes originais)` — bytes protegidos originais
 * quando o documento é protegido, nunca bytes decifrados
 * ("Pipeline de dados"; `app/domain/documento-fisico.ts`).
 */
export interface DocumentoFisicoTable {
  id: string
  criado_em: string
  /**
   * Nome do arquivo como apresentado pelo usuário (V1 UX premium, histórico
   * de documentos) — metadado real do documento, nunca usado por
   * detector/parser para decidir formato ou período (RN F1-A §6). `null`
   * para documentos persistidos antes desta coluna existir; nunca
   * retroativamente inventado. Só o primeiro nome apresentado é gravado —
   * reapresentações do mesmo documento nunca sobrescrevem (mesmo princípio
   * de `criado_em`).
   */
  nome_arquivo_original: string | null
}

/**
 * A EXISTÊNCIA de uma linha é o único sinal desta fase: significa que
 * `(documento_fisico_id, formato, capacidade, processamento_versao)` foi
 * concluído atomicamente e tem resultado persistido válido. Falha de
 * desbloqueio/detecção/parsing nunca cria linha aqui — a próxima
 * apresentação do documento tenta de novo.
 */
export interface DocumentoProcessamentoTable {
  id: Generated<number>
  documento_fisico_id: string
  formato: string
  capacidade: string
  processamento_versao: number
  criado_em: string
  /** Exclusão lógica: preenchida => processamento ignorado por toda leitura; a chave (doc, formato, capacidade, versão) é liberada com versão negativa. */
  excluido_em: Generated<string | null>
}

/**
 * Estágio 1 do pipeline (imutável): evidência extraída, um `payload_json`
 * por RegistroExtraido/ParcelaFuturaExtraida, fiel ao tipo de domínio que
 * já validou o dado (nunca achatado em colunas genéricas nem generalizado
 * entre formatos). `ordem` é 0-based, o índice de extração — nunca
 * derivado de `provenancia_json`.
 */
export interface RegistroExtraidoTable {
  id: Generated<number>
  processamento_id: number
  tipo: string
  ordem: number
  provenancia_json: string
  payload_json: string
  criado_em: string
}

/**
 * Estágio 2 do pipeline (em preparação, mutável a partir de fases
 * futuras): 1:1 com o RegistroExtraido que a originou. Nunca existe para
 * `registro_extraido.tipo = 'itau-fatura-parcela-futura'` — parcela
 * futura nunca vira LancamentoProposto.
 */
export interface ItemPropostoTable {
  id: Generated<number>
  registro_extraido_id: number
  tipo: string
  payload_json: string
  criado_em: string
}

/**
 * Decisão humana persistente. `chave_semantica` é
 * `NULL` quando a decisão não é agregável — SQLite trata cada `NULL` como
 * distinto em índice `UNIQUE`, então várias decisões do mesmo `tipo` sem
 * chave convivem livremente; uma chave não nula é que força reuso
 * (`UNIQUE(tipo, chave_semantica)`). `resposta_json` é a resposta humana
 * estruturada, nunca copy de UI.
 */
export interface DecisaoHumanaTable {
  id: Generated<number>
  tipo: string
  chave_semantica: string | null
  resposta_json: string
  criado_em: string
}

/** Associação decisão ↔ item_proposto — cada item só pode ser associado à mesma decisão uma vez. */
export interface DecisaoItemTable {
  id: Generated<number>
  decisao_id: number
  item_proposto_id: number
  criado_em: string
}

/**
 * Entidade definitiva
 * `Transacao` | `PosicaoObservada` | `ReceitaInvestimento`, distinguidas por
 * `tipo`. `UNIQUE(item_proposto_id)` é o mecanismo inteiro de idempotência —
 * um item só pode ser promovido uma vez, para sempre; confirmar de novo
 * reaproveita a linha existente, nunca duplica. `valor_principal_centavos`
 * é a representação monetária exata (inteiro de centavos,
 * `app/domain/dinheiro.ts`) do valor mais representativo da entidade
 * (`valor`/`valorReais` para Transacao/Receita, `saldoBruto` para Posição);
 * demais campos monetários (ex.: preço de fechamento/médio da Posição)
 * ficam em `payload_json`, também sempre como inteiro de centavos — nunca
 * `number` fracionário em nenhum campo financeiro persistido aqui.
 *
 * `periodo_ano`/`periodo_mes` (Fase 1 — "mês como contexto"):
 * contexto de consulta, resolvido no momento da promoção por
 * `resolverPeriodoEntidade` (app/domain/periodo.ts) a partir da evidência
 * temporal apropriada a cada tipo — nunca de `confirmado_em`/data de
 * importação. `NULL` quando o tipo não tem evidência compatível (ex.:
 * posicao-btg, posicao-ativos, receita-btg) — ausência preservada, nunca
 * aproximada a um mês.
 */
export interface EntidadeDefinitivaTable {
  id: Generated<number>
  item_proposto_id: number
  tipo: string
  valor_principal_centavos: number
  payload_json: string
  confirmado_em: string
  periodo_ano: number | null
  periodo_mes: number | null
  /** Exclusão lógica do documento de origem: preenchida => a entidade não participa de nenhuma leitura. Nunca altera valor/data/payload. */
  excluida_em: Generated<string | null>
}

/**
 * Classificação financeira
 * — camada separada e aditiva sobre `entidade_definitiva`, nunca dentro do
 * seu `payload_json`. Uma linha por entidade (`UNIQUE`) representa o
 * ESTADO ATUAL, não histórico — correção auditada com histórico é
 * incremento futuro, deliberadamente fora desta fatia.
 */
export interface ClassificacaoFinanceiraTable {
  id: Generated<number>
  entidade_definitiva_id: number
  tipo_economico: string | null
  categoria: string | null
  subcategoria: string | null
  carteira: string | null
  /** Controle de concorrência otimista — incrementada a cada correção efetiva (nunca em no-op). */
  versao: number
  /**
   * Origem da classificação ATUAL — `null` enquanto nunca
   * classificada. `'manual'` sempre que a escrita veio da correção humana
   * (`classificacao:corrigir`); `'regra'` só quando veio de
   * `aplicarClassificacaoPorRegra`, e nunca sobrescreve uma linha já
   * `'manual'` (ver `repositorio-classificacao.ts`).
   */
  origem: string | null
  /** Regra determinística usada — só não-nulo quando `origem = 'regra'`. */
  regra_categorizacao_id: number | null
  /** Snapshot de `regra_categorizacao.versao` no momento da aplicação — permite auditar se a regra mudou desde então. */
  regra_versao_aplicada: number | null
  /** Mapeamento `categoriaEmissor` usado (pós-cobertura) — só não-nulo quando a Categoria/Subcategoria veio dessa fonte, nunca de TabRegras/histórico. */
  mapeamento_emissor_id: number | null
  /** Snapshot de `mapeamento_categoria_emissor.versao` no momento da aplicação. */
  mapeamento_emissor_versao_aplicada: number | null
  /** Mapeamento Código Ativo/nome → Categoria/Subcategoria patrimonial (Fase 4) — só não-nulo quando a Categoria/Subcategoria veio dessa fonte (sempre em Posição, nunca em Transacao). */
  mapeamento_ativo_id: number | null
  /** Snapshot de `mapeamento_categoria_ativo.versao` no momento da aplicação. */
  mapeamento_ativo_versao_aplicada: number | null
  /**
   * Regra aprendida patrimonial usada — só
   * não-nulo quando `origem = 'manual'` E o valor veio de uma classificação
   * manual anterior REAPLICADA automaticamente a esta ocorrência (nunca
   * quando o valor foi digitado diretamente nesta ocorrência). Distingue
   * `manual_ocorrencia` (`NULL`) de `manual_aprendida` (não-`NULL`) sem
   * introduzir um terceiro valor de `origem` — a origem continua sempre
   * `'manual'`, contrato aprovado.
   */
  regra_aprendida_patrimonial_id: number | null
  /** Snapshot de `regra_aprendida_classificacao_patrimonial.versao` no momento da aplicação. */
  regra_aprendida_patrimonial_versao_aplicada: number | null
  /**
   * Regra aprendida de TRANSAÇÃO usada (S2 do aprendizado futuro conservador) — só não-nulo quando `origem = 'manual'` E o valor foi
   * reaplicado automaticamente a partir de decisão humana anterior (nunca quando digitado nesta ocorrência). Mesmo desenho da
   * proveniência patrimonial: a origem continua sempre `'manual'`.
   */
  regra_aprendida_transacao_id: number | null
  /** Snapshot de `regra_aprendida_classificacao_transacao.versao` no momento da aplicação. */
  regra_aprendida_transacao_versao_aplicada: number | null
  /** Regra PADRÃO do produto (`app/domain/regras-padrao.ts`) — só não-nulo quando `origem = 'regra'` e a Categoria/Subcategoria veio dessa camada de último recurso (nunca de regra importada). */
  regra_padrao_chave: string | null
  /** `REGRAS_PADRAO_VERSAO` no momento da aplicação. */
  regra_padrao_versao: number | null
  /** Regra da BASE DE CONHECIMENTO: `base_regra.id` e a versão do pacote que a trouxe. Distinta de regra importada, padrão, aprendida e manual. */
  regra_base_id: Generated<number | null>
  regra_base_versao: Generated<number | null>
  /** Tratamento financeiro: 'terceiros' quando a classificação lógica é `CompraTerceiros` (o `tipo_economico` guarda 'Despesa': o CHECK de tipos não muda). */
  tratamento: Generated<string | null>
  /** Nome do terceiro (só com `tratamento = 'terceiros'`). */
  terceiro: Generated<string | null>
  /** Regra de compras de terceiros que classificou esta compra (origem continua 'manual': decisão sua reaplicada). */
  regra_terceiros_id: Generated<number | null>
  regra_terceiros_versao: Generated<number | null>
  atualizado_em: string
}

/**
 * Taxonomia Categoria/Subcategoria — Plano de Contas do usuário é a
 * referência inicial, importada explicitamente (nunca hardcoded no
 * código). `UNIQUE(categoria, subcategoria)` é o mecanismo de idempotência
 * do import.
 */
export interface CategoriaTaxonomiaTable {
  id: Generated<number>
  categoria: string
  subcategoria: string
  criado_em: string
  /** `referencia` = importada da planilha do usuário (somente leitura); `usuario` = criada pelo usuário no app (migration 31). */
  origem: Generated<'referencia' | 'usuario'>
}

/**
 * Seed histórica de regras determinísticas (F3-E, TabRegras do usuário).
 * `chave_normalizada` é a palavra-chave após trim+lowercase — a mesma
 * usada pelo motor de correspondência (`app/domain/regra-categorizacao.ts`).
 * `estado`/`motivo_revisao` vêm da reconciliação determinística contra a
 * taxonomia (`app/domain/taxonomia.ts` `reconciliarRegras`) — nunca fuzzy,
 * nunca aprendida. `versao` incrementa só quando uma reimportação muda o
 * estado/alvo resolvido de uma regra já existente (mesma chave + mesmo
 * alvo) — nunca em reimportação idêntica.
 */
export interface RegraCategorizacaoTable {
  id: Generated<number>
  palavra_chave: string
  chave_normalizada: string
  categoria: string
  subcategoria: string
  estado: string
  motivo_revisao: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

/**
 * Mapeamento `categoriaEmissor` (C6 Fatura) → Categoria/Subcategoria
 * (pós-cobertura, `app/domain/mapeamento-emissor-c6.ts`).
 * Mesma forma/mecanismo de reconciliação de `RegraCategorizacaoTable`
 * (`chave_normalizada` = `categoriaEmissor` trimado+lowercase), mas
 * critério de correspondência é IGUALDADE exata contra um campo de
 * vocabulário fechado do emissor, nunca substring de uma descrição livre
 * — por isso é uma tabela própria, não reaproveita `regra_categorizacao`.
 */
export interface MapeamentoCategoriaEmissorTable {
  id: Generated<number>
  categoria_emissor: string
  chave_normalizada: string
  categoria: string
  subcategoria: string
  estado: string
  motivo_revisao: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

/**
 * Taxonomia patrimonial Categoria/Subcategoria (Fase 4) — domínio
 * SEPARADO da taxonomia de Despesas (`categoria_taxonomia`): vocabulário
 * diferente ("Renda Variável"/"Ações Brasil" vs. "Alimentação"/"Mercado"),
 * nunca no mesmo espaço de nomes para não permitir cruzamento acidental.
 * Par (Tipo, Sub_tipo) extraído por distinção das linhas reais de "Banco
 * de Dados Investimentos.xlsx" — nunca hardcoded, nunca um enum fixo do
 * produto. `UNIQUE(categoria, subcategoria)` é o mecanismo de idempotência.
 */
export interface CategoriaTaxonomiaPatrimonialTable {
  id: Generated<number>
  categoria: string
  subcategoria: string
  criado_em: string
  /** Ver `CategoriaTaxonomiaTable.origem`. */
  origem: Generated<'referencia' | 'usuario'>
}

/**
 * Mapeamento Código Ativo/nome → Categoria/Subcategoria patrimonial (Fase
 * 4) — mesmo mecanismo de `mapeamento_categoria_emissor`, chave exata
 * (`chave_normalizada`, trim+lowercase), nunca substring/fuzzy.
 * `chave_observada` é o Código Ativo OU o nome do ativo, conforme a fonte
 * documental que produziu a linha de "Banco de Dados Investimentos.xlsx"
 * (`app/ingestion/taxonomia-investimentos/extrair.ts`).
 */
export interface MapeamentoCategoriaAtivoTable {
  id: Generated<number>
  chave_observada: string
  chave_normalizada: string
  categoria: string
  subcategoria: string
  estado: string
  motivo_revisao: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

/**
 * Histórico de correção
 * — uma linha por CAMPO efetivamente alterado numa correção (nunca uma
 * linha por chamada). Nunca copy de UI: só o par (valor_anterior,
 * valor_novo) do próprio campo de domínio.
 */
export interface ClassificacaoHistoricoTable {
  id: Generated<number>
  entidade_definitiva_id: number
  campo: string
  valor_anterior: string | null
  valor_novo: string | null
  alterado_em: string
  /** Migration 64: execução da ativação da base que causou a alteração (null = qualquer outra origem). */
  execucao_base_id: Generated<number | null>
}

/** Migration 64: registro de execução da ativação da base, com etapas idempotentes para retomada. */
export interface BaseAtivacaoExecucaoTable {
  id: Generated<number>
  versao: number
  hash_conteudo: string
  backup_arquivo: string | null
  iniciada_em: string
  concluida_em: string | null
  etapa_concluida: 'instalada' | 'efeitos' | 'cartoes' | 'despesas' | 'patrimonio'
  estado: 'em-andamento' | 'retomada' | 'concluida'
  chave_gravada: number
  regras_cartao: number
  efeitos_json: string | null
  reavaliadas: number
  preservadas: number
  posicoes: number
  falhas: number
  retomadas: number
}

/**
 * Competência documental DECLARADA por decisão humana explícita
 *  — nunca inferida do nome do arquivo, da
 * data de importação nem de nenhuma data interna do documento. Só existe
 * para formatos sem competência interna confiável (hoje: `posicao-ativos`,
 * `posicao-btg`, `posicao-btg-renda-fixa` — ver `origemTipoSemDataDeReferencia`).
 * `UNIQUE(documento_fisico_id)` — uma declaração ATUAL por documento, com
 * `versao` para concorrência otimista, mesma disciplina de
 * `classificacao_financeira`.
 */
export interface CompetenciaDeclaradaTable {
  id: Generated<number>
  documento_fisico_id: string
  ano: number
  mes: number
  versao: number
  atualizado_em: string
}

/** Histórico append-only de `competencia_declarada` — mesma disciplina de `classificacao_historico`. */
export interface CompetenciaDeclaradaHistoricoTable {
  id: Generated<number>
  documento_fisico_id: string
  ano_anterior: number | null
  mes_anterior: number | null
  ano_novo: number
  mes_novo: number
  alterado_em: string
}

/**
 * Ponteiro de vigência de "Operações Finalizadas" (Resultado Realizado —
 * ícita do usuário: "cada export
 * válido é um snapshot completo e independente; o vigente substitui
 * integralmente o anterior para leitura"). Singleton (`CHECK(id = 1)`) —
 * nunca um framework genérico de snapshot para outras fontes, só esta.
 * `versao` é concorrência otimista, mesma disciplina de
 * `competencia_declarada`/`classificacao_financeira`. Trocar o ponteiro
 * NUNCA apaga/desfaz `documento_fisico`/`entidade_definitiva` do snapshot
 * anterior — eles permanecem fisicamente preservados para auditoria, só
 * deixam de ser retornados pela consulta ancorada neste ponteiro.
 */
export interface ResultadoRealizadoSnapshotVigenteTable {
  id: number
  documento_fisico_id: string
  versao: number
  atualizado_em: string
}

/**
 * Regra aprendida reaproveitável de classificação patrimonial manual — persistência PRÓPRIA, nunca reaproveita
 * `mapeamento_categoria_ativo` (exclusivo da BDI/regra automática). Uma
 * linha = estado ATUAL por identidade (`UNIQUE(tipo_identidade,
 * chave_normalizada, origem_tipo)`), nunca histórico — correção com
 * histórico é `RegraAprendidaClassificacaoPatrimonialHistoricoTable`.
 * `origem_tipo` é a string vazia como sentinela SÓ para `tipo_identidade =
 * 'forte'` (identidade forte nunca é escopada por origemTipo, contrato
 * aprovado); para `'nome_livre'` é sempre o `origemTipo` real, nunca vazio
 * — reforçado pelo CHECK no schema (`migrations.ts` v15), nunca só
 * convenção do código. `estado` nunca é removido por DELETE — desativação
 * é `'desativada'`, preservando a linha e seu histórico.
 */
export interface RegraAprendidaClassificacaoPatrimonialTable {
  id: Generated<number>
  tipo_identidade: string
  chave_normalizada: string
  origem_tipo: string
  categoria: string
  subcategoria: string
  estado: string
  versao: number
  criado_em: string
  atualizado_em: string
}

/**
 * Histórico append-only de `regra_aprendida_classificacao_patrimonial` —
 * mesma disciplina de `classificacao_historico`/`competencia_declarada_
 * historico`. `origem_entidade_definitiva_id` — a Posição
 * cuja correção humana produziu ESTA escrita da regra, quando aplicável
 * (`NULL` para uma futura desativação administrativa não ligada a uma
 * ocorrência específica). Responde "esta regra foi aprendida a partir de
 * qual correção humana?" — `classificacao_historico` sozinho não responde
 * isso (não guarda origem/mecanismo, só valor anterior/novo do campo).
 */
export interface RegraAprendidaClassificacaoPatrimonialHistoricoTable {
  id: Generated<number>
  regra_id: number
  categoria_anterior: string | null
  subcategoria_anterior: string | null
  estado_anterior: string | null
  categoria_novo: string
  subcategoria_novo: string
  estado_novo: string
  origem_entidade_definitiva_id: number | null
  alterado_em: string
}

/**
 * Regra aprendida de classificação de TRANSAÇÃO (Despesas/Receitas) — S2 do aprendizado futuro conservador
 * (`app/domain/aprendizado-classificacao-transacao.ts`). Uma linha por identidade (origem + sentido + modo + chave), com o estado da
 * máquina (`status` candidata/ativa/suspensa/desativada), o contador de correções e o alvo vigente. Nunca DELETE: esquecer é
 * `status = 'desativada'`. `versao` é concorrência otimista.
 */
export interface RegraAprendidaClassificacaoTransacaoTable {
  id: Generated<number>
  origem_tipo: string
  sentido: string
  modo_chave: string
  chave_normalizada: string
  nivel: string
  transferencia: number
  status: string
  motivo_suspensao: string | null
  correcoes: number
  categoria: string
  subcategoria: string
  tipo_economico: string | null
  alvos_anteriores_json: string
  versao: number
  criado_em: string
  atualizado_em: string
}

/**
 * Evidências (decisões humanas por `entidade_definitiva_id`) de uma regra — append-only: uma evidência substituída ou descartada pela
 * máquina de estados vira `vigente = 0` (com `superada_em`), nunca é apagada.
 */
export interface RegraAprendidaClassificacaoTransacaoEvidenciaTable {
  id: Generated<number>
  regra_id: number
  entidade_definitiva_id: number
  categoria: string
  subcategoria: string
  tipo_economico: string | null
  variaveis_json: string
  vigente: number
  registrado_em: string
  superada_em: string | null
}

/** Histórico append-only: uma linha por transição que MUDA estado (criação, confirmação, atualização, suspensão, desativação, reativação…). */
export interface RegraAprendidaClassificacaoTransacaoHistoricoTable {
  id: Generated<number>
  regra_id: number
  efeito: string
  status_anterior: string | null
  status_novo: string
  categoria_anterior: string | null
  subcategoria_anterior: string | null
  tipo_economico_anterior: string | null
  categoria_novo: string
  subcategoria_novo: string
  tipo_economico_novo: string | null
  correcoes_anterior: number | null
  correcoes_novo: number
  origem_entidade_definitiva_id: number | null
  alterado_em: string
}

/** "Só desta vez": ocorrência marcada como exceção. Não ensina, não confirma, não contradiz, não conta como correção, não altera a regra. */
export interface RegraAprendidaClassificacaoTransacaoExcecaoTable {
  id: Generated<number>
  entidade_definitiva_id: number
  regra_id: number | null
  criado_em: string
}

/**
 * Vigência por documento inteiro dos extratos da Conta Corrente BTG (Modelo A). `conta_id` é HMAC opaco — nunca banco/
 * agência/conta em claro. `dias_json` é o resumo por dia (quantidade, líquido e
 * digest de valores) usado só para validação de consistência, jamais como
 * identidade de lançamento. `estado`: vigente | substituido | conflito |
 * rejeitado; nada é apagado — substituição é só mudança de vigência.
 */
export interface ExtratoContaEscopoTable {
  documento_fisico_id: string
  conta_id: string
  periodo_inicio: string
  periodo_fim: string
  emitido_em: string
  saldo_abertura_centavos: number
  saldo_fechamento_centavos: number
  dias_json: string
  estado: string
  motivo_estado: string | null
  substituido_por: string | null
  alertas_json: string
  evidencia_json: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface ExtratoContaEscopoHistoricoTable {
  id: Generated<number>
  documento_fisico_id: string
  estado_anterior: string | null
  estado_novo: string
  motivo: string | null
  relacionado_documento_id: string | null
  alterado_em: string
}

/**
 * Referência de verificação da chave de identidade de conta (singleton). `kcv` é
 * um HMAC de constante com a chave — permite detectar chave ausente/substituída
 * sem guardar a chave. `bloqueado` impede ingestão e leitura até decisão humana.
 */
export interface IdentidadeContaReferenciaTable {
  id: number
  kcv: string
  estado: string
  motivo: string | null
  criado_em: string
  atualizado_em: string
}
export interface IdentidadeContaReferenciaHistoricoTable {
  id: number
  referencia_anterior_json: string
  kcv_novo: string
  contas_btg_anteriores_json: string
  motivo: string
  estado: string
  criado_em: string
}
export interface BtgContinuidadeChaveTable {
  conta_historica_id: string
  conta_nova_id: string
  documento_prova_id: string
  rotacao_id: number
  criterio: string
  hmac_antigo_reautenticado: number
  criado_em: string
}

/**
 * Escopo de cada extrato Santander (da vigência Santander).
 * `conta_id` é HMAC opaco (namespace `santander-conta-corrente`) — nunca agência/conta em claro.
 * `estado`: registrado (sem vigência avaliada) | vigente | substituido | equivalente | contido | conflito — nada é apagado. A cobertura é sempre `inferida`
 * (o documento não declara período); `indicio_fim_do_mes` é indício, nunca "mês completo".
 */
/**
 * Correspondência CANDIDATA entre evidências de fluxo. `id` é determinístico (tipo + referências); `ativa = 0`
 * quando a evidência vigente deixou de sustentá-la — nada é apagado. Não é prova de equivalência nem classificação.
 */
export interface FluxoCorrespondenciaCandidataTable {
  id: string
  tipo: string
  referencia_btg: string
  referencia_contraparte: string
  confianca: string
  criterios_json: string
  ativa: number
  motivo_inativa: string | null
  criado_em: string
  atualizado_em: string
}

/**
 * Decisão humana sobre um fluxo de fronteira, por ESCOPO. A mesma transferência pode ter decisões diferentes
 * em escopos diferentes (conta BTG individual × conjunto de contas BTG). Nunca referencia valor nem texto de documento.
 */
export interface FluxoDecisaoTable {
  fluxo_referencia: string
  escopo_chave: string
  escopo_contas_json: string
  natureza: string
  estado: string
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface FluxoDecisaoHistoricoTable {
  id: Generated<number>
  fluxo_referencia: string
  escopo_chave: string
  natureza_anterior: string | null
  estado_anterior: string | null
  natureza_nova: string
  estado_novo: string
  chave_solicitacao: string
  alterado_em: string
}

export interface PagamentoFaturaVinculoTable {
  entidade_definitiva_id: number
  decisao: string
  fatura_documento_id: string | null
  estado: string
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface PagamentoFaturaVinculoHistoricoTable {
  id: Generated<number>
  entidade_definitiva_id: number
  decisao_anterior: string | null
  fatura_anterior: string | null
  estado_anterior: string | null
  decisao_nova: string
  fatura_nova: string | null
  estado_novo: string
  chave_solicitacao: string
  alterado_em: string
}

export interface ClassificacaoLoteTable {
  id: Generated<number>
  chave_solicitacao: string
  rotulo: string
  origem_tipo: string
  sentido: string
  alvo_json: string
  quantidade: number
  estado: string
  criado_em: string
  revertido_em: string | null
  chave_reversao: string | null
}

export interface ClassificacaoLoteItemTable {
  id: Generated<number>
  lote_id: number
  entidade_definitiva_id: number
  versao_antes: number
  versao_depois: number
  /** Linha completa de `classificacao_financeira` antes da escrita (JSON); `null` quando o movimento nunca fora classificado. */
  snapshot_antes_json: string | null
  revertido: number
  motivo_nao_revertido: string | null
}

export interface ExtratoSantanderEscopoTable {
  documento_fisico_id: string
  conta_id: string
  competencia_ano: number
  competencia_mes: number
  estado: string
  cobertura_certeza: string
  inicio_mes: string
  fim_mes: string
  indicio_fim_do_mes: string
  dias_saldos_json: string
  lancamentos_quantidade: number
  lancamentos_primeira_data: string | null
  lancamentos_ultima_data: string | null
  contrato_versao: number
  /** Resumo por dia (quantidade, líquido, HMAC do conteúdo) — base da regra de vigência; nunca texto do documento. */
  resumo_dias_json: string
  resumo_dias_disponivel: number
  motivo_estado: string | null
  relacionado_documento_id: string | null
  evidencia_json: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

/**
 * Escopo de cada fatura de cartão C6/Itaú. `identidade_id`/`cartoes_json`/`itens_digests_json`
 * são HMAC opacos — nunca cartão, item nem texto do documento em claro. `estado` NUNCA é "vigente": nenhum vencedor é escolhido.
 * Só documentos com identidade E referência declaradas são avaliados (registrado → unico | equivalente | conteudo-distinto | conflito);
 * `indeterminado` (evidência insuficiente) e `bloqueado` (evidência ambígua) nunca são avaliados nem deduplicados.
 */
export interface FaturaEscopoTable {
  documento_fisico_id: string
  instituicao: string
  contrato_versao: number
  estado: string
  motivo_estado: string | null
  identidade_evidencia: string
  identidade_id: string | null
  cartoes_json: string
  portadores_json: string
  periodo_evidencia: string
  periodo_tipo: string | null
  periodo_referencia: string | null
  periodo_parcial: string | null
  emissao_declarada: string | null
  itens_quantidade: number
  itens_total_centavos: number
  itens_digests_json: string | null
  evidencia_json: string | null
  /** Achado de auditori — ver `contrato_versao` para saber se este valor é confiável ('' por DEFAULT em linhas anteriores à migration 26 nunca é confirmação). */
  secoes_nao_extraidas_json: string
  versao: number
  criado_em: string
  atualizado_em: string
}

/**
 * Decisão HUMANA de resolução de faturas Itaú. `conjunto_json` = ids (ordenados) de TODOS os documentos
 * do grupo identidade + referência no momento da decisão; só se aplica enquanto o conjunto for exatamente esse. Nunca copia nem
 * associa classificações; nenhuma leitura financeira a usa.
 */
export interface FaturaVigenciaDecisaoTable {
  id: Generated<number>
  instituicao: string
  identidade_id: string
  periodo_referencia: string
  documento_escolhido_id: string
  conjunto_json: string
  correcoes_reconhecidas_json: string
  chave_solicitacao: string
  estado: string
  motivo_estado: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface FaturaOcrCorrespondenciaDecisaoTable {
  id: Generated<number>
  documento_ocr_id: string
  documento_par_id: string
  impressao: string
  escolha: string
  correcoes_reconhecidas: number
  chave_solicitacao: string
  estado: string
  motivo_estado: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

/** Decisão humana que qualifica uma linha "JUROS S/ CAPITAL S/ {ativo}" sem À VISTA/ALUGUEL como à-vista ou aluguel. */
export interface RendaPendenteQualificacaoDecisaoTable {
  id: Generated<number>
  documento_fisico_id: string
  aba: string
  linha: number
  decisao: string
  evidencia: string
  chave_solicitacao: string
  estado: string
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface FaturaVigenciaDecisaoHistoricoTable {
  id: Generated<number>
  decisao_id: number
  estado_anterior: string | null
  estado_novo: string
  motivo: string | null
  alterado_em: string
}

export interface C6FaturaCompetenciaDecisaoTable {
  id: Generated<number>
  ano: number
  mes: number
  documentos_json: string
  documento_escolhido_id: string
  chave_solicitacao: string
  estado: string
  motivo_estado: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface C6FaturaCompetenciaDecisaoMembroTable {
  decisao_id: number
  documento_fisico_id: string
  escolhido: number
}

export interface C6FaturaCompetenciaDecisaoHistoricoTable {
  id: Generated<number>
  decisao_id: number
  estado_anterior: string | null
  estado_novo: string
  motivo: string | null
  alterado_em: string
}

/** Histórico append-only das avaliações do escopo de fatura (nada é apagado). */
export interface FaturaEscopoHistoricoTable {
  id: Generated<number>
  documento_fisico_id: string
  estado_anterior: string | null
  estado_novo: string
  motivo: string | null
  evidencia_json: string | null
  alterado_em: string
}

/** Histórico append-only das mudanças de estado do escopo Santander (nada é apagado). */
/** Dia em que o saldo impresso do extrato Santander não fecha com as movimentações lidas. Informativa: nunca bloqueia nem altera lançamento. */
export interface ExtratoSantanderDivergenciaSaldoTable {
  documento_fisico_id: string
  data: string
  esperado_centavos: number
  impresso_centavos: number
  diferenca_centavos: number
}

/** Movimentação financeira lançada à mão (valor com sinal: negativo = saída). Nunca criada automaticamente; o lançamento definitivo vive na cadeia normal (entidade_definitiva). */
export interface MovimentacaoManualTable {
  id: Generated<number>
  chave_solicitacao: string
  origem: Generated<'manual'>
  data: string
  descricao: string
  valor_centavos: number
  instituicao: string | null
  documento_origem_id: string | null
  entidade_definitiva_id: number | null
  estado: 'ativa' | 'cancelada'
  cancelamento_motivo: string | null
  substitui_id: number | null
  /** T1: lançamento de extrato com mesma data, valor e sentido ("possivelmente já veio no extrato"). A manual sai dos totais até a decisão 'sao-diferentes'. */
  coincidencia_entidade_id: number | null
  coincidencia_decisao: 'sao-diferentes' | null
  versao: Generated<number>
  criado_em: string
  atualizado_em: string
}

export interface MovimentacaoManualHistoricoTable {
  id: Generated<number>
  movimentacao_id: number
  evento: string
  detalhe: string | null
  registrado_em: string
}

export interface SantanderCartaoCorrecaoTable {
  id: Generated<number>
  documento_fisico_id: string
  registro_extraido_id: number
  item_proposto_id: number
  entidade_definitiva_id: number | null
  cartao_antes: string | null
  titular_antes: string | null
  cartao_depois: string
  titular_depois: string | null
  evidencia: 'valor-total-do-cartao'
  corrigido_em: string
}

export interface RegraCartaoTable {
  cartao: string
  tratamento: string
  atribuicao_economica: string
  portador_distinto: number
  ativa: number
  versao: number
  observacao: string | null
  criada_em: string
  atualizada_em: string
}

export interface RegraCartaoHistoricoTable {
  id: Generated<number>
  cartao: string
  versao: number
  evento: string
  tratamento_anterior: string | null
  tratamento_novo: string
  atribuicao_anterior: string | null
  atribuicao_nova: string
  ativa_anterior: number | null
  ativa_nova: number
  motivo: string
  alterado_em: string
}

export interface IdentificacaoAutomaticaAtivosTable {
  documento_fisico_id: string
  titular: string
  ano: number
  mes: number
  xp_documento_id: string | null
  regra_versao: number
  identificado_em: string
}

export interface IdentificacaoAutomaticaBtgTable {
  conta_id: string
  titular: string
  documento_fisico_id: string
  xp_documento_id: string | null
  regra_versao: number
  identificado_em: string
}

export interface ExtratoSantanderEscopoHistoricoTable {
  id: Generated<number>
  documento_fisico_id: string
  estado_anterior: string | null
  estado_novo: string
  motivo: string | null
  relacionado_documento_id: string | null
  alterado_em: string
}

/**
 * Decisão HUMANA de vigência Santander. `conjunto_json` = ids (ordenados) de TODOS os
 * documentos do grupo conta+mês no momento da decisão: a decisão só se aplica enquanto o conjunto for exatamente
 * esse; documento novo a invalida (registro e histórico permanecem). `correcoes_reconhecidas_json` = quantas
 * correções manuais o usuário viu ficarem inativas, por documento. Nunca copia nem associa classificações.
 */
export interface VigenciaSantanderDecisaoTable {
  id: Generated<number>
  conta_id: string
  competencia_ano: number
  competencia_mes: number
  tipo: string
  documento_escolhido_id: string | null
  conjunto_json: string
  correcoes_reconhecidas_json: string
  chave_solicitacao: string
  estado: string
  motivo_estado: string | null
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface VigenciaSantanderDecisaoHistoricoTable {
  id: Generated<number>
  decisao_id: number
  estado_anterior: string | null
  estado_novo: string
  motivo: string | null
  alterado_em: string
}

/** Receita manual (migration 22): fato de origem MANUAL, nunca indistinguível do documental. Ainda fora de qualquer total. */
export interface ReceitaManualTable {
  id: Generated<number>
  descricao: string
  valor_centavos: number
  data_recebimento: string
  categoria: string
  subcategoria: string | null
  origem: string
  estado: string
  chave_solicitacao: string
  versao: number
  motivo_cancelamento: string | null
  criado_em: string
  atualizado_em: string
  cancelado_em: string | null
}

/**
 * Retenção documental cifrada (migration 30): metadados da cópia privada dos bytes ORIGINAIS de um documento financeiro
 * reconhecido. O conteúdo vive cifrado (AES-256-GCM) em arquivo `<id>.enc` ao lado do banco; nenhum nome de arquivo, caminho
 * ou segredo é guardado aqui. `documento_fisico_id` é o mesmo sha256 dos bytes (identidade documental, não financeira).
 */
export interface DocumentoRetidoTable {
  documento_fisico_id: string
  tamanho_original: number
  tamanho_cifrado: number
  versao_cifra: number
  retido_em: string
}

/** Bem/patrimônio declarado manualmente (migration 28): fonte SEPARADA, origem sempre manual (CHECK). */
export interface BemManualTable {
  id: Generated<number>
  descricao: string
  tipo: string
  valor_centavos: number
  data_referencia: string
  origem: 'manual'
  estado: string
  chave_solicitacao: string
  versao: number
  motivo_remocao: string | null
  criado_em: string
  atualizado_em: string
  removido_em: string | null
}

/** Carteira cadastrada pelo usuário (migration 32): agrupador MANUAL de ativos, nunca Titular. `chave` é o identificador opaco que sai pelo IPC. */
export interface CarteiraUsuarioTable {
  id: Generated<number>
  chave: string
  nome: string
  /** Nome sem caixa/acento — impede duplicata disfarçada. */
  nome_chave: string
  criado_em: string
  atualizado_em: string
}

/** Declaração do usuário sobre um ativo (migration 32): carteira e/ou percentual de participação, em pontos-base (1/100 de %). Não altera nenhum valor documental. */
export interface AtivoDeclaracaoUsuarioTable {
  chave_ativo: string
  carteira_id: number | null
  participacao_pontos_base: number | null
  atualizado_em: string
}

export interface BemManualHistoricoTable {
  id: Generated<number>
  bem_id: number
  campo: string
  valor_anterior: string | null
  valor_novo: string | null
  alterado_em: string
}

export interface ReceitaManualHistoricoTable {
  id: Generated<number>
  receita_id: number
  campo: string
  valor_anterior: string | null
  valor_novo: string | null
  alterado_em: string
}

/** Decisão humana sobre coincidência exata com UM candidato documental específico (referência, nunca cópia). */
export interface ReceitaManualDecisaoTable {
  id: Generated<number>
  receita_id: number
  candidato_ref: string
  candidato_tipo: string
  candidato_documento_id: string | null
  tipo: string
  estado: string
  motivo_estado: string | null
  chave_solicitacao: string
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface ReceitaManualDecisaoHistoricoTable {
  id: Generated<number>
  decisao_id: number
  estado_anterior: string | null
  estado_novo: string
  motivo: string | null
  alterado_em: string
}

/** Documento raster Itaú submetido ao fluxo OCR assistido. Nenhum texto integral de página é persistido. */
export interface OcrDocumentoTable {
  documento_fisico_id: string
  processamento_versao: number
  paginas: number
  linhas_documentais: number
  lancamentos_atuais: number
  classificacao_a: number
  classificacao_b: number
  classificacao_c: number
  vencimento: string | null
  total_impresso_centavos: number | null
  estado: string
  reconciliacao: string
  erro_codigo: string | null
  criado_em: string
  atualizado_em: string
}

/** Evidência mínima por linha/célula, com recorte local; nunca OCR bruto de página. */
export interface OcrLinhaTable {
  id: Generated<number>
  documento_fisico_id: string
  chave: string
  ordem: number
  pagina: number
  secao: string
  bbox_json: string
  sugestao_json: string
  evidencias_json: string
  classificacao: string
  motivo_retencao: string | null
  recorte_png: Uint8Array
  criado_em: string
}

export interface OcrDecisaoTable {
  linha_id: number
  tipo: string
  campos_humanos_json: string | null
  chave_solicitacao: string
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface OcrDecisaoHistoricoTable {
  id: Generated<number>
  linha_id: number
  tipo_anterior: string | null
  tipo_novo: string
  campos_humanos_json: string | null
  alterado_em: string
}

export interface OcrPromocaoTable {
  linha_id: number
  item_proposto_id: number
  entidade_definitiva_id: number
  promovido_em: string
}

export interface SantanderRevisaoDecisaoTable {
  registro_extraido_id: number
  tipo: string
  campos_json: string | null
  chave_solicitacao: string
  versao: number
  criado_em: string
  atualizado_em: string
}

export interface SantanderRevisaoDecisaoHistoricoTable {
  id: Generated<number>
  registro_extraido_id: number
  tipo_anterior: string | null
  tipo_novo: string
  campos_json: string | null
  alterado_em: string
}

export interface SantanderRevisaoPromocaoTable {
  documento_fisico_id: string
  resultado: string
  itens_criados: number
  equivalente_registro_id: number | null
  conferencia_json: string
  promovido_em: string
}

/** Base de conhecimento inicial — versões instaladas do pacote privado; nada é apagado (a reversão só move o ponteiro). */
export interface BaseConhecimentoVersaoTable {
  versao: number
  hash_conteudo: string
  esquema: number
  instalada_em: string
  conflitos_json: string
  resumo_json: string
}
export interface BaseConhecimentoAtivaTable {
  id: number
  versao: number | null
  alterada_em: string
}
export interface BaseConhecimentoHistoricoTable {
  id: Generated<number>
  acao: 'instalar' | 'reverter'
  versao_anterior: number | null
  versao_nova: number | null
  hash_conteudo: string | null
  backup_arquivo: string | null
  alterado_em: string
}
export interface BaseRegraTable {
  id: Generated<number>
  versao: number
  chave: string
  sentido: 'entrada' | 'saida' | null
  categoria: string
  subcategoria: string
  estado: 'ativa' | 'necessita_revisao'
  motivos_json: string
  alertas_json: string
}
export interface BaseTaxonomiaTable {
  versao: number
  dominio: 'despesas' | 'patrimonio'
  categoria: string
  subcategoria: string
}
export interface BaseMapeamentoTable {
  id: Generated<number>
  versao: number
  /** 'estrutural': `chave` é a classe estrutural (ex.: acao-brasil) e categoria/subcategoria é o par do usuário validado pelo catálogo. */
  dominio: 'emissor' | 'ativo' | 'estrutural'
  chave: string
  categoria: string
  subcategoria: string
  estado: 'ativa' | 'necessita_revisao'
  motivos_json: string
}
/** Decisão de COMPRA do pacote: só a impressão opaca da compra — nunca valor, data ou banco em claro (migration 61). */
export interface BaseCompraTable {
  id: Generated<number>
  versao: number
  impressao: string
  tipo: 'linha' | 'mes' | 'plano'
  origem: 'aprovada' | 'historico'
  categoria: string
  subcategoria: string
  estado: 'ativa' | 'conflito'
  multiplicidade: number
}
/** Regra aprendida no aplicativo e exportada para o pacote — mesma identidade da regra local; a local sempre vence (migration 61). */
export interface BaseAprendidaTable {
  id: Generated<number>
  versao: number
  origem_tipo: string
  sentido: 'entrada' | 'saida'
  modo: 'exata' | 'modelo'
  chave: string
  categoria: string
  subcategoria: string
  tipo_economico: 'Despesa' | 'Receita' | null
}
export interface BaseEquivalenciaTable {
  versao: number
  dominio: 'despesas' | 'patrimonio'
  de_categoria: string
  de_subcategoria: string
  para_categoria: string
  para_subcategoria: string
}

/** Prova documental de transferência própria. Só fingerprints (HMAC) do nome do titular — nunca o nome. */
export interface TitularDocumentalVarianteTable {
  conta_id: string
  variante_hmac: string
  completa: number
}
export interface TransferenciaPropriaProvaTable {
  entidade_definitiva_id: number
  prova: 'btg' | 'extratos'
  titular_conta_id: string
  par_referencia: string
  calculada_em: string
}

/** Transferência entre titulares DISTINTOS comprovada por documentos: o fluxo BTG, as contas e a referência do par. Nunca nome nem valor. */
export interface TransferenciaEntreTitularesProvaTable {
  fluxo_referencia: string
  conta_id: string
  conta_contraparte_id: string | null
  prova: 'btg-btg' | 'btg-extrato'
  par_referencia: string
  calculada_em: string
}

/** Transferência PRESUMIDA entre contas do mesmo titular: a outra perna não foi comprovada. Só o fingerprint (HMAC) do titular, nunca o nome. */
export interface TransferenciaPropriaPresuncaoTable {
  entidade_definitiva_id: number
  titular_conta_id: string
  calculada_em: string
}

/** Transferência entre contas de titulares DISTINTOS do Aureon, identificada pela contraparte (titular de outra conta importada). Só a conta opaca da contraparte, nunca o nome. */
export interface DerivacaoPendenteTable {
  id: Generated<number>
  origem: string
  iniciada_em: string
  etapa: string
  tentativas: Generated<number>
}

export interface TransferenciaEntreTitularesIdentificadaTable {
  entidade_definitiva_id: number
  titular_contraparte_conta_id: string
  calculada_em: string
}

/** Natureza (Estorno/PagamentoFatura) provada por pareamento documental exato */
export interface NaturezaProvadaTable {
  entidade_definitiva_id: number
  natureza: 'Estorno' | 'PagamentoFatura'
  regra: 'estorno-pix-devolvido' | 'estorno-pix-recusado' | 'pagamento-fatura-c6-rotulo' | 'estorno-compra-mesma-fatura-itau' | 'estorno-compra-mesma-fatura-santander'
  par_entidade_id: number | null
  regra_versao: number
  calculada_em: string
}

/** Estado "Finalidade não identificada" (PIX/TED sem finalidade, abaixo da materialidade) — derivado, nunca altera a entidade financeira. */
export interface FinalidadeNaoIdentificadaTable {
  entidade_definitiva_id: number
  direcao: 'entrada' | 'saida'
  valor_centavos: number
  origem: 'politica-materialidade'
  politica_versao: number
  criada_em: string
}

export interface Database {
  finalidade_nao_identificada: FinalidadeNaoIdentificadaTable
  natureza_provada: NaturezaProvadaTable
  transferencia_propria_presuncao: TransferenciaPropriaPresuncaoTable
  transferencia_entre_titulares_identificada: TransferenciaEntreTitularesIdentificadaTable
  derivacao_pendente: DerivacaoPendenteTable
  titular_documental_variante: TitularDocumentalVarianteTable
  transferencia_propria_prova: TransferenciaPropriaProvaTable
  transferencia_entre_titulares_prova: TransferenciaEntreTitularesProvaTable
  base_conhecimento_versao: BaseConhecimentoVersaoTable
  base_conhecimento_ativa: BaseConhecimentoAtivaTable
  base_conhecimento_historico: BaseConhecimentoHistoricoTable
  base_regra: BaseRegraTable
  base_taxonomia: BaseTaxonomiaTable
  base_mapeamento: BaseMapeamentoTable
  base_compra: BaseCompraTable
  base_aprendida: BaseAprendidaTable
  base_equivalencia: BaseEquivalenciaTable
  base_ativacao_execucao: BaseAtivacaoExecucaoTable
  /** Migration 65: presença = perfil da geração atual (nunca reiniciado automaticamente). */
  perfil_geracao: { id: number; geracao: number; criado_em: string }
  documento_recusado: {
    id: Generated<number>
    documento_fisico_id: string
    nome_arquivo: string | null
    motivo: 'senha' | 'formato_invalido' | 'nao_reconhecido'
    mensagem: string
    tentativas: number
    primeira_tentativa_em: string
    ultima_tentativa_em: string
    resolvido_em: string | null
    resolucao: 'importado' | 'dispensado' | null
  }
  /** Migration 67: sobreposição de extrato que não pôde ser reconciliada sozinha. */
  extrato_sobreposicao: {
    id: Generated<number>
    documento_fisico_id: string
    processamento_id: number
    tipo_proposta: string
    motivo: 'dia-divergente' | 'sem-dia-compativel'
    data_inicio: string
    data_fim: string
    dias_divergentes_json: string
    linhas_retidas: number
    criado_em: string
    resolvido_em: string | null
    resolucao: 'incluir' | 'manter' | 'substituida' | null
  }
  extrato_sobreposicao_item: { id: Generated<number>; sobreposicao_id: number; registro_extraido_id: number; tipo_proposta: string; payload_json: string }
  /** Migration 68. */
  ativos_conflito_aceito: { documento_fisico_id: string; ano_informado: number | null; mes_informado: number | null; titular_informado: string | null; ano_evidencia: number; mes_evidencia: number; titular_evidencia: string; aceito_em: string }
  /** Migration 69. */
  pagamento_natureza_decisao: { id: Generated<number>; pagamento_id: number; credito_id: number | null; natureza: 'cartao' | 'despesa' | 'repasse'; estado: 'ativa' | 'desfeita'; decidido_em: string; desfeito_em: string | null }
  /** Migration 70. */
  itau_mes_informado: { documento_fisico_id: string; ano: number; mes: number; informado_em: string }
  /** Migration 71. */
  versao_documento_decisao: { id: Generated<number>; tipo: 'xp' | 'ativos' | 'btg' | 'itau'; chave: string; conjunto_json: string; documento_escolhido_id: string; estado: 'ativa' | 'revogada'; decidida_em: string; revogada_em: string | null }
  pendencia_adiada: { tipo: string; ref: string; adiada_em: string; vezes: number }
  regra_terceiros: { id: Generated<number>; chave: string; origem_tipo: string; descricao_exibicao: string; terceiro: string; categoria: string | null; subcategoria: string | null; parcelada: number; status: 'ativa' | 'candidata' | 'suspensa' | 'desativada'; motivo_suspensao: string | null; versao: number; criado_em: string; atualizado_em: string }
  regra_terceiros_evidencia: { id: Generated<number>; regra_id: number; entidade_definitiva_id: number; vigente: number; registrada_em: string; superada_em: string | null }
  regra_terceiros_historico: { id: Generated<number>; regra_id: number; efeito: string; status_anterior: string | null; status_novo: string; terceiro_anterior: string | null; terceiro_novo: string; origem_entidade_definitiva_id: number | null; alterado_em: string }
  categoria_alias: { id: Generated<number>; dominio: 'despesas'; categoria_antiga: string; subcategoria_antiga: string; categoria_nova: string; subcategoria_nova: string; estado: 'ativa' | 'desfeita'; criado_em: string; desfeito_em: string | null }
  categoria_alias_historico: { id: Generated<number>; alias_id: number; acao: 'renomear' | 'desfazer'; detalhe_json: string; alterado_em: string }
  documento_exclusao: { id: Generated<number>; documento_fisico_id: string; modo: 'reimportar' | 'definitiva'; estado: 'ativa' | 'revertida'; previa_json: string; processamentos_json: string; copia_removida: number; chave_solicitacao: string; criado_em: string; revertido_em: string | null }
  documento_exclusao_historico: { id: Generated<number>; exclusao_id: number; acao: string; detalhe_json: string; alterado_em: string }
  titularidade_vinculo: { escopo: 'documento' | 'conta-btg'; chave: string; titular: string; ativa: number; versao: number; atualizado_em: string }
  identidade_variacao_decisao: { nome_normalizado: string; identidade_relacionada: string; decisao: 'confirmada' | 'rejeitada'; ocorrencias_na_decisao: number; decidido_em: string }
  identidade_variacao_historico: { id: Generated<number>; nome_normalizado: string; acao: 'confirmar' | 'rejeitar' | 'desfazer'; decisao_anterior: 'confirmada' | 'rejeitada' | null; alterado_em: string }
  titularidade_vinculo_historico: { id: Generated<number>; escopo: string; chave: string; acao: 'vincular' | 'corrigir' | 'remover'; titular_anterior: string | null; titular_novo: string | null; alterado_em: string }
  ocr_processamento_pendente: { documento_fisico_id: string; nome_arquivo_original: string | null; estado: 'em-andamento' | 'interrompido' | 'falhou'; codigo_falha: string | null; tem_copia: number; tentativas: number; iniciado_em: string; atualizado_em: string }
  rotacao_inventario_documental: { id: number; documentos_json: string; assinatura: string }
  continuidade_documental_chave: { documento_prova_id: string; dominio: string; identidade_historica: string; identidade_nova: string; escopo_atual_json: string; assinatura: string; hmac_antigo_reautenticado: number }
  schema_migrations: SchemaMigrationsTable
  app_meta: AppMetaTable
  documento_fisico: DocumentoFisicoTable
  documento_processamento: DocumentoProcessamentoTable
  registro_extraido: RegistroExtraidoTable
  item_proposto: ItemPropostoTable
  decisao_humana: DecisaoHumanaTable
  decisao_item: DecisaoItemTable
  entidade_definitiva: EntidadeDefinitivaTable
  classificacao_financeira: ClassificacaoFinanceiraTable
  classificacao_historico: ClassificacaoHistoricoTable
  categoria_taxonomia: CategoriaTaxonomiaTable
  regra_categorizacao: RegraCategorizacaoTable
  mapeamento_categoria_emissor: MapeamentoCategoriaEmissorTable
  categoria_taxonomia_patrimonial: CategoriaTaxonomiaPatrimonialTable
  mapeamento_categoria_ativo: MapeamentoCategoriaAtivoTable
  competencia_declarada: CompetenciaDeclaradaTable
  competencia_declarada_historico: CompetenciaDeclaradaHistoricoTable
  resultado_realizado_snapshot_vigente: ResultadoRealizadoSnapshotVigenteTable
  regra_aprendida_classificacao_patrimonial: RegraAprendidaClassificacaoPatrimonialTable
  regra_aprendida_classificacao_patrimonial_historico: RegraAprendidaClassificacaoPatrimonialHistoricoTable
  extrato_conta_escopo: ExtratoContaEscopoTable
  extrato_conta_escopo_historico: ExtratoContaEscopoHistoricoTable
  identidade_conta_referencia: IdentidadeContaReferenciaTable
  identidade_conta_referencia_historico: IdentidadeContaReferenciaHistoricoTable
  btg_continuidade_chave: BtgContinuidadeChaveTable
  extrato_santander_escopo: ExtratoSantanderEscopoTable
  extrato_santander_escopo_historico: ExtratoSantanderEscopoHistoricoTable
  extrato_santander_divergencia_saldo: ExtratoSantanderDivergenciaSaldoTable
  movimentacao_manual: MovimentacaoManualTable
  santander_cartao_correcao: SantanderCartaoCorrecaoTable
  regra_cartao: RegraCartaoTable
  regra_cartao_historico: RegraCartaoHistoricoTable
  identificacao_automatica_ativos: IdentificacaoAutomaticaAtivosTable
  identificacao_automatica_btg: IdentificacaoAutomaticaBtgTable
  movimentacao_manual_historico: MovimentacaoManualHistoricoTable
  fluxo_correspondencia_candidata: FluxoCorrespondenciaCandidataTable
  fluxo_decisao: FluxoDecisaoTable
  fluxo_decisao_historico: FluxoDecisaoHistoricoTable
  classificacao_lote: ClassificacaoLoteTable
  classificacao_lote_item: ClassificacaoLoteItemTable
  pagamento_fatura_vinculo: PagamentoFaturaVinculoTable
  pagamento_fatura_vinculo_historico: PagamentoFaturaVinculoHistoricoTable
  fatura_escopo: FaturaEscopoTable
  fatura_escopo_historico: FaturaEscopoHistoricoTable
  fatura_vigencia_decisao: FaturaVigenciaDecisaoTable
  fatura_vigencia_decisao_historico: FaturaVigenciaDecisaoHistoricoTable
  fatura_ocr_correspondencia_decisao: FaturaOcrCorrespondenciaDecisaoTable
  renda_pendente_qualificacao_decisao: RendaPendenteQualificacaoDecisaoTable
  c6_fatura_competencia_decisao: C6FaturaCompetenciaDecisaoTable
  c6_fatura_competencia_decisao_membro: C6FaturaCompetenciaDecisaoMembroTable
  c6_fatura_competencia_decisao_historico: C6FaturaCompetenciaDecisaoHistoricoTable
  vigencia_santander_decisao: VigenciaSantanderDecisaoTable
  vigencia_santander_decisao_historico: VigenciaSantanderDecisaoHistoricoTable
  receita_manual: ReceitaManualTable
  receita_manual_historico: ReceitaManualHistoricoTable
  bem_manual: BemManualTable
  carteira_usuario: CarteiraUsuarioTable
  ativo_declaracao_usuario: AtivoDeclaracaoUsuarioTable
  documento_retido: DocumentoRetidoTable
  bem_manual_historico: BemManualHistoricoTable
  receita_manual_decisao: ReceitaManualDecisaoTable
  receita_manual_decisao_historico: ReceitaManualDecisaoHistoricoTable
  ocr_documento: OcrDocumentoTable
  ocr_linha: OcrLinhaTable
  ocr_decisao: OcrDecisaoTable
  santander_revisao_decisao: SantanderRevisaoDecisaoTable
  santander_revisao_decisao_historico: SantanderRevisaoDecisaoHistoricoTable
  santander_revisao_promocao: SantanderRevisaoPromocaoTable
  ocr_decisao_historico: OcrDecisaoHistoricoTable
  ocr_promocao: OcrPromocaoTable
  regra_aprendida_classificacao_transacao: RegraAprendidaClassificacaoTransacaoTable
  regra_aprendida_classificacao_transacao_evidencia: RegraAprendidaClassificacaoTransacaoEvidenciaTable
  regra_aprendida_classificacao_transacao_historico: RegraAprendidaClassificacaoTransacaoHistoricoTable
  regra_aprendida_classificacao_transacao_excecao: RegraAprendidaClassificacaoTransacaoExcecaoTable
}
