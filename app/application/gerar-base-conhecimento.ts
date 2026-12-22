import { existsSync, readFileSync } from 'node:fs'
import AdmZip from 'adm-zip'
import { extrairHistoricoComApoio, extrairImpressoesCompraHistorico, extrairPlanoDeContas, extrairTabRegras } from '../ingestion/taxonomia-cliente/extrair.js'
import { comercianteCanonico, impressaoLinha, impressaoPlano } from '../domain/impressao-compra.js'
import type { AliasCategoriaBase, ImpressaoCompraFonte, ParCategoria } from '../domain/base-conhecimento.js'
import type { DecisaoPorCompraConfig, RegraAprendidaExportadaConfig } from './importar-referencia-despesas.js'
import { extrairMapeamentoAtivos, extrairTaxonomiaPatrimonial } from '../ingestion/taxonomia-investimentos/extrair.js'
import { montarBaseConhecimento, REVISOES_COMPROVADAS, type FontesBaseConhecimento, type ResumoBaseConhecimento } from '../domain/base-conhecimento.js'
import { abrirPacoteBase, selarPacoteBase, type ChaveCifraBase, type ChavePrivadaAssinaturaBase, type ChavePublicaAssinaturaBase } from '../secrets/pacote-base-conhecimento.js'
import { decisoesDeCartaoValidas, type DecisaoDeCartao } from '../domain/regra-cartao.js'
import { validarConteudoBase } from '../domain/base-conhecimento.js'
import type { ConfiguracaoReferenciasLocais } from './carregar-referencias-aprovadas.js'

/**
 * Gerador da base de conhecimento inicial do usuário. Ferramenta do PUBLICADOR (fora do aplicativo do usuário): lê as duas planilhas
 * históricas de referência — nunca exigidas do usuário — e produz o pacote privado cifrado e assinado. Só leitura das planilhas; nenhum
 * banco é aberto; nada é gravado aqui (quem chama decide onde, sempre fora do repositório).
 */

export class FonteBaseIndisponivelError extends Error {
  constructor(readonly codigo: 'arquivo-ausente' | 'planilha-ausente') {
    super(codigo)
    this.name = 'FonteBaseIndisponivelError'
  }
}

function lerEntrada(arquivo: string, entrada: string): Uint8Array {
  if (!existsSync(arquivo)) throw new FonteBaseIndisponivelError('arquivo-ausente')
  if (entrada === '') return new Uint8Array(readFileSync(arquivo))
  const item = new AdmZip(arquivo).getEntry(entrada)
  if (!item) throw new FonteBaseIndisponivelError('planilha-ausente')
  return new Uint8Array(item.getData())
}

/**
 * Decisões aprovadas uma a uma → impressões opacas (`linha`; e `plano` quando a decisão vale para as demais parcelas). O texto passa pela MESMA canonização que o
 * aplicativo usa na linha importada (`comercianteCanonico`); valor e data só entram no hash.
 */
export function impressoesDeDecisoesPorCompra(decisoes: readonly DecisaoPorCompraConfig[]): ImpressaoCompraFonte[] {
  return decisoes.flatMap((d) => {
    const { compacto } = comercianteCanonico(d.banco, d.descricao)
    if (compacto === '') return []
    const linha: ImpressaoCompraFonte = { impressao: impressaoLinha({ banco: d.banco, compacto, parcela: d.parcela, centavos: d.centavos, dataCompra: d.dataCompra }), tipo: 'linha', categoria: d.categoria, subcategoria: d.subcategoria }
    const plano: ImpressaoCompraFonte[] = d.estenderParcelas === true && d.parcela !== null ? [{ impressao: impressaoPlano({ banco: d.banco, compacto, dataCompra: d.dataCompra, total: d.parcela.total }), tipo: 'plano', categoria: d.categoria, subcategoria: d.subcategoria }] : []
    return [linha, ...plano]
  })
}

