/**
 * Ferramenta do PUBLICADOR da base de conhecimento do usuário. Executada por `scripts/base-conhecimento.mjs`
 * (`npm run base-conhecimento -- <comando> ...`). Nunca imprime chave, conteúdo, nomes ou valores: só estados (criado/presente/válido) e contagens.
 * Nunca grava dentro do repositório. Sem ativação manual: a chave de conteúdo vai embarcada no instalador (`chave-embarcada`).
 *
 *   chaves           gera as chaves do publicador (DPAPI, fora do repo)
 *   gerar            --versao <n> --saida <pasta>  lê as planilhas de referência (config local) e grava aureon-base-v<n>.aureonpack
 *   verificar        --pacote <arquivo>            verifica assinatura, decifra com a chave local e confere o conteúdo
 *   exportar-decisoes --banco <arquivo> --saida <arquivo.json> exporta, de uma CÓPIA do banco, as decisões tomadas no aplicativo (regras "lembrar" ativas e
 *                    classificações manuais de compras) — passe o arquivo ao `gerar` com `--decisoes <arquivo.json>`
 *   derivar-cartoes  --base <pacote anterior> --regras <json> --versao <n> --saida <pasta>   (v9) pacote NOVO = conteúdo do anterior (verificado) + decisões de cartão; o anterior não é tocado
 *   exportar-publica --saida <pasta>               grava `chaves-publicas.json` (chave pública de assinatura — a que o aplicativo confia) ao lado do pacote
 *   chave-embarcada  --pacote <arquivo> --saida <pasta>   grava `chave-conteudo.aureonchave` (chave de conteúdo do pacote, para ir no instalador) depois
 *                    de conferir que ela abre o pacote com a assinatura do publicador. Nunca imprime a chave.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { complementoReferenciaDeObjeto, lerConfiguracaoReferenciasLocais } from '../app/application/carregar-referencias-aprovadas.js'
import { derivarPacoteComRegrasCartao, gerarPacoteBaseConhecimento, lerFontesBaseConhecimento, type DecisoesExportadas } from '../app/application/gerar-base-conhecimento.js'
import { exportarDecisoesDoAplicativo } from '../app/application/exportar-decisoes-base.js'
import { closeDatabase, openDatabase } from '../app/persistence/database.js'
import { abrirPacoteBase, EXTENSAO_PACOTE_BASE, gerarChaveCifraBase, gerarParAssinaturaBase } from '../app/secrets/pacote-base-conhecimento.js'
import { createHash } from 'node:crypto'
import { NOME_ARQUIVO_CHAVE_EMBARCADA, serializarChaveEmbarcada } from '../app/secrets/chave-base-embarcada.js'
import { NOME_ARQUIVO_CHAVES_PUBLICAS, serializarChavesPublicas } from '../app/secrets/chaves-publicas-base.js'
import {
  caminhosChavesBase,
  lerChaveCifraBase,
  lerChavePrivadaAssinaturaBase,
  lerChavePublicaAssinaturaBase,
  salvarChavesBase
} from '../app/secrets/chaves-base-conhecimento-dev.js'

const RAIZ = process.cwd()
const log = (...a: unknown[]) => console.log('[base-conhecimento]', ...a)

function falhar(mensagem: string): never {
  console.error('[base-conhecimento] erro:', mensagem)
  process.exit(1)
}

function argumentos(): { comando: string; opcoes: Record<string, string> } {
  const bruto = JSON.parse(process.env['AUREON_BASE_ARGS'] ?? '[]') as string[]
  const [comando = '', ...resto] = bruto
  const opcoes: Record<string, string> = {}
  for (let i = 0; i < resto.length; i++) {
    const a = resto[i]!
    if (!a.startsWith('--')) falhar(`argumento inesperado: ${a}`)
    const valor = resto[i + 1]
    if (valor === undefined || valor.startsWith('--')) falhar(`valor ausente para ${a}`)
    opcoes[a.slice(2)] = valor
    i++
  }
  return { comando, opcoes }
}

/** Nada desta ferramenta pode ser gravado dentro do repositório (dado pessoal e segredo nunca no Git). */
function foraDoRepositorio(alvo: string): string {
  const absoluto = path.resolve(alvo)
  const relativo = path.relative(RAIZ, absoluto)
  if (relativo === '' || (!relativo.startsWith('..') && !path.isAbsolute(relativo))) falhar('o destino precisa estar FORA do repositório')
  return absoluto
}

