import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import AdmZip from 'adm-zip'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { caminhoContrapartesSensiveisDev, lerContrapartesSensiveisDev } from '../secrets/contrapartes-sensiveis-dev.js'
import { importarReferenciaDespesas, SEM_COMPLEMENTO_REFERENCIA, type ComplementoReferenciaLocal, type DecisaoPorCompraConfig, type RegraAprendidaExportadaConfig } from './importar-referencia-despesas.js'
import type { EntradaRegra, EntradaTaxonomia } from '../domain/taxonomia.js'
import { ALVO_NATUREZA_SEM_DESTINO, NATUREZAS_APROVAVEIS, type NaturezaAprovavel } from '../domain/decisoes-aprovadas.js'
import { importarReferenciaInvestimentos } from './importar-referencia-investimentos.js'

/**
 * Carga OPCIONAL de referências locais (Plano de Contas/TabRegras/histórico classificado/mapeamento categoriaEmissor/taxonomia
 * patrimonial) — chamada a cada abertura do app por `app/main/index.ts`, nunca condicionada a `AUREON_TEST_MODE`.
 *
 * O pacote conhece só o MECANISMO: qual arquivo de referência, quais planilhas dentro dele e qualquer conhecimento complementar
 * (regras adicionais, extensões de taxonomia, mapeamento do emissor) vêm de uma CONFIGURAÇÃO LOCAL, nunca do código distribuído:
 * `AUREON_REFERENCIAS_LOCAIS` (caminho do JSON) ou `<raiz>/.aureon-local/referencias-locais.json`. Caminhos relativos são resolvidos a
 * partir da pasta do próprio JSON. Sem configuração (o caso normal de uma instalação) nada é carregado e o app segue com a taxonomia
 * padrão e o aprendizado — que não dependem de nenhuma referência.
 *
 * Idempotente (`importarTaxonomia`/`importarRegras` já são idempotentes — F3-E). Ausência de configuração/arquivo/aba ou falha de
 * leitura é sempre reportada via `console.warn`/`console.error` (nunca silenciosa) e nunca derruba o processo.
 */

export interface ConfiguracaoReferenciasLocais {
  /** Arquivo .zip da referência (caminho absoluto, já resolvido). */
  arquivoReferencias: string
  planilhaDespesas: string
  planilhaInvestimentos: string
  complemento: ComplementoReferenciaLocal
}

const NOME_CONFIG_LOCAL = path.join('.aureon-local', 'referencias-locais.json')
const NOME_ARQUIVO_CONFIG = 'referencias-locais.json'

/**
 * Onde procurar a configuração local, em ordem: variável `AUREON_REFERENCIAS_LOCAIS`; pasta de dados do usuário (`userData`, o único lugar gravável e
 * estável de uma instalação — NUNCA a pasta do aplicativo, que no instalador é o ASAR); pasta `.aureon-local` do projeto (desenvolvimento). A primeira
 * que EXISTE vence. Nenhuma é empacotada no instalador.
 */
export function caminhoConfiguracaoReferenciasLocais(raizProjeto: string, ambiente: NodeJS.ProcessEnv = process.env, userDataDir?: string): string | null {
  // Variável definida é AUTORITATIVA: aponta para o arquivo ou, se ele não existe, declara "nenhuma referência" (instalação limpa em testes) — nunca cai nos outros lugares.
  if (ambiente['AUREON_REFERENCIAS_LOCAIS']) {
    const definido = path.resolve(ambiente['AUREON_REFERENCIAS_LOCAIS'])
    return existsSync(definido) ? definido : null
  }
  const candidatos: string[] = []
  if (userDataDir) candidatos.push(path.join(userDataDir, NOME_ARQUIVO_CONFIG))
  // Testes que simulam uma instalação nova desligam a pasta do projeto: o perfil descartável não herda a configuração privada de desenvolvimento.
  if (ambiente['AUREON_SEM_CONFIG_PROJETO'] !== 'true') candidatos.push(path.join(raizProjeto, NOME_CONFIG_LOCAL))
  return candidatos.find((c) => existsSync(c)) ?? null
}

const ehTexto = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const entradasRegra = (v: unknown): EntradaRegra[] =>
  Array.isArray(v) ? v.filter((e): e is EntradaRegra => typeof e === 'object' && e !== null && ehTexto((e as EntradaRegra).palavraChave) && ehTexto((e as EntradaRegra).categoria) && ehTexto((e as EntradaRegra).subcategoria)) : []