/** Decisões tomadas no aplicativo e exportadas (M4, `exportar-decisoes`): somam-se às da configuração local na geração do pacote. */
export interface DecisoesExportadas {
  decisoesPorCompra?: readonly DecisaoPorCompraConfig[]
  regrasAprendidasExportadas?: readonly RegraAprendidaExportadaConfig[]
  /** Categorias que o usuário criou (Despesas e Patrimônio) e renomeações que ele fez — viajam junto para a instalação limpa reaplicar tudo. */
  categoriasUsuario?: readonly ParCategoria[]
  categoriasUsuarioPatrimonio?: readonly ParCategoria[]
  aliasesCategoria?: readonly AliasCategoriaBase[]
}

/**
 * Soma as decisões exportadas do aplicativo às fontes de despesas (as da configuração local ficam). Puro: é o MESMO caminho do publicador (CLI) e dos testes de
 * ponta a ponta do M4. Nada aqui lê planilha nem banco.
 */
export function aplicarDecisoesExportadas(despesas: FontesBaseConhecimento['despesas'], exportadas: DecisoesExportadas = {}): FontesBaseConhecimento['despesas'] {
  const aprendidas = (exportadas.regrasAprendidasExportadas ?? []).map((a) => ({ origemTipo: a.origemTipo, sentido: a.sentido, modo: a.modo, chave: a.chave, alvo: { categoria: a.categoria, subcategoria: a.subcategoria }, tipoEconomico: a.tipoEconomico }))
  return {
    ...despesas,
    comprasAprovadas: [...(despesas.comprasAprovadas ?? []), ...impressoesDeDecisoesPorCompra(exportadas.decisoesPorCompra ?? [])],
    aprendidasExportadas: [...(despesas.aprendidasExportadas ?? []), ...aprendidas],
    aliases: [...(despesas.aliases ?? []), ...(exportadas.aliasesCategoria ?? [])],
    categoriasUsuario: [...(despesas.categoriasUsuario ?? []), ...(exportadas.categoriasUsuario ?? [])]
  }
}

/** Lê as fontes a partir da configuração local de referências já usada pelo projeto (`.aureon-local/referencias-locais.json`). */
export async function lerFontesBaseConhecimento(config: ConfiguracaoReferenciasLocais, opcoes: { incluirClassificacoesAprovadas?: boolean; decisoesExportadas?: DecisoesExportadas } = {}): Promise<FontesBaseConhecimento> {
  if (config.planilhaDespesas === '' || config.planilhaInvestimentos === '') throw new FonteBaseIndisponivelError('planilha-ausente')
  const despesas = lerEntrada(config.arquivoReferencias, config.planilhaDespesas)
  const investimentos = lerEntrada(config.arquivoReferencias, config.planilhaInvestimentos)
  const [planoDeContas, tabRegras, historico, taxonomia, mapeamentoAtivos, comprasHistorico] = await Promise.all([
    extrairPlanoDeContas(despesas),
    extrairTabRegras(despesas),
    extrairHistoricoComApoio(despesas),
    extrairTaxonomiaPatrimonial(investimentos),
    extrairMapeamentoAtivos(investimentos),
    extrairImpressoesCompraHistorico(despesas)
  ])
  const baseDespesas: FontesBaseConhecimento['despesas'] = {
      planoDeContas,
      tabRegras,
      historico,
      regrasComplementares: config.complemento.regras,
      extensoesTaxonomia: config.complemento.extensoesTaxonomia,
      mapeamentoCategoriaEmissor: config.complemento.mapeamentoCategoriaEmissor,
      equivalenciasAprovadas: config.complemento.equivalenciasAprovadas ?? [],
      contrapartesAprovadas: config.complemento.contrapartesAprovadas ?? [],
      decisoesAprovadas: config.complemento.decisoesAprovadas ?? [],
      apresentacaoPixTed: config.complemento.apresentacaoPixTed ?? null,
      comprasHistorico,
      comprasAprovadas: impressoesDeDecisoesPorCompra(config.complemento.decisoesPorCompra ?? []),
      aprendidasExportadas: (config.complemento.regrasAprendidasExportadas ?? []).map((a) => ({ origemTipo: a.origemTipo, sentido: a.sentido, modo: a.modo, chave: a.chave, alvo: { categoria: a.categoria, subcategoria: a.subcategoria }, tipoEconomico: a.tipoEconomico }))
    }
  return {
    despesas: aplicarDecisoesExportadas(baseDespesas, opcoes.decisoesExportadas),
    // Só quando pedido (o publicador do pacote): as classificações de ativos já aprovadas por uma pessoa entram no catálogo, e uma instalação limpa as aplica na importação,
    // sem planilha e sem a configuração local. Quem só mede a base (testes) lê as fontes sem elas.
    patrimonio: {
      taxonomia,
      mapeamentoAtivos: [
        ...mapeamentoAtivos,
        ...(opcoes.incluirClassificacoesAprovadas === true ? (config.complemento.classificacoesPatrimoniaisAprovadas ?? []) : []).map((a) => ({ palavraChave: a.ativo, categoria: a.categoria, subcategoria: a.subcategoria }))
      ],
      ...(opcoes.decisoesExportadas?.categoriasUsuarioPatrimonio ? { categoriasUsuario: opcoes.decisoesExportadas.categoriasUsuarioPatrimonio } : {})
    }
  }
}

