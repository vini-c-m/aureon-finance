import type { Kysely } from 'kysely'
import { resolverRegraTerceirosParaTransacao } from './regra-terceiros.js'
import { cartaoAguardaDecisao, resolverClassificacaoPorCartao } from './regras-cartao.js'
import { provenienciaDaRegraCartao } from '../domain/regra-cartao.js'
import type { Database } from '../persistence/schema.js'
import type { ResultadoCorrespondenciaSeletiva as ResultadoCorrespondencia } from '../domain/correspondencia-seletiva.js'
import { resolverCategoriaEmissor, type ResultadoMapeamentoEmissor } from '../domain/mapeamento-emissor-c6.js'
import { determinarTipoEconomicoAutomatico } from '../domain/tipo-economico-automatico.js'
import { categoriaEhInvestimento, categoriaPodeSerAutomaticaEmEntrada, categoriaPodeSerAutomaticaEmSaida } from '../domain/categoria-entrada.js'
import { encontrarCorrespondenciaSeletiva, nomeNaLarguraDoCorteSantander } from '../domain/correspondencia-seletiva.js'
import { determinarFluxoFinanceiro } from '../domain/fluxo-financeiro.js'
import { corrigirClassificacao, obterOrigemClassificacao, obterProvenienciaAprendidaTransacao, type OpcoesOrigemCorrecao, type OrigemClassificacao } from '../persistence/repositorio-classificacao.js'
import { obterCategoriaEmissorTransacao, obterTextoObservadoTransacao } from '../persistence/repositorio-consulta.js'
import { listarRegrasParaCorrespondencia, listarRegrasNecessitamRevisao } from '../persistence/repositorio-regras.js'
import { chaveDestinoAporte, listarDestinosDeAporteBase } from '../persistence/repositorio-base-conhecimento.js'
import { encontrarRegraPadrao } from '../domain/regras-padrao.js'
import { obterNaturezaTransferenciaPropria } from '../persistence/repositorio-prova-transferencia.js'
import { obterNaturezaProvadaComRegra } from '../persistence/repositorio-natureza-provada.js'
import { normalizarPalavraChave } from '../domain/taxonomia.js'
import { aplicarAlias, mapaDeAliases } from '../persistence/repositorio-categoria-alias.js'
import { listarMapeamentosEmissorAtivos } from '../persistence/repositorio-mapeamento-emissor.js'
import type { AcoesCorrecaoClassificacao, TipoEconomico } from '../domain/classificacao.js'
import { resolverAprendidaDaBaseParaTransacao, resolverRegraAprendidaParaTransacao } from './aprendizado-despesas.js'
import { regraNasceuDeCorrecaoDeAporte } from '../persistence/repositorio-regra-aprendida-transacao.js'
import { PREFIXO_PROVENIENCIA_APRENDIDA_BASE, provenienciaCompra, resolverDecisaoDeCompra, type DecisaoDeCompra } from './decisao-compra.js'
import { temMarcadorDeTransferencia } from '../domain/aprendizado-classificacao-transacao.js'
import { qualificadorDePlano } from '../domain/chave-historico.js'
import { extrairContraparteDoLancamento } from '../domain/pix-proprio.js'

/**
 * `usarAprendidas`: aplica a regra APRENDIDA de uma decisão humana anterior (S3). Só a PROMOÇÃO de uma ocorrência nova liga isto —
 * reprocessamento genérico, prévia e reapresentação de documento já confirmado nunca o ligam (o aprendizado não é retroativo).
 */
export interface OpcoesClassificacaoAutomatica {
  usarAprendidas?: boolean
  /**
   * SÓ a reavaliação explícita (`reavaliar-classificacoes.ts`) liga isto: uma classificação AUTOMÁTICA (`origem = 'regra'`) que nenhuma regra, prova
   * documental ou natureza atual sustenta mais (referência trocada, prova de transferência desfeita, regra em conflito) é retirada — nunca uma decisão manual. A
   * promoção e a classificação comum nunca retiram nada.
   */
  limparSemSuporte?: boolean
  /**
   * SÓ a sonda de efetividade do aprendizado liga isto: resolve como se a movimentação fosse uma OCORRÊNCIA NOVA equivalente (mesmo texto, origem
   * cartão e valor), sem a classificação já gravada nela, sem decisões/provas que valem só para ESTA linha (compra aprovada ou da planilha, pareamento documental) e
   * sem escrever nada. `sonda.alcancou` diz se o passo da regra aprendida foi alcançado; com `sonda.soAlcance` a resolução para ali (candidata ainda sem regra ativa).
   */
  simularNovaOcorrencia?: boolean
  sonda?: { alcancou: boolean; soAlcance?: boolean }
}

/**
 * Orquestra a classificação automática determinística (motor construído
 * na F3-E, ligado ao fluxo real na F3-F, ampliado
 * pós-cobertura com `categoriaEmissor` + Tipo Econômico automático).
 * Chamada por `confirmarItemEReavaliar` logo depois que
 * `entidade_definitiva` já existe e está rastreável — nunca a muta, só
 * escreve em `classificacao_financeira`/`classificacao_historico`.
 *
 * Categoria/Subcategoria tem DUAS fontes independentes, combinadas com
 * segurança (nunca escolhe sozinho em caso de desacordo):
 * - TabRegras/histórico classificado (`encontrarCorrespondencia`, texto
 *   observado da Transacao);
 * - `categoriaEmissor` (`resolverCategoriaEmissor`, só C6 Fatura).
 * Se as duas concordam no mesmo alvo, aplica com rastreabilidade das duas
 * fontes. Se divergem, é conflito — nunca aplicado. Tipo Econômico é eixo
 * TOTALMENTE independente (`determinarTipoEconomicoAutomatico`, só
 * `PagamentoFatura`/`Estorno` com evidência estrutural forte) — nunca
 * derivado de Categoria, nunca de PIX/sinal/direção.
 */
export type ResultadoClassificacaoAutomatica =
  | { tipo: 'aplicado'; categoria: string | null; subcategoria: string | null; tipoEconomico: string | null; versao: number }
  | {
      tipo: 'nao_aplicado'
      motivo: 'classificacao_manual_existente' | 'sem_texto_observado' | 'sem_correspondencia' | 'conflito' | 'conflito_versao'
    }