const entradasTaxonomia = (v: unknown): EntradaTaxonomia[] =>
  Array.isArray(v) ? v.filter((e): e is EntradaTaxonomia => typeof e === 'object' && e !== null && ehTexto((e as EntradaTaxonomia).categoria) && ehTexto((e as EntradaTaxonomia).subcategoria)) : []

const equivalencias = (v: unknown): Array<{ de: EntradaTaxonomia; para: EntradaTaxonomia }> =>
  Array.isArray(v)
    ? v.flatMap((e) => {
        const de = entradasTaxonomia([(e as { de?: unknown })?.de])
        const para = entradasTaxonomia([(e as { para?: unknown })?.para])
        return de.length === 1 && para.length === 1 ? [{ de: de[0]!, para: para[0]! }] : []
      })
    : []

/** Contrapartes aprovadas: `nomes` (formas do mesmo nome), `sentido` opcional e o destino. Entrada malformada é descartada, nunca adivinhada. */
const valorExato = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)
const contrapartes = (v: unknown): Array<{ nomes: string[]; sentido: 'entrada' | 'saida' | null; categoria: string; subcategoria: string; valorCentavos: number | null }> =>
  Array.isArray(v)
    ? v.flatMap((e) => {
        const o = (e ?? {}) as { nomes?: unknown; sentido?: unknown; categoria?: unknown; subcategoria?: unknown; valorCentavos?: unknown }
        const nomes = Array.isArray(o.nomes) ? o.nomes.filter(ehTexto) : []
        const sentido = o.sentido === 'entrada' || o.sentido === 'saida' ? o.sentido : null
        return nomes.length > 0 && ehTexto(o.categoria) && ehTexto(o.subcategoria) ? [{ nomes, sentido, categoria: o.categoria, subcategoria: o.subcategoria, valorCentavos: valorExato(o.valorCentavos) }] : []
      })
    : []

/** Decisões de comerciante/texto aprovadas: `chaves`, `sentido` opcional, destino, `natureza` opcional (PagamentoFatura ou AporteInvestimento) e valor exato opcional. Malformada é descartada. */
type DecisaoCarregada = { chaves: string[]; sentido: 'entrada' | 'saida' | null; categoria: string; subcategoria: string; natureza: NaturezaAprovavel | null; valorCentavos: number | null; origens?: string[] }
const decisoes = (v: unknown): DecisaoCarregada[] =>
  Array.isArray(v)
    ? v.flatMap((e): DecisaoCarregada[] => {
        const o = (e ?? {}) as { chaves?: unknown; sentido?: unknown; categoria?: unknown; subcategoria?: unknown; natureza?: unknown; valorCentavos?: unknown; origens?: unknown }
        const chaves = Array.isArray(o.chaves) ? o.chaves.filter(ehTexto) : []
        const sentido = o.sentido === 'entrada' || o.sentido === 'saida' ? o.sentido : null
        const natureza = (NATUREZAS_APROVAVEIS as readonly unknown[]).includes(o.natureza) ? (o.natureza as NaturezaAprovavel) : null
        const valorCentavos = valorExato(o.valorCentavos)
        // escopo por emissor: lista presente mas sem nenhuma origem válida = decisão malformada (nunca vira "todas as origens" por engano)
        if (o.origens !== undefined && o.origens !== null && !(Array.isArray(o.origens) && o.origens.some(ehTexto))) return []
        const origens = Array.isArray(o.origens) ? { origens: o.origens.filter(ehTexto).map((x) => x.trim()) } : {}
        // Transferência entre contas próprias é decisão só de natureza: não tem categoria e exige direção E valor exatos (nunca "toda movimentação deste nome"). Sem os dois, é descartada.
        if (natureza === 'TransferenciaInterna') {
          return chaves.length > 0 && sentido !== null && valorCentavos !== null && valorCentavos > 0
            ? [{ chaves, sentido, categoria: ALVO_NATUREZA_SEM_DESTINO.categoria, subcategoria: ALVO_NATUREZA_SEM_DESTINO.subcategoria, natureza, valorCentavos }]
            : []
        }
        return chaves.length > 0 && ehTexto(o.categoria) && ehTexto(o.subcategoria)
          ? [{ chaves, sentido, categoria: o.categoria, subcategoria: o.subcategoria, natureza, valorCentavos, ...origens }]
          : []
      })
    : []