export function gerarPacoteBaseConhecimento(args: {
  fontes: FontesBaseConhecimento
  versaoBase: number
  chaveCifra: ChaveCifraBase
  chaveAssinatura: ChavePrivadaAssinaturaBase
}): { pacote: Buffer; resumo: ResumoBaseConhecimento } {
  const { conteudo, resumo } = montarBaseConhecimento(args.fontes, { revisoesComprovadas: REVISOES_COMPROVADAS })
  const pacote = selarPacoteBase({ conteudo, versaoBase: args.versaoBase, chaveCifra: args.chaveCifra, chaveAssinatura: args.chaveAssinatura })
  return { pacote, resumo }
}


/**
 * v9: deriva um pacote NOVO a partir de um pacote anterior já aprovado (ex.: v8), preservando TODO o conhecimento dele byte a byte no conteúdo e acrescentando
 * apenas as decisões de cartão. O pacote de origem é aberto com a verificação completa (assinatura Ed25519 de chave confiável + AES-256-GCM); nada é regravado nele.
 * Mesmo mecanismo criptográfico do gerador (`selarPacoteBase`); nenhuma planilha é lida. Recusa regra inválida ou pacote de origem que já traga regras de cartão.
 */
export function derivarPacoteComRegrasCartao(args: {
  pacoteOrigem: Uint8Array
  regrasCartao: readonly DecisaoDeCartao[]
  versaoBase: number
  chaveCifra: ChaveCifraBase
  chaveAssinatura: ChavePrivadaAssinaturaBase
  chavesPublicasConfiaveis: readonly ChavePublicaAssinaturaBase[]
}): { pacote: Buffer; cartoes: number } {
  const validas = decisoesDeCartaoValidas(args.regrasCartao)
  if (validas.length === 0 || validas.length !== args.regrasCartao.length) throw new Error('regras-cartao-invalidas')
  const origem = abrirPacoteBase(args.pacoteOrigem, { chavesPublicasConfiaveis: args.chavesPublicasConfiaveis, chaveCifra: args.chaveCifra })
  if (args.versaoBase <= origem.cabecalho.versaoBase) throw new Error('versao-nao-maior')
  if ((origem.conteudo.despesas.regrasCartao ?? []).length > 0) throw new Error('origem-ja-tem-regras-cartao')
  const conteudo = { ...origem.conteudo, despesas: { ...origem.conteudo.despesas, regrasCartao: validas } }
  validarConteudoBase(conteudo)
  return { pacote: selarPacoteBase({ conteudo, versaoBase: args.versaoBase, chaveCifra: args.chaveCifra, chaveAssinatura: args.chaveAssinatura }), cartoes: validas.length }
}