function exigir(opcoes: Record<string, string>, nome: string): string {
  const v = opcoes[nome]
  if (!v) falhar(`--${nome} é obrigatório`)
  return v
}

async function main(): Promise<void> {
  const { comando, opcoes } = argumentos()
  const caminhos = caminhosChavesBase()

  if (comando === 'chaves') {
    const cifra = gerarChaveCifraBase()
    const { privada, publica } = gerarParAssinaturaBase()
    salvarChavesBase(caminhos, { cifra, privada, publica })
    cifra.chave.fill(0)
    privada.privada.fill(0)
    log('chaves criadas: cifra=presente assinatura=presente (protegidas por DPAPI, fora do repositório)')
    return
  }

  if (comando === 'gerar') {
    const versao = Number(exigir(opcoes, 'versao'))
    if (!Number.isInteger(versao) || versao < 1) falhar('--versao precisa ser inteiro >= 1')
    const pasta = foraDoRepositorio(exigir(opcoes, 'saida'))
    const destino = path.join(pasta, `aureon-base-v${versao}${EXTENSAO_PACOTE_BASE}`)
    if (existsSync(destino)) falhar('já existe um pacote desta versão na pasta (nunca sobrescrito)')
    mkdirSync(pasta, { recursive: true })
    const config = lerConfiguracaoReferenciasLocais(RAIZ)
    if (config === null) falhar('configuração local de referências ausente (.aureon-local/referencias-locais.json ou AUREON_REFERENCIAS_LOCAIS)')
    // Decisões tomadas no aplicativo e exportadas por `exportar-decisoes` (arquivo fora do repositório) somam-se às da configuração local
    const arquivoDecisoes = opcoes['decisoes']
    if (arquivoDecisoes !== undefined && !existsSync(path.resolve(arquivoDecisoes))) falhar('arquivo de decisões exportadas não encontrado')
    const decisoesExportadas = arquivoDecisoes === undefined ? undefined : (JSON.parse(readFileSync(path.resolve(arquivoDecisoes), 'utf8')) as DecisoesExportadas)
    const fontes = await lerFontesBaseConhecimento(config, { incluirClassificacoesAprovadas: true, ...(decisoesExportadas ? { decisoesExportadas: validarDecisoesExportadas(decisoesExportadas) } : {}) })
    const chaveCifra = lerChaveCifraBase(caminhos)
    const chaveAssinatura = lerChavePrivadaAssinaturaBase(caminhos)
    const { pacote, resumo } = gerarPacoteBaseConhecimento({ fontes, versaoBase: versao, chaveCifra, chaveAssinatura })
    chaveCifra.chave.fill(0)
    chaveAssinatura.privada.fill(0)
    writeFileSync(destino, pacote, { flag: 'wx' })
    log(`pacote v${versao} gravado (${pacote.length} bytes)`)
    log('resumo:', JSON.stringify(resumo))
    // Uma decisão exportada ou aprovada que ficou sem destino nunca some em silêncio — o pacote foi gravado, mas o publicador PRECISA olhar antes de distribuir.
    if ((resumo.despesas.descartadasExportadas ?? 0) > 0) falhar(`${resumo.despesas.descartadasExportadas} decisão(ões) exportada(s)/aprovada(s) ficaram sem destino válido e NÃO entraram no pacote (apague o arquivo gerado, corrija e gere de novo)`)
    return
  }

  if (comando === 'verificar') {
    const arquivo = path.resolve(exigir(opcoes, 'pacote'))
    if (!existsSync(arquivo)) falhar('pacote não encontrado')
    const chaveCifra = lerChaveCifraBase(caminhos)
    const aberto = abrirPacoteBase(new Uint8Array(readFileSync(arquivo)), { chavesPublicasConfiaveis: [lerChavePublicaAssinaturaBase(caminhos)], chaveCifra })
    chaveCifra.chave.fill(0)
    const c = aberto.conteudo
    log(`assinatura=válida cifra=autenticada integridade=ok versaoBase=${aberto.cabecalho.versaoBase} esquema=${c.esquema}`)
    log(`despesas: taxonomia=${c.despesas.taxonomia.length} regras=${c.despesas.regras.length} emissor=${c.despesas.mapeamentoEmissor.length} compras=${c.despesas.compras?.length ?? 0} aprendidas=${c.despesas.aprendidas?.length ?? 0} | patrimonio: taxonomia=${c.patrimonio.taxonomia.length} catalogo=${c.patrimonio.catalogo.length} | equivalencias=${c.equivalencias.length} conflitos=${c.conflitos.length}`)
    return
  }

  if (comando === 'exportar-decisoes') {
    // Lê uma CÓPIA do banco (o original nunca é aberto: abrir aplica migrations). O resultado tem texto e valor: só fora do repositório.
    const origem = path.resolve(exigir(opcoes, 'banco'))
    if (!existsSync(origem)) falhar('banco não encontrado')
    const destino = foraDoRepositorio(exigir(opcoes, 'saida'))
    if (existsSync(destino)) falhar('o arquivo de saída já existe (nunca sobrescrito)')
    const pastaTemp = mkdtempSync(path.join(tmpdir(), 'aureon-exportar-'))
    const copia = path.join(pastaTemp, 'copia.db')
    copyFileSync(origem, copia)
    const aberto = openDatabase(copia)
    try {
      const { decisoes, contagem } = await exportarDecisoesDoAplicativo(aberto.db)
      writeFileSync(destino, JSON.stringify(decisoes, null, 2) + '\n', { flag: 'wx' })
      log(`decisões exportadas: aprendidas=${contagem.aprendidas} compras=${contagem.compras} manuaisForaDeFatura=${contagem.manuaisForaDeFatura} manuaisSemIdentidade=${contagem.manuaisSemIdentidade} categoriasUsuario=${contagem.categoriasUsuario} categoriasPatrimonio=${contagem.categoriasUsuarioPatrimonio} renomeacoes=${contagem.aliases}`)
    } finally {
      await closeDatabase(aberto)
      rmSync(pastaTemp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
    return
  }

  if (comando === 'derivar-cartoes') {
    const versao = Number(exigir(opcoes, 'versao'))
    if (!Number.isInteger(versao) || versao < 2) falhar('--versao precisa ser inteiro >= 2')
    const origem = path.resolve(exigir(opcoes, 'base'))
    const arquivoRegras = path.resolve(exigir(opcoes, 'regras'))
    if (!existsSync(origem) || !existsSync(arquivoRegras)) falhar('pacote de origem ou arquivo de regras não encontrado')
    foraDoRepositorio(arquivoRegras) // as regras trazem os finais reais dos cartões: nunca dentro do repositório
    const pasta = foraDoRepositorio(exigir(opcoes, 'saida'))
    const destino = path.join(pasta, `aureon-base-v${versao}${EXTENSAO_PACOTE_BASE}`)
    if (existsSync(destino)) falhar('já existe um pacote desta versão na pasta (nunca sobrescrito)')
    mkdirSync(pasta, { recursive: true })
    const chaveCifra = lerChaveCifraBase(caminhos)
    const chaveAssinatura = lerChavePrivadaAssinaturaBase(caminhos)
    const { pacote, cartoes } = derivarPacoteComRegrasCartao({
      pacoteOrigem: new Uint8Array(readFileSync(origem)),
      regrasCartao: JSON.parse(readFileSync(arquivoRegras, 'utf8')) as never,
      versaoBase: versao,
      chaveCifra,
      chaveAssinatura,
      chavesPublicasConfiaveis: [lerChavePublicaAssinaturaBase(caminhos)]
    })
    chaveCifra.chave.fill(0)
    chaveAssinatura.privada.fill(0)
    writeFileSync(destino, pacote, { flag: 'wx' })
    log(`pacote v${versao} derivado de pacote verificado (${pacote.length} bytes; regrasCartao=${cartoes})`)
    return
  }

  if (comando === 'exportar-publica') {
    const pasta = foraDoRepositorio(exigir(opcoes, 'saida'))
    const destino = path.join(pasta, NOME_ARQUIVO_CHAVES_PUBLICAS)
    if (existsSync(destino)) falhar('já existe um arquivo de chaves públicas na pasta (nunca sobrescrito)')
    mkdirSync(pasta, { recursive: true })
    writeFileSync(destino, serializarChavesPublicas([lerChavePublicaAssinaturaBase(caminhos)]), { flag: 'wx' })
    log('chave pública de assinatura gravada (pública por natureza; viaja com o instalador privado, ao lado do pacote)')
    return
  }

  if (comando === 'chave-embarcada') {
    const arquivoPacote = path.resolve(exigir(opcoes, 'pacote'))
    if (!existsSync(arquivoPacote)) falhar('pacote não encontrado')
    const pasta = foraDoRepositorio(exigir(opcoes, 'saida'))
    const destino = path.join(pasta, NOME_ARQUIVO_CHAVE_EMBARCADA)
    if (existsSync(destino)) falhar('já existe uma chave embarcada na pasta (nunca sobrescrita)')
    const bytesPacote = new Uint8Array(readFileSync(arquivoPacote))
    const chaveCifra = lerChaveCifraBase(caminhos)
    let texto: string
    try {
      // a chave precisa abrir o pacote com a assinatura do publicador: o instalador leva exatamente a chave que o pacote exige
      const aberto = abrirPacoteBase(bytesPacote, { chavesPublicasConfiaveis: [lerChavePublicaAssinaturaBase(caminhos)], chaveCifra })
      texto = serializarChaveEmbarcada(chaveCifra)
      log(`a chave abre o pacote v${aberto.cabecalho.versaoBase} (sha256 do pacote ${createHash('sha256').update(bytesPacote).digest('hex')})`)
    } finally {
      chaveCifra.chave.fill(0)
    }
    mkdirSync(pasta, { recursive: true })
    writeFileSync(destino, texto, { flag: 'wx' })
    log('chave de conteúdo gravada para o instalador (não impressa); coloque-a na pasta de recursos do build privado, ao lado do pacote')
    return
  }

  falhar('comando desconhecido (chaves | gerar | verificar | exportar-decisoes | derivar-cartoes | exportar-publica | chave-embarcada)')
}

/** O arquivo exportado passa pela MESMA validação da configuração local (entrada malformada é descartada, nunca completada). */
function validarDecisoesExportadas(bruto: DecisoesExportadas): DecisoesExportadas {
  const c = complementoReferenciaDeObjeto({ decisoesPorCompra: bruto.decisoesPorCompra ?? [], regrasAprendidasExportadas: bruto.regrasAprendidasExportadas ?? [] })
  const par = (p: unknown) => (p !== null && typeof p === 'object' && typeof (p as { categoria?: unknown }).categoria === 'string' && typeof (p as { subcategoria?: unknown }).subcategoria === 'string' && (p as { categoria: string }).categoria.trim() !== '' && (p as { subcategoria: string }).subcategoria.trim() !== '' ? { categoria: (p as { categoria: string }).categoria.trim(), subcategoria: (p as { subcategoria: string }).subcategoria.trim() } : null)
  const pares = (xs: unknown) => (Array.isArray(xs) ? xs.map(par).filter((p): p is { categoria: string; subcategoria: string } => p !== null) : [])
  const aliases = Array.isArray(bruto.aliasesCategoria)
    ? bruto.aliasesCategoria.flatMap((a) => {
        const de = par((a as { de?: unknown })?.de)
        const para = par((a as { para?: unknown })?.para)
        return de !== null && para !== null ? [{ de, para }] : []
      })
    : []
  return {
    decisoesPorCompra: c.decisoesPorCompra ?? [],
    regrasAprendidasExportadas: c.regrasAprendidasExportadas ?? [],
    categoriasUsuario: pares(bruto.categoriasUsuario),
    categoriasUsuarioPatrimonio: pares(bruto.categoriasUsuarioPatrimonio),
    aliasesCategoria: aliases
  }
}

main().catch((e: unknown) => {
  // Só o código do erro (os erros desta cadeia nunca carregam conteúdo, chave ou caminho de segredo).
  const codigo = e !== null && typeof e === 'object' && 'codigo' in e ? String((e as { codigo: unknown }).codigo) : (e as Error)?.name ?? 'erro'
  falhar(codigo)
})