/** Decisões por COMPRA. Qualquer campo ausente ou fora do formato descarta a entrada (nunca completa o que falta). */
const BANCOS_COMPRA = ['c6', 'santander', 'itau'] as const
const decisoesPorCompra = (v: unknown): DecisaoPorCompraConfig[] =>
  Array.isArray(v)
    ? v.flatMap((e): DecisaoPorCompraConfig[] => {
        const o = (e ?? {}) as Record<string, unknown>
        const banco = (BANCOS_COMPRA as readonly unknown[]).includes(o['banco']) ? (o['banco'] as DecisaoPorCompraConfig['banco']) : null
        const p = o['parcela'] as { atual?: unknown; total?: unknown } | null | undefined
        const parcela = p === null ? null : p !== undefined && Number.isInteger(p.atual) && Number.isInteger(p.total) && (p.atual as number) >= 1 && (p.atual as number) <= (p.total as number) && (p.total as number) >= 2 ? { atual: p.atual as number, total: p.total as number } : undefined
        const centavos = o['centavos']
        const dataCompra = typeof o['dataCompra'] === 'string' && /^\d{2}\/\d{2}$/.test(o['dataCompra']) ? o['dataCompra'] : null
        if (banco === null || parcela === undefined || !ehTexto(o['descricao']) || typeof centavos !== 'number' || !Number.isInteger(centavos) || centavos === 0 || dataCompra === null || !ehTexto(o['categoria']) || !ehTexto(o['subcategoria'])) return []
        return [{ banco, descricao: o['descricao'], parcela, centavos, dataCompra, categoria: o['categoria'], subcategoria: o['subcategoria'], estenderParcelas: o['estenderParcelas'] === true }]
      })
    : []

/** Regras aprendidas exportadas: identidade completa (origem, sentido, modo, chave) e destino; malformada é descartada. */
const regrasAprendidasExportadas = (v: unknown): RegraAprendidaExportadaConfig[] =>
  Array.isArray(v)
    ? v.flatMap((e): RegraAprendidaExportadaConfig[] => {
        const o = (e ?? {}) as Record<string, unknown>
        const sentido = o['sentido'] === 'entrada' || o['sentido'] === 'saida' ? o['sentido'] : null
        const modo = o['modo'] === 'exata' || o['modo'] === 'modelo' ? o['modo'] : null
        const tipoEconomico = o['tipoEconomico'] === 'Despesa' || o['tipoEconomico'] === 'Receita' ? o['tipoEconomico'] : null
        if (!ehTexto(o['origemTipo']) || sentido === null || modo === null || !ehTexto(o['chave']) || !ehTexto(o['categoria']) || !ehTexto(o['subcategoria'])) return []
        return [{ origemTipo: o['origemTipo'], sentido, modo, chave: o['chave'], categoria: o['categoria'], subcategoria: o['subcategoria'], tipoEconomico }]
      })
    : []

/** Classificações patrimoniais aprovadas por ativo (rótulo da fila "Ativos sem classificação" → par da taxonomia). Entrada malformada é descartada, nunca adivinhada. */
const classificacoesPatrimoniais = (v: unknown): Array<{ ativo: string; categoria: string; subcategoria: string }> =>
  Array.isArray(v)
    ? v.flatMap((e) => {
        const o = (e ?? {}) as { ativo?: unknown; categoria?: unknown; subcategoria?: unknown }
        return ehTexto(o.ativo) && ehTexto(o.categoria) && ehTexto(o.subcategoria) ? [{ ativo: o.ativo, categoria: o.categoria, subcategoria: o.subcategoria }] : []
      })
    : []

/** Apresentação de PIX/TED sem finalidade conhecida: destino dos enviados e dos recebidos. Ausente/malformada = nenhuma apresentação. */
const apresentacao = (v: unknown): { enviados: EntradaTaxonomia | null; recebidos: EntradaTaxonomia | null; boletos: EntradaTaxonomia | null } | null => {
  const o = (v ?? null) as { enviados?: unknown; recebidos?: unknown; boletos?: unknown } | null
  if (o === null || typeof o !== 'object') return null
  const par = (x: unknown) => entradasTaxonomia([x])[0] ?? null
  const enviados = par(o.enviados)
  const recebidos = par(o.recebidos)
  const boletos = par(o.boletos)
  return enviados === null && recebidos === null && boletos === null ? null : { enviados, recebidos, boletos }
}

/** O complemento a partir de um objeto já lido (ex.: decisões exportadas pelo aplicativo, M4), com a mesma validação da configuração local. */
export function complementoReferenciaDeObjeto(bruto: Record<string, unknown>): ComplementoReferenciaLocal {
  return complementoDe(bruto)
}