/**
 * Quando a transação é a última da página, o extrator do Santander incorpora ao complemento o rodapé da página ("Inteligente - dd/mm/aaaa", do título "Extrato Consolidado Inteligente - …"). Esse
 * fragmento não é parte do nome da contraparte: sem retirá-lo, o MESMO nome não casaria com a contraparte aprovada (que exige o nome exato). Só o rodapé exato no fim do texto, só no Santander; o
 * payload gravado nunca é alterado (a identidade documental e a idempotência da importação ficam intactas).
 */
const RODAPE_PAGINA_SANTANDER = /\s+inteligente\s*-\s*\d{2}\/\d{2}\/\d{4}\s*$/i

export function contraparteNomeada(texto: string, origemTipo: string): { direcao: 'enviado' | 'recebido'; nome: string; podeEstarCortado: boolean } | null {
  const limpo = origemTipo === 'lancamento-santander' ? texto.replace(RODAPE_PAGINA_SANTANDER, '') : texto
  const cp = extrairContraparteDoLancamento(limpo, origemTipo)
  if (cp === null) return null
  // O sinal de corte vem do próprio formato — largura do detalhe no BB (extrator) e largura fixa de 25 no complemento do extrato Santander.
  const podeEstarCortado = cp.nomePodeEstarCortado || (origemTipo === 'lancamento-santander' && nomeNaLarguraDoCorteSantander(cp.nomeNormalizado))
  return { direcao: cp.direcao, nome: cp.nomeNormalizado, podeEstarCortado }
}

interface CandidatoCategoria {
  categoria: string
  subcategoria: string
  regraId?: number
  regraVersao?: number
  /** A regra de texto veio da base de conhecimento (proveniência própria), não de referência importada. */
  regraDaBase?: boolean
  mapeamentoEmissorId?: number
  mapeamentoEmissorVersao?: number
  /** Regra PADRÃO do produto (camada de último recurso) — nunca coexiste com `regraId`/mapeamento (só atua sem nenhuma correspondência importada). */
  regraPadraoChave?: string
  regraPadraoVersao?: number
}

type ResolucaoCategoria = { tipo: 'sem_correspondencia' } | { tipo: 'conflito' } | { tipo: 'determinado'; candidato: CandidatoCategoria }

/** Origens de lançamento de fatura de cartão (o crédito tem sentido ambíguo no contrato canônico). */
const ORIGENS_DE_FATURA: readonly string[] = ['lancamento-fatura-c6', 'lancamento-fatura-itau', 'lancamento-fatura-santander']

function chaveAlvo(categoria: string, subcategoria: string): string {
  return `${categoria} ${subcategoria}`
}

/**
 * Combina as duas fontes de Categoria/Subcategoria com a mesma segurança
 * de "múltiplos matches conflitantes" já usada dentro de cada fonte:
 * concordam → aplica com dupla rastreabilidade; divergem → conflito, nunca
 * decide sozinho.
 */
function combinarCategoria(porTexto: ResultadoCorrespondencia, porEmissor: ResultadoMapeamentoEmissor): ResolucaoCategoria {
  if (porTexto.tipo === 'conflito' || porEmissor.tipo === 'conflito') return { tipo: 'conflito' }

  const candidatos: CandidatoCategoria[] = []
  if (porTexto.tipo === 'correspondencia_unica') {
    candidatos.push({ categoria: porTexto.categoria, subcategoria: porTexto.subcategoria, regraId: porTexto.regraId, regraVersao: porTexto.regraVersao, regraDaBase: porTexto.origem === 'base' })
  }
  if (porEmissor.tipo === 'correspondencia_unica') {
    candidatos.push({
      categoria: porEmissor.categoria,
      subcategoria: porEmissor.subcategoria,
      mapeamentoEmissorId: porEmissor.mapeamentoId,
      mapeamentoEmissorVersao: porEmissor.mapeamentoVersao
    })
  }

  if (candidatos.length === 0) return { tipo: 'sem_correspondencia' }
  if (candidatos.length === 1) return { tipo: 'determinado', candidato: candidatos[0]! }

  const [a, b] = candidatos as [CandidatoCategoria, CandidatoCategoria]
  if (chaveAlvo(a.categoria, a.subcategoria) !== chaveAlvo(b.categoria, b.subcategoria)) {
    return { tipo: 'conflito' }
  }
  return {
    tipo: 'determinado',
    candidato: {
      categoria: a.categoria,
      subcategoria: a.subcategoria,
      regraId: a.regraId ?? b.regraId,
      regraVersao: a.regraVersao ?? b.regraVersao,
      regraDaBase: a.regraDaBase ?? b.regraDaBase,
      mapeamentoEmissorId: a.mapeamentoEmissorId ?? b.mapeamentoEmissorId,
      mapeamentoEmissorVersao: a.mapeamentoEmissorVersao ?? b.mapeamentoEmissorVersao
    }
  }
}

/**
 * Resultado da resolução PURA (sem escrita) — extraída de `aplicarClassificacaoPorRegra` para ser
 * reaproveitada por um reprocessamento em lote (auditoria "prévia de impacto", sem tocar o banco) sem
 * duplicar a regra de decisão em um segundo lugar que pudesse divergir.
 */
export type ResolucaoClassificacaoAutomatica =
  | {
      tipo: 'resolvido'
      categoria: string | null
      subcategoria: string | null
      tipoEconomico: TipoEconomico | null
      origemAtual: OrigemClassificacao
      acoes: AcoesCorrecaoClassificacao
      opcoesOrigem: OpcoesOrigemCorrecao
    }
  | {
      tipo: 'nao_aplicavel'
      motivo: 'classificacao_manual_existente' | 'sem_texto_observado' | 'sem_correspondencia' | 'conflito'
    }