/** Lê e valida a configuração local; `null` quando não há (caso normal). Formato inválido é erro explícito e devolve `null`. */
function complementoDe(bruto: Record<string, unknown>): ComplementoReferenciaLocal {
  return {
    regras: entradasRegra(bruto['regrasComplementares']),
    extensoesTaxonomia: entradasTaxonomia(bruto['extensoesTaxonomia']),
    mapeamentoCategoriaEmissor: entradasRegra(bruto['mapeamentoCategoriaEmissor']),
    equivalenciasAprovadas: equivalencias(bruto['equivalenciasAprovadas']),
    contrapartesAprovadas: contrapartes(bruto['contrapartesAprovadas']),
    decisoesAprovadas: decisoes(bruto['decisoesAprovadas']),
    decisoesPorCompra: decisoesPorCompra(bruto['decisoesPorCompra']),
    regrasAprendidasExportadas: regrasAprendidasExportadas(bruto['regrasAprendidasExportadas']),
    apresentacaoPixTed: apresentacao(bruto['apresentacaoPixTed']),
    classificacoesPatrimoniaisAprovadas: classificacoesPatrimoniais(bruto['classificacoesPatrimoniaisAprovadas'])
  }
}

/**
 * Só o COMPLEMENTO (regras adicionais, extensões de taxonomia, mapeamento do emissor) da configuração local — sem exigir o arquivo de referências.
 * É o que a importação da planilha PELA INTERFACE aplica junto com a planilha (o mesmo conhecimento que a carga local aplica); vazio quando não há
 * configuração (o caso normal de uma instalação). Formato inválido é erro explícito e devolve vazio.
 */
export function lerComplementoReferenciaLocal(raizProjeto: string, ambiente: NodeJS.ProcessEnv = process.env, userDataDir?: string): ComplementoReferenciaLocal {
  const caminho = caminhoConfiguracaoReferenciasLocais(raizProjeto, ambiente, userDataDir)
  if (caminho === null) return SEM_COMPLEMENTO_REFERENCIA
  try {
    return complementoDe(JSON.parse(readFileSync(caminho, 'utf8')) as Record<string, unknown>)
  } catch (error) {
    console.error('[aureon][referencias] configuração local de referências inválida:', (error as Error).message)
    return SEM_COMPLEMENTO_REFERENCIA
  }
}

export function lerConfiguracaoReferenciasLocais(raizProjeto: string, ambiente: NodeJS.ProcessEnv = process.env, userDataDir?: string): ConfiguracaoReferenciasLocais | null {
  const caminho = caminhoConfiguracaoReferenciasLocais(raizProjeto, ambiente, userDataDir)
  if (caminho === null) return null
  try {
    const bruto = JSON.parse(readFileSync(caminho, 'utf8')) as Record<string, unknown>
    const pasta = path.dirname(caminho)
    // Arquivo só com o complemento (guardado pela interface) é válido: não traz planilha, então não há o que carregar daqui.
    if (!ehTexto(bruto['arquivoReferencias'])) return null
    return {
      arquivoReferencias: path.resolve(pasta, bruto['arquivoReferencias']),
      planilhaDespesas: ehTexto(bruto['planilhaDespesas']) ? bruto['planilhaDespesas'] : '',
      planilhaInvestimentos: ehTexto(bruto['planilhaInvestimentos']) ? bruto['planilhaInvestimentos'] : '',
      complemento: complementoDe(bruto)
    }
  } catch (error) {
    console.error('[aureon][referencias] configuração local de referências inválida:', (error as Error).message)
    return null
  }
}

/**
 * `permitida` vem de `referenciasExternasPermitidas` (politica-referencias-externas.ts): no aplicativo distribuído é sempre `false` e NENHUM arquivo,
 * variável ou pasta é consultado — a única fonte inicial de conhecimento aprovado é o pacote da base (v9).
 */
export async function carregarReferenciasAprovadas(db: Kysely<Database>, raizProjeto: string, userDataDir: string | undefined, permitida: boolean): Promise<void> {
  if (!permitida) {
    console.warn('[aureon][referencias] referências externas desativadas neste aplicativo — o conhecimento aprovado vem só do pacote da base de conhecimento.')
    return
  }
  const config = lerConfiguracaoReferenciasLocais(raizProjeto, process.env, userDataDir)
  if (config === null) {
    // Ausência é explícita, nunca silenciosa — e normal: o app segue com a taxonomia padrão e o aprendizado, sem regra de referência.
    console.warn('[aureon][referencias] nenhuma referência local configurada — seguindo com a taxonomia padrão (sem regras de referência).')
    return
  }
  const zipPath = config.arquivoReferencias
  if (!existsSync(zipPath)) {
    console.warn('[aureon][referencias] arquivo de referências da configuração local ausente — taxonomia/regras não carregadas nesta sessão.')
    return
  }

  let zip: AdmZip
  try {
    zip = new AdmZip(readFileSync(zipPath))
  } catch (error) {
    console.error('[aureon][referencias] falha ao ler referências privadas locais:', error)
    return
  }

  const entryDespesas = config.planilhaDespesas ? zip.getEntry(config.planilhaDespesas) : null
  if (!entryDespesas) {
    console.warn('[aureon][referencias] planilha de Despesas não configurada/encontrada na referência local — taxonomia/regras de Despesas não carregadas.')
  } else {
    try {
      const bytesPlanilha = new Uint8Array(entryDespesas.getData())
      // Histórico já classificado pelo usuário (aba Extrato) entra no MESMO pool de reconciliação
      // que TabRegras — mesma chamada a `reconciliarRegras` dentro de `importarRegras`, sem código
      // novo de votação: chave (descrição) com alvo inconsistente entre linhas do histórico, ou
      // divergente de TabRegras, cai em `keyword_conflitante` automaticamente (nunca escolhida por
      // maioria silenciosa).
      // Extensão de taxonomia aprovada por decisão de produto (ex.: Consórcio, ausente do Plano de
      // Contas real do usuário) mesclada ANTES de importar — nunca separada da checagem normal, para
      // que uma regra que aponte para ela seja validada exatamente como qualquer par real do usuário.
      // Regras específicas do usuário (conhecimento do usuário) entram no MESMO
      // pool de reconciliação — nunca bypassa a checagem contra a taxonomia real recém-lida.
      // Contrapartes sensíveis (correção pós-demo — "uber"/"carrefour"/etc. não podem virar
      // `contraparte_divergente` só por coincidência textual com o histórico) vêm de armazenamento
      // local seguro (`caminhoContrapartesSensiveisDev`/`lerContrapartesSensiveisDev`, nunca hardcoded
      // em código versionável) — ausência de configuração local é o caso normal e devolve lista vazia.
      const caminhoContrapartesSensiveis = caminhoContrapartesSensiveisDev()
      const contrapartesSensiveis = caminhoContrapartesSensiveis ? lerContrapartesSensiveisDev(caminhoContrapartesSensiveis) : []
      // Mapeamento categoriaEmissor (pós-cobertura) — reconciliado contra a MESMA
      // taxonomia recém-lida (nunca a que já estava no banco antes desta chamada).
      const resultado = await importarReferenciaDespesas(db, bytesPlanilha, contrapartesSensiveis, config.complemento ?? SEM_COMPLEMENTO_REFERENCIA)
      console.warn(
        `[aureon][referencias] Despesas carregadas: ${resultado.taxonomia.totalNaTabela} categoria/subcategoria na taxonomia; ` +
          `regras (TabRegras + histórico classificado) — ${resultado.regras.ativas} ativas, ${resultado.regras.necessitamRevisao} necessitam revisão; ` +
          `mapeamento categoriaEmissor — ${resultado.mapeamentoEmissor.ativas} ativos, ${resultado.mapeamentoEmissor.necessitamRevisao} necessitam revisão.`
      )
    } catch (error) {
      console.error('[aureon][referencias] falha ao importar referências de Despesas:', error)
    }
  }

  // Fase 4 — taxonomia patrimonial: capacidade independente da de Despesas (F1-C, falha/ausência de
  // uma nunca invalida a outra). "Banco de Dados Investimentos.xlsx" serve só como fonte de
  // TAXONOMIA (Código Ativo/nome → Categoria/Subcategoria) — nunca de valor patrimonial
  //; nenhum valor desta
  // planilha é lido/persistido aqui.
  const entryInvestimentos = config.planilhaInvestimentos ? zip.getEntry(config.planilhaInvestimentos) : null
  if (!entryInvestimentos) {
    console.warn('[aureon][referencias] planilha de investimentos não configurada/encontrada na referência local — mapeamento patrimonial de referência não carregado.')
    return
  }
  try {
    const bytesInvestimentos = new Uint8Array(entryInvestimentos.getData())
    const resultado = await importarReferenciaInvestimentos(db, bytesInvestimentos)
    console.warn(
      `[aureon][referencias] taxonomia patrimonial carregada: ${resultado.taxonomia.totalNaTabela} categoria/subcategoria; ` +
        `mapeamento Código Ativo/nome — ${resultado.mapeamentos.ativas} ativos, ${resultado.mapeamentos.necessitamRevisao} necessitam revisão.`
    )
  } catch (error) {
    console.error('[aureon][referencias] falha ao importar taxonomia patrimonial:', error)
  }
}