async function resolverClassificacaoAutomatica(
  db: Kysely<Database>,
  entidadeDefinitivaId: number,
  opcoes: OpcoesClassificacaoAutomatica = {}
): Promise<ResolucaoClassificacaoAutomatica> {
  const simular = opcoes.simularNovaOcorrencia === true
  const origemLida = await obterOrigemClassificacao(db, entidadeDefinitivaId)
  const origemAtual: OrigemClassificacao = simular ? { ...origemLida, origem: null } : origemLida
  if (origemAtual.origem === 'manual') {
    // Uma classificação que só veio da REGRA APRENDIDA (gravada como 'manual' para nenhum motor automático a sobrescrever) cede à PROVA documental de
    // transferência própria que chegou depois (ex.: o extrato do outro banco foi importado após o Santander). Decisão humana direta (sem proveniência de regra
    // aprendida) nunca é tocada, nem pela prova.
    const aprendida = await obterProvenienciaAprendidaTransacao(db, entidadeDefinitivaId)
    if (aprendida === null || (await obterNaturezaTransferenciaPropria(db, entidadeDefinitivaId)) === null) {
      return { tipo: 'nao_aplicavel', motivo: 'classificacao_manual_existente' }
    }
  }

  const observado = await obterTextoObservadoTransacao(db, entidadeDefinitivaId)
  if (observado === null) {
    return { tipo: 'nao_aplicavel', motivo: 'sem_texto_observado' }
  }
  const { texto: textoObservado, origemTipo, parcela } = observado
  // O nome que o usuário deu à categoria vale ao GRAVAR. Todas as fontes (pacote, decisão aprovada, cartão, padrão, terceiros, aprendida) guardam o nome de quando foram criadas; só o alvo
  // final passa pelo alias — as travas que dependem do nome canônico (F15, destino de aporte, combinação de fontes) continuam sobre o nome original.
  const aliases = await mapaDeAliases(db)
  const comAlias = (categoria: string, subcategoria: string) => aplicarAlias(aliases, { categoria, subcategoria })

  const [regras, mapeamentosAtivos, categoriaEmissorObservada, valorLinha] = await Promise.all([
    listarRegrasParaCorrespondencia(db),
    listarMapeamentosEmissorAtivos(db),
    obterCategoriaEmissorTransacao(db, entidadeDefinitivaId),
    db.selectFrom('entidade_definitiva').select('valor_principal_centavos').where('id', '=', entidadeDefinitivaId).executeTakeFirst()
  ])
  // Sentido canônico SEM tipo econômico (mesmo critério do aprendizado): separa a compra parcelada "X" (saída) do estorno "X" (entrada) da mesma loja.
  const fluxoSemTipo = valorLinha ? determinarFluxoFinanceiro(origemTipo, valorLinha.valor_principal_centavos, null).tipo : null
  const sentidoDaTransacao = fluxoSemTipo === 'entrada' || fluxoSemTipo === 'saida' ? fluxoSemTipo : null
  // O crédito de uma fatura de cartão tem fluxo ambíguo, mas NUNCA é a compra — uma regra declarada para SAÍDA (aprendida numa compra, aporte por cartão…) não vale nele
  // nem quando a categoria é de uma família que a trava F6 aceita em crédito (Investimento). Exceção: a decisão APROVADA de valor exato, que a pessoa tomou para aquele valor.
  // Só a elegibilidade das regras ATIVAS muda; as regras em revisão continuam podendo bloquear (só tornam o resultado mais conservador). O fluxo e a trava F6 seguem iguais.
  const creditoDeFaturaParaRegras = ORIGENS_DE_FATURA.includes(origemTipo) && valorLinha !== undefined && valorLinha.valor_principal_centavos < 0
  // Também não vale no crédito a regra de APORTE (natureza declarada ou destino de aporte, mesmo sem sentido declarado): aporte é dinheiro que sai; um crédito na fatura com essa
  // categoria seria um "aporte negativo" inferido sem prova (caso real no golden: decisão aprovada sem sentido, natureza AporteInvestimento, num crédito de centavos).
  const destinosDeAporte = creditoDeFaturaParaRegras ? await listarDestinosDeAporteBase(db) : new Set<string>()
  const regraDeSaidaOuAporte = (r: (typeof regras.ativas)[number]) => r.sentido === 'saida' || r.natureza === 'AporteInvestimento' || destinosDeAporte.has(chaveDestinoAporte(r.categoria, r.subcategoria))
  const regrasAtivasElegiveis = creditoDeFaturaParaRegras ? regras.ativas.filter((r) => !regraDeSaidaOuAporte(r) || r.valorExatoCentavos != null) : regras.ativas

  // Correspondência SELETIVA: sentido da regra, palavra inteira em chave curta, específica prevalece e bloqueio por conflito comprovado.
  // Em texto de transferência (PIX/TED/boleto…) a regra mais longa NÃO prevalece sobre a mais curta: a mesma contraparte pode ter finalidades diferentes.
  // Continuidade: da 2ª parcela em diante a regra de PLANO ("loja @6x", mesma compra parcelada decidida pelo usuário) é mais específica e prevalece sobre a
  // regra geral do comerciante. Só a fatura Santander declara a parcela com fidelidade comprovada.
  const textoParaRegras = parcela !== null && parcela.atual > 1 && parcela.total >= parcela.atual && origemTipo === 'lancamento-fatura-santander' ? `${textoObservado}${qualificadorDePlano(parcela.total)}` : textoObservado
  const destinosDeInvestimento = await listarDestinosDeAporteBase(db)
  const porTexto = encontrarCorrespondenciaSeletiva(textoParaRegras, sentidoDaTransacao, regrasAtivasElegiveis, regras.emRevisao, {
    especificaPrevalece: !temMarcadorDeTransferencia(normalizarPalavraChave(textoObservado)),
    // Classe de comerciante nunca decide texto de transferência (PIX/TED/boleto…) — a contraparte pode ter qualquer finalidade.
    usarClasses: !temMarcadorDeTransferencia(normalizarPalavraChave(textoObservado)),
    // Contraparte nomeada (molde da origem) para as contrapartes APROVADAS, que casam por nome exato
    contraparte: contraparteNomeada(textoObservado, origemTipo),
    valorCentavosAbs: valorLinha ? Math.abs(valorLinha.valor_principal_centavos) : null,
    // escopo por emissor das decisões aprovadas e nome cortado pela fatura Itaú
    origemTipo,
    // Coincidência frágil de trecho não decide sozinha; destino de investimento/aporte exige evidência mais forte (tira a compra das despesas)
    exigirEvidencia: true,
    ehInvestimento: (categoria, subcategoria) => categoriaEhInvestimento(categoria) || destinosDeInvestimento.has(chaveDestinoAporte(categoria, subcategoria)),
    // F15 (despesa num crédito não é automática; Receitas numa saída também não): quando a regra do usuário não pode ser aplicada neste sentido, a apresentação (se houver) assume
    categoriaPermitida: (categoria) => (sentidoDaTransacao === 'entrada' ? categoriaPodeSerAutomaticaEmEntrada(categoria) : sentidoDaTransacao === 'saida' ? categoriaPodeSerAutomaticaEmSaida(categoria) : true)
  })
  const porEmissor = resolverCategoriaEmissor(categoriaEmissorObservada, mapeamentosAtivos)
  // Decisão sobre ESTA compra (aprovada uma a uma ou registrada pelo usuário na planilha), trazida pelo pacote como impressão. Precedência das fontes de categoria
  // compra aprovada > decisão aprovada de texto > compra da planilha > regras de histórico/classe combinadas com o emissor. Decisão de uma pessoa (aprovada ou
  // da planilha, sobre esta compra) não é combinada com a categoria do emissor: o mapeamento do emissor é uma classe genérica, não uma decisão.
  const decisaoCompra = simular ? { aprovada: { tipo: 'nenhuma' as const }, historico: { tipo: 'nenhuma' as const } } : await resolverDecisaoDeCompra(db, entidadeDefinitivaId)
  const candidatoCompra = (d: DecisaoDeCompra): ResolucaoCategoria => ({ tipo: 'determinado', candidato: { categoria: d.categoria, subcategoria: d.subcategoria, regraPadraoChave: provenienciaCompra(d), regraPadraoVersao: d.versao } })
  const compraAprovada = decisaoCompra.aprovada.tipo === 'decidida'
  let resolucaoCategoria: ResolucaoCategoria =
    decisaoCompra.aprovada.tipo === 'conflito'
      ? { tipo: 'conflito' }
      : decisaoCompra.aprovada.tipo === 'decidida'
        ? candidatoCompra(decisaoCompra.aprovada)
        : porTexto.tipo === 'correspondencia_unica' && porTexto.aprovada === true
          ? combinarCategoria(porTexto, { tipo: 'sem_correspondencia' })
          : decisaoCompra.historico.tipo === 'decidida'
            ? candidatoCompra(decisaoCompra.historico)
            : decisaoCompra.historico.tipo === 'conflito'
              ? { tipo: 'conflito' }
              : combinarCategoria(porTexto, porEmissor)
  // Camada de ÚLTIMO recurso: regra padrão do produto (rótulo institucional, só débito, só na origem comprovada). Só atua sem NENHUMA correspondência
  // importada (um conflito entre regras do usuário continua conflito) e nunca quando uma regra importada em revisão casa com o texto — a decisão do
  // usuário pendente nunca é substituída pelo padrão.
  if (resolucaoCategoria.tipo === 'sem_correspondencia') {
    const padrao = valorLinha ? encontrarRegraPadrao(textoObservado, origemTipo, valorLinha.valor_principal_centavos) : null
    if (padrao) {
      const textoNormalizado = normalizarPalavraChave(textoObservado)
      const emRevisao = (await listarRegrasNecessitamRevisao(db)).some((r) => r.palavraChave.trim() !== '' && textoNormalizado.includes(normalizarPalavraChave(r.palavraChave)))
      if (!emRevisao) {
        resolucaoCategoria = { tipo: 'determinado', candidato: { categoria: padrao.categoria, subcategoria: padrao.subcategoria, regraPadraoChave: padrao.chave, regraPadraoVersao: padrao.versao } }
      }
    }
  }
  // Tipo econômico por rótulo institucional (pagamento de fatura, estorno, resgate do Tesouro). A transferência ENTRE CONTAS PRÓPRIAS não vem de cadastro de
  // identidade: vem da PROVA DOCUMENTAL calculada na importação (nome do titular da Capa BTG + perna única do mesmo valor — `reconhecer-transferencias-proprias.ts`).
  let resolucaoTipoEconomico = determinarTipoEconomicoAutomatico(textoObservado, origemTipo, sentidoDaTransacao)
  if (resolucaoTipoEconomico.tipo === 'indeterminado' && !simular && (await obterNaturezaTransferenciaPropria(db, entidadeDefinitivaId)) !== null) {
    resolucaoTipoEconomico = { tipo: 'determinado', tipoEconomico: 'TransferenciaInterna' }
  }
  // Natureza PROVADA por pareamento documental exato (devolução de PIX × envio, PIX recusado × estornado, débito ao emissor × "Pag Fatura" da fatura C6)
  // só quando nada mais determinou o tipo. Como a transferência própria, é neutra e não leva categoria (a de apresentação de PIX/TED, por exemplo, sai).
  // A prova do Itaú (crédito × compra da mesma fatura) NÃO reabre uma decisão da pessoa sobre ESTA linha (compra aprovada uma a uma, decisão aprovada de valor exato ou a linha que ela classificou
  // na planilha): essas decisões já aprovadas continuam valendo exatamente como foram aprovadas.
  const decisaoDaPessoaParaALinha =
    compraAprovada ||
    (porTexto.tipo === 'correspondencia_unica' && porTexto.aprovada === true && porTexto.valorExato === true) ||
    (decisaoCompra.aprovada.tipo !== 'decidida' && !(porTexto.tipo === 'correspondencia_unica' && porTexto.aprovada === true) && decisaoCompra.historico.tipo === 'decidida')
  const provada = resolucaoTipoEconomico.tipo === 'indeterminado' && !simular ? await obterNaturezaProvadaComRegra(db, entidadeDefinitivaId) : null
  // A prova de estorno dentro da fatura (Itaú e Santander) nunca reabre uma decisão da pessoa sobre ESTA linha.
  const provaDeEstornoNaFatura = provada !== null && (provada.regra === 'estorno-compra-mesma-fatura-itau' || provada.regra === 'estorno-compra-mesma-fatura-santander')
  const naturezaProvada = provada !== null && !(provaDeEstornoNaFatura && decisaoDaPessoaParaALinha) ? provada.natureza : null
  if (naturezaProvada !== null) resolucaoTipoEconomico = { tipo: 'determinado', tipoEconomico: naturezaProvada }
  // Natureza declarada por uma DECISÃO APROVADA (hoje só PagamentoFatura — boleto de fatura de cartão não pode virar despesa nova e duplicar as compras da fatura).
  // Só quando nada mais determinou o tipo (rótulo institucional, prova ou presunção de transferência própria vencem).
  // H2 (pós-): quando é a decisão aprovada que define a NATUREZA, a regra dela é a origem auditável da mudança — inclusive quando a categoria não é gravada (transferência própria).
  let tipoPorDecisaoDeTexto = false
  if (resolucaoTipoEconomico.tipo === 'indeterminado' && porTexto.tipo === 'correspondencia_unica' && porTexto.natureza === 'PagamentoFatura') {
    resolucaoTipoEconomico = { tipo: 'determinado', tipoEconomico: 'PagamentoFatura' }
    tipoPorDecisaoDeTexto = true
  }
  // Transferência entre contas próprias APROVADA pela pessoa (direção e valor exatos, nome do texto): decisão explícita, não presunção nem prova documental. Neutra: não é receita nem despesa e
  // não leva categoria (ver `ehTransferenciaPropria` abaixo). Só quando nada mais determinou o tipo.
  if (resolucaoTipoEconomico.tipo === 'indeterminado' && porTexto.tipo === 'correspondencia_unica' && porTexto.natureza === 'TransferenciaInterna') {
    resolucaoTipoEconomico = { tipo: 'determinado', tipoEconomico: 'TransferenciaInterna' }
    tipoPorDecisaoDeTexto = true
  }
  // Aporte em investimento: a decisão aprovada vale para o DESTINO (ex.: Consórcio, obra de Cotas). Só SAÍDA bancária, só quando nada mais determinou o tipo e a categoria é a
  // desse destino — seja por regra do texto, do histórico ou da base. Não cria posição nem ativo: o patrimônio segue nas posições comprovadas.
  // Este é o ÚNICO ponto em que o aporte é PRESUMIDO pela categoria de destino (não é rótulo institucional, prova nem decisão de valor exato) — ver `correcaoDeAporteVale`.
  let aportePresumidoPorDestino = false
  if (resolucaoTipoEconomico.tipo === 'indeterminado' && sentidoDaTransacao === 'saida' && resolucaoCategoria.tipo === 'determinado') {
    const { categoria, subcategoria } = resolucaoCategoria.candidato
    if ((await listarDestinosDeAporteBase(db)).has(chaveDestinoAporte(categoria, subcategoria))) {
      resolucaoTipoEconomico = { tipo: 'determinado', tipoEconomico: 'AporteInvestimento' }
      aportePresumidoPorDestino = true
    }
  }
  // PIX entre contas próprias: TransferenciaInterna nunca recebe Categoria/
  // Subcategoria de despesa/receita junto — mesmo que algum TabRegras/categoriaEmissor coincida
  // por acaso, transferência entre contas do próprio usuário não é gasto nem receita.
  const ehTransferenciaPropria = naturezaProvada !== null || (resolucaoTipoEconomico.tipo === 'determinado' && resolucaoTipoEconomico.tipoEconomico === 'TransferenciaInterna')
  // Crédito (Entrada pelo contrato canônico) nunca recebe AUTOMATICAMENTE uma categoria de despesa — fica sem categoria para decisão humana.
  // E2, simétrico: saída nunca recebe AUTOMATICAMENTE uma categoria de Receitas (estorno de loja casando com a compra parcelada da mesma loja).
  // Exceção: a compra APROVADA uma a uma (ex.: o crédito de ajuste de uma compra parcelada, decidido pela pessoa para ESTA linha) não é inferência automática.
  let categoriaBloqueadaEmEntrada = false
  if (resolucaoCategoria.tipo === 'determinado' && !ehTransferenciaPropria && valorLinha && !compraAprovada) {
    const tipoEc = resolucaoTipoEconomico.tipo === 'determinado' ? resolucaoTipoEconomico.tipoEconomico : null
    const fluxo = determinarFluxoFinanceiro(origemTipo, valorLinha.valor_principal_centavos, tipoEc, resolucaoCategoria.candidato.subcategoria).tipo
    const categoriaEscolhida = resolucaoCategoria.candidato.categoria
    // F6 (F15 estrita em fatura): o crédito de uma fatura de cartão (valor < 0) e qualquer lançamento de tipo Estorno NUNCA recebem categoria de despesa automaticamente — só famílias de
    // crédito (Receitas etc.). Exceções, que são decisões da pessoa e não inferência: a compra aprovada uma a uma (acima) e a decisão aprovada de VALOR EXATO que casa com este crédito.
    const creditoDeFatura = ORIGENS_DE_FATURA.includes(origemTipo) && valorLinha.valor_principal_centavos < 0
    const decisaoAprovadaDoValor = porTexto.tipo === 'correspondencia_unica' && porTexto.aprovada === true && porTexto.valorExato === true && porTexto.categoria === categoriaEscolhida
    // a linha que a PRÓPRIA pessoa classificou na planilha (mesma loja, valor e mês da fatura) também é decisão dela sobre ESTA linha, não inferência
    const decisaoDaPlanilhaParaALinha = decisaoCompra.aprovada.tipo !== 'decidida' && !(porTexto.tipo === 'correspondencia_unica' && porTexto.aprovada === true) && decisaoCompra.historico.tipo === 'decidida'
    const despesaEmCredito = (creditoDeFatura || tipoEc === 'Estorno') && !categoriaPodeSerAutomaticaEmEntrada(categoriaEscolhida) && !decisaoAprovadaDoValor && !decisaoDaPlanilhaParaALinha
    if (despesaEmCredito || (fluxo === 'entrada' && !categoriaPodeSerAutomaticaEmEntrada(categoriaEscolhida)) || (fluxo === 'saida' && !categoriaPodeSerAutomaticaEmSaida(categoriaEscolhida))) {
      categoriaBloqueadaEmEntrada = true
    }
  }

  // Regra de COMPRAS DE TERCEIROS: decisão sua reaplicada, só com identidade segura IGUAL (descrição + cartão/portador + plano de parcelas) e regra ATIVA.
  // Fica antes da regra de categoria porque é mais específica; a origem continua 'manual' (nenhum motor automático a sobrescreve depois).
  if (opcoes.usarAprendidas === true && resolucaoTipoEconomico.tipo === 'indeterminado') {
    const terceiros = await resolverRegraTerceirosParaTransacao(db, entidadeDefinitivaId)
    if (terceiros !== null) {
      const acoesTerceiros: AcoesCorrecaoClassificacao = { tipoEconomico: { acao: 'definir', valor: 'CompraTerceiros' }, terceiro: { acao: 'definir', valor: terceiros.terceiro } }
      if (terceiros.categoria !== null && terceiros.subcategoria !== null) {
        const alvoT = comAlias(terceiros.categoria, terceiros.subcategoria)
        acoesTerceiros.categoria = { acao: 'definir', valor: alvoT.categoria }
        acoesTerceiros.subcategoria = { acao: 'definir', valor: alvoT.subcategoria }
      }
      const alvoTerc = terceiros.categoria !== null && terceiros.subcategoria !== null ? comAlias(terceiros.categoria, terceiros.subcategoria) : null
      return {
        tipo: 'resolvido',
        categoria: alvoTerc === null ? null : alvoTerc.categoria,
        subcategoria: alvoTerc === null ? null : alvoTerc.subcategoria,
        tipoEconomico: 'CompraTerceiros',
        origemAtual,
        acoes: acoesTerceiros,
        opcoesOrigem: { origem: 'manual', regraTerceirosId: terceiros.regraId, regraTerceirosVersaoAplicada: terceiros.versao }
      }
    }
  }

  // Regra de CARTÃO (decisão do usuário): as compras de um cartão com tratamento de aporte são aporte, não despesa de consumo. Vem depois da regra de terceiros (decisão
  // humana de identidade mais específica) e antes da regra aprendida/da referência (que não conhecem o cartão); só sem evidência estrutural de tipo econômico.
  // Não depende de `usarAprendidas`: é regra determinística explícita, não aprendizado — a reavaliação e a prévia a enxergam como suporte.
  if (resolucaoTipoEconomico.tipo === 'indeterminado' && origemTipo === 'lancamento-fatura-santander') {
    const porCartao = await resolverClassificacaoPorCartao(db, entidadeDefinitivaId)
    if (porCartao !== null) {
      const alvoC = comAlias(porCartao.alvo.categoria, porCartao.alvo.subcategoria)
      return {
        tipo: 'resolvido',
        categoria: alvoC.categoria,
        subcategoria: alvoC.subcategoria,
        tipoEconomico: porCartao.alvo.tipoEconomico,
        origemAtual,
        acoes: { categoria: { acao: 'definir', valor: alvoC.categoria }, subcategoria: { acao: 'definir', valor: alvoC.subcategoria }, tipoEconomico: { acao: 'definir', valor: porCartao.alvo.tipoEconomico } },
        opcoesOrigem: { origem: 'regra', regraPadraoChave: provenienciaDaRegraCartao(porCartao.cartao), regraPadraoVersaoAplicada: porCartao.versao }
      }
    }
  }

  //  (substitui a espera do R2/): cartão novo ainda sem resposta recebe a classificação normal de loja. Só decisão REAPLICADA com origem 'manual' (aprendida)
  // fica de fora até a resposta — senão a reaplicação das regras de cartão ("substitui") não poderia trocar a classificação. Classificação feita pela pessoa nunca é tocada.
  const cartaoPendente = resolucaoTipoEconomico.tipo === 'indeterminado' && origemTipo === 'lancamento-fatura-santander' && !compraAprovada && (await cartaoAguardaDecisao(db, entidadeDefinitivaId))

  // A correção EXPLÍCITA de um aporte presumido pela categoria de destino (regra de texto da base, inclusive decisão aprovada de texto) vale para as
  // próximas ocorrências IDÊNTICAS — mesma origem, sentido e texto exato. Nunca vence: cartão com regra especial (ou aguardando decisão), compra/valor decidido para a linha,
  // texto de transferência (PIX/TED/boleto: a contraparte tem finalidades variadas), extrato bancário, linha já classificada automaticamente (não é retroativo), regra cujo
  // alvo é investimento, nem regra que não nasceu da correção de um aporte (desde o último reaprendizado — evidência antiga não vale para outra finalidade).
  const correcaoDeAporteVale = async (): Promise<boolean> => {
    if (!aportePresumidoPorDestino || opcoes.usarAprendidas !== true) return false
    if (!ORIGENS_DE_FATURA.includes(origemTipo) || sentidoDaTransacao !== 'saida') return false
    if (temMarcadorDeTransferencia(normalizarPalavraChave(textoObservado))) return false
    if (decisaoCompra.aprovada.tipo !== 'nenhuma' || decisaoCompra.historico.tipo !== 'nenhuma') return false
    if (porTexto.tipo === 'correspondencia_unica' && porTexto.aprovada === true && porTexto.valorExato === true) return false
    if (origemAtual.origem === 'regra') return false
    if (origemTipo === 'lancamento-fatura-santander' && ((await resolverClassificacaoPorCartao(db, entidadeDefinitivaId)) !== null || (await cartaoAguardaDecisao(db, entidadeDefinitivaId)))) return false
    if (opcoes.sonda?.soAlcance === true) return true
    const aprendida = await resolverRegraAprendidaParaTransacao(db, entidadeDefinitivaId)
    if (aprendida === null) return false
    if (categoriaEhInvestimento(aprendida.alvo.categoria) || destinosDeInvestimento.has(chaveDestinoAporte(aprendida.alvo.categoria, aprendida.alvo.subcategoria))) return false
    return regraNasceuDeCorrecaoDeAporte(db, aprendida.regraId)
  }

  // Regra aprendida (decisão humana anterior) — só sem evidência ESTRUTURAL de tipo econômico (pagamento de fatura, estorno,
  // transferência própria ficam protegidos) e vence a referência (TabRegras/categoriaEmissor), que continua como fallback abaixo.
  if (opcoes.usarAprendidas === true && !cartaoPendente && (resolucaoTipoEconomico.tipo === 'indeterminado' || (await correcaoDeAporteVale()))) {
    if (opcoes.sonda) {
      opcoes.sonda.alcancou = true
      if (opcoes.sonda.soAlcance === true) return { tipo: 'nao_aplicavel', motivo: 'sem_correspondencia' }
    }
    const aprendida = await resolverRegraAprendidaParaTransacao(db, entidadeDefinitivaId)
    if (aprendida !== null) {
      const alvoA = comAlias(aprendida.alvo.categoria, aprendida.alvo.subcategoria)
      const acoesAprendidas: AcoesCorrecaoClassificacao = {
        categoria: { acao: 'definir', valor: alvoA.categoria },
        subcategoria: { acao: 'definir', valor: alvoA.subcategoria }
      }
      if (aprendida.alvo.tipoEconomico !== null) acoesAprendidas.tipoEconomico = { acao: 'definir', valor: aprendida.alvo.tipoEconomico }
      return {
        tipo: 'resolvido',
        categoria: alvoA.categoria,
        subcategoria: alvoA.subcategoria,
        tipoEconomico: aprendida.alvo.tipoEconomico,
        origemAtual,
        acoes: acoesAprendidas,
        // A origem continua 'manual' (decisão humana reaplicada): nenhum motor automático a sobrescreve depois.
        opcoesOrigem: { origem: 'manual', regraAprendidaTransacaoId: aprendida.regraId, regraAprendidaTransacaoVersaoAplicada: aprendida.versao }
      }
    }
  }

  // Regra aprendida em outra instalação e exportada para o pacote: mesma precedência da regra local (que, quando existe, sempre vence — ver a função). É conhecimento
  // determinístico do pacote, não aprendizado novo: não depende de `usarAprendidas` e fica como origem 'regra', com proveniência própria.
  if (resolucaoTipoEconomico.tipo === 'indeterminado') {
    const daBase = await resolverAprendidaDaBaseParaTransacao(db, entidadeDefinitivaId)
    if (daBase !== null) {
      const alvoB = comAlias(daBase.alvo.categoria, daBase.alvo.subcategoria)
      const acoesBase: AcoesCorrecaoClassificacao = { categoria: { acao: 'definir', valor: alvoB.categoria }, subcategoria: { acao: 'definir', valor: alvoB.subcategoria } }
      if (daBase.alvo.tipoEconomico !== null) acoesBase.tipoEconomico = { acao: 'definir', valor: daBase.alvo.tipoEconomico }
      return {
        tipo: 'resolvido',
        categoria: alvoB.categoria,
        subcategoria: alvoB.subcategoria,
        tipoEconomico: daBase.alvo.tipoEconomico,
        origemAtual,
        acoes: acoesBase,
        opcoesOrigem: { origem: 'regra', regraPadraoChave: `${PREFIXO_PROVENIENCIA_APRENDIDA_BASE}${daBase.id}`, regraPadraoVersaoAplicada: daBase.versao }
      }
    }
  }

  // Preservação: uma classificação AUTOMÁTICA já aplicada por uma regra ativa não é retirada só porque uma regra em REVISÃO (nunca decisiva) passou a discordar. Só quando a
  // regra escolhida agora é exatamente a que sustenta o alvo atual — nenhuma regra mais confiável o substitui —, o que já estava classificado permanece. Linha nova em conflito
  // continua sem classificação (decisão humana).
  const conservarPorConflitoDeRevisao = async (): Promise<boolean> => {
    if (opcoes.limparSemSuporte !== true || origemAtual.origem !== 'regra' || porTexto.tipo !== 'conflito' || porTexto.motivo !== 'revisao_bloqueia') return false
    const escolhida = porTexto.candidatos[0]
    if (escolhida === undefined) return false
    const atual = await db.selectFrom('classificacao_financeira').select(['categoria', 'subcategoria']).where('entidade_definitiva_id', '=', entidadeDefinitivaId).executeTakeFirst()
    const alvoE = comAlias(escolhida.categoria, escolhida.subcategoria)
    return atual?.categoria === alvoE.categoria && atual?.subcategoria === alvoE.subcategoria
  }
  const semSuporte = (motivo: 'sem_correspondencia' | 'conflito'): ResolucaoClassificacaoAutomatica =>
    opcoes.limparSemSuporte === true && origemAtual.origem === 'regra'
      ? { tipo: 'resolvido', categoria: null, subcategoria: null, tipoEconomico: null, origemAtual, acoes: { categoria: { acao: 'limpar' }, subcategoria: { acao: 'limpar' }, tipoEconomico: { acao: 'limpar' } }, opcoesOrigem: { origem: 'regra' } }
      : { tipo: 'nao_aplicavel', motivo }
  if (resolucaoCategoria.tipo === 'sem_correspondencia' && resolucaoTipoEconomico.tipo === 'indeterminado') {
    return semSuporte('sem_correspondencia')
  }
  if (resolucaoCategoria.tipo === 'conflito' && resolucaoTipoEconomico.tipo === 'indeterminado') {
    if (await conservarPorConflitoDeRevisao()) return { tipo: 'nao_aplicavel', motivo: 'conflito' }
    return semSuporte('conflito')
  }

  const acoes: AcoesCorrecaoClassificacao = {}
  const opcoesOrigem: OpcoesOrigemCorrecao = { origem: 'regra' }

  const alvoFinal = resolucaoCategoria.tipo === 'determinado' ? comAlias(resolucaoCategoria.candidato.categoria, resolucaoCategoria.candidato.subcategoria) : null
  if (resolucaoCategoria.tipo === 'determinado' && alvoFinal !== null && !ehTransferenciaPropria && !categoriaBloqueadaEmEntrada) {
    acoes.categoria = { acao: 'definir', valor: alvoFinal.categoria }
    acoes.subcategoria = { acao: 'definir', valor: alvoFinal.subcategoria }
    if (resolucaoCategoria.candidato.regraId !== undefined) {
      if (resolucaoCategoria.candidato.regraDaBase === true) {
        opcoesOrigem.regraBaseId = resolucaoCategoria.candidato.regraId
        opcoesOrigem.regraBaseVersaoAplicada = resolucaoCategoria.candidato.regraVersao
      } else {
        opcoesOrigem.regraCategorizacaoId = resolucaoCategoria.candidato.regraId
        opcoesOrigem.regraVersaoAplicada = resolucaoCategoria.candidato.regraVersao
      }
    }
    if (resolucaoCategoria.candidato.regraPadraoChave !== undefined) {
      opcoesOrigem.regraPadraoChave = resolucaoCategoria.candidato.regraPadraoChave
      opcoesOrigem.regraPadraoVersaoAplicada = resolucaoCategoria.candidato.regraPadraoVersao
    }
    if (resolucaoCategoria.candidato.mapeamentoEmissorId !== undefined) {
      opcoesOrigem.mapeamentoEmissorId = resolucaoCategoria.candidato.mapeamentoEmissorId
      opcoesOrigem.mapeamentoEmissorVersaoAplicada = resolucaoCategoria.candidato.mapeamentoEmissorVersao
    }
  }
  if (resolucaoTipoEconomico.tipo === 'determinado') {
    acoes.tipoEconomico = { acao: 'definir', valor: resolucaoTipoEconomico.tipoEconomico }
    // A decisão aprovada que definiu só a natureza fica registrada como origem (a categoria pode ter sido limpa — transferência própria — ou bloqueada pela F15).
    if (tipoPorDecisaoDeTexto && porTexto.tipo === 'correspondencia_unica' && opcoesOrigem.regraBaseId === undefined && opcoesOrigem.regraCategorizacaoId === undefined) {
      if (porTexto.origem === 'base') {
        opcoesOrigem.regraBaseId = porTexto.regraId
        opcoesOrigem.regraBaseVersaoAplicada = porTexto.regraVersao
      } else {
        opcoesOrigem.regraCategorizacaoId = porTexto.regraId
        opcoesOrigem.regraVersaoAplicada = porTexto.regraVersao
      }
    }
  } else if (provaDeEstornoNaFatura && decisaoDaPessoaParaALinha && origemAtual.origem === 'regra') {
    // F6/, independente da ORDEM: a prova de estorno vetada pela decisão da pessoa sobre esta linha não pode sobreviver como tipo AUTOMÁTICO gravado antes
    // de a decisão chegar (ex.: base ativada depois da importação). Só sai o tipo igual ao da prova vetada; qualquer outro tipo continua intocado.
    const atual = await db.selectFrom('classificacao_financeira').select('tipo_economico').where('entidade_definitiva_id', '=', entidadeDefinitivaId).executeTakeFirst()
    if (atual?.tipo_economico === provada!.natureza) acoes.tipoEconomico = { acao: 'limpar' }
  } else if (origemAtual.origem === 'regra' && !simular) {
    // Transferência entre contas gravada AUTOMATICAMENTE (prova, presunção ou contraparte titular de outra conta) cuja evidência deixou de existir — ex.: o documento da outra
    // conta foi excluído — não sobrevive como tipo órfão ao lado da categoria que a regra devolve. Aqui nenhuma fonte determinou o tipo; decisão da pessoa nunca chega a este ponto.
    const atual = await db.selectFrom('classificacao_financeira').select('tipo_economico').where('entidade_definitiva_id', '=', entidadeDefinitivaId).executeTakeFirst()
    if (atual?.tipo_economico === 'TransferenciaInterna') acoes.tipoEconomico = { acao: 'limpar' }
  }
  // Transferência entre contas próprias nunca carrega Categoria de despesa/receita: uma categoria automática anterior (dada antes de a prova existir) sai.
  if (ehTransferenciaPropria) {
    acoes.categoria = { acao: 'limpar' }
    acoes.subcategoria = { acao: 'limpar' }
  }

  if (categoriaBloqueadaEmEntrada && Object.keys(acoes).length === 0) return semSuporte('sem_correspondencia')
  // Uma categoria AUTOMÁTICA anterior que a trava passou a vetar (crédito de fatura, Estorno) sai — nenhuma classificação antiga é mantida só para evitar pendência (decisão manual nunca chega aqui).
  if (categoriaBloqueadaEmEntrada && origemAtual.origem === 'regra') {
    acoes.categoria = { acao: 'limpar' }
    acoes.subcategoria = { acao: 'limpar' }
  }

  return {
    tipo: 'resolvido',
    categoria: alvoFinal !== null && !ehTransferenciaPropria && !categoriaBloqueadaEmEntrada ? alvoFinal.categoria : null,
    subcategoria: alvoFinal !== null && !ehTransferenciaPropria && !categoriaBloqueadaEmEntrada ? alvoFinal.subcategoria : null,
    tipoEconomico: resolucaoTipoEconomico.tipo === 'determinado' ? resolucaoTipoEconomico.tipoEconomico : null,
    origemAtual,
    acoes,
    opcoesOrigem
  }
}

/**
 * A regra aprendida desta identidade DECIDIRIA uma ocorrência nova equivalente? Só leitura. `ativa`: a resolução simulada aplica uma regra aprendida
 * `candidata`: o passo da regra aprendida é alcançável (nenhuma regra estrutural, de cartão ou de terceiros a bloquearia depois da 2ª decisão).
 */
export async function regraAprendidaDecidiriaNovaOcorrencia(db: Kysely<Database>, entidadeDefinitivaId: number, status: 'ativa' | 'candidata'): Promise<boolean> {
  const sonda = { alcancou: false, soAlcance: status === 'candidata' }
  const r = await resolverClassificacaoAutomatica(db, entidadeDefinitivaId, { usarAprendidas: true, simularNovaOcorrencia: true, sonda })
  if (status === 'candidata') return sonda.alcancou
  return r.tipo === 'resolvido' && r.opcoesOrigem.regraAprendidaTransacaoId != null
}

/** Só para o reprocessamento em lote (prévia sem escrita) — nunca chamada pelo fluxo de promoção normal. */
export async function preverResolucaoClassificacaoAutomatica(
  db: Kysely<Database>,
  entidadeDefinitivaId: number,
  opcoes: OpcoesClassificacaoAutomatica = {}
): Promise<ResolucaoClassificacaoAutomatica> {
  return resolverClassificacaoAutomatica(db, entidadeDefinitivaId, opcoes)
}

export async function aplicarClassificacaoPorRegra(
  db: Kysely<Database>,
  entidadeDefinitivaId: number,
  opcoes: OpcoesClassificacaoAutomatica = {}
): Promise<ResultadoClassificacaoAutomatica> {
  const resolucao = await resolverClassificacaoAutomatica(db, entidadeDefinitivaId, opcoes)
  if (resolucao.tipo === 'nao_aplicavel') {
    return { tipo: 'nao_aplicado', motivo: resolucao.motivo }
  }

  const resultado = await corrigirClassificacao(db, entidadeDefinitivaId, resolucao.origemAtual.versao, resolucao.acoes, resolucao.opcoesOrigem)

  if (!resultado.sucesso) {
    return { tipo: 'nao_aplicado', motivo: 'conflito_versao' }
  }

  return {
    tipo: 'aplicado',
    categoria: resolucao.categoria,
    subcategoria: resolucao.subcategoria,
    tipoEconomico: resolucao.tipoEconomico,
    versao: resultado.versao
  }
}
