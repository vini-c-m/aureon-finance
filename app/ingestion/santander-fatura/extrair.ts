import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  BlocoDeCartaoSantander,
  EvidenciaDocumentoFaturaSantander,
  RegistroExtraidoFaturaSantander,
  ResultadoExtracaoFaturaSantander
} from '../../domain/registro-extraido.js'
import type { ItemTextoPdf, PaginaTextoPdf } from '../pdf-texto.js'
import { detectarFormatoSantanderFatura } from './detectar.js'
import { aplicarProvaDeCartao, chaveDeProvenancia, finalizarAtribuicaoDeCartao } from './prova-cartao.js'
import type { RegraCartao } from '../../domain/regra-cartao.js'
import {
  CampoInesperadoErrorSantanderFatura,
  FormatoNaoReconhecidoErrorSantanderFatura,
  normalizarTextoSantanderFatura,
  type ColunaSantanderFatura,
  type NaturezaLancamentoSantanderFatura
} from './estrutura.js'

interface LinhaColuna {
  indice: number
  /** Ordenada (pt, origem embaixo) do grupo de itens que formam a linha. */
  y: number
  itens: { x: number; texto: string }[]
  texto: string
}

type Secao = 'compras' | 'creditos' | 'parcelamentos' | 'despesas'

interface BlocoLeitura {
  /** Posições (em `registros`) das linhas do bloco. */
  indices: number[]
  somaCentavos: number
}
interface BlocoFechado extends BlocoLeitura {
  /** "VALOR TOTAL" impresso que fechou o bloco (módulo, em centavos); `null` quando a seção termina sem subtotal. */
  subtotalCentavos: number | null
}

const RE_DATA_DESCRICAO = /^[^\d]{0,3}(\d{2}\/\d{2})\s+(.+)$/
const RE_DATA_SEPARADOR_DEGRADADO_DESCRICAO = /^[^\d]{0,3}(\d{2})[^\d\s](\d{2})\s+(.+)$/
const RE_DATA_SEM_SEPARADOR_DESCRICAO = /^[^\d]{0,3}(\d{2})(\d{2})\s+(.+)$/
const RE_ICONE_FUNDIDO_DATA_DESCRICAO = /^\d(\d{2}\/\d{2})\s+(.+)$/
const RE_PARCELA = /^(\d{1,2})\/(\d{1,2})$/
const RE_DATA_COMPLETA = /\b(\d{2}\/\d{2}\/\d{4})\b/
const RE_COBERTURA = /esta fatura.{0,120}?(\d{2}\/\d{2}\/\d{2,4})\s+a\s+(\d{2}\/\d{2}\/\d{2,4})/i

function linhasDaColuna(pagina: PaginaTextoPdf, coluna: ColunaSantanderFatura): LinhaColuna[] {
  const corte = pagina.largura / 2
  const deslocamento = coluna === 'direita' ? corte : 0
  const itens = pagina.itens.filter((item) => (coluna === 'esquerda' ? item.x < corte : item.x >= corte))
  const porY = new Map<number, ItemTextoPdf[]>()
  for (const item of itens) {
    const y = Math.round(item.y)
    const grupo = porY.get(y)
    if (grupo) grupo.push(item)
    else porY.set(y, [item])
  }
  return [...porY.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([y, grupo], indice) => {
      const ordenados = [...grupo].sort((a, b) => a.x - b.x).map((item) => ({ x: item.x - deslocamento, texto: item.texto }))
      return { indice: indice + 1, y, itens: ordenados, texto: ordenados.map((item) => item.texto).join(' ').replace(/\s+/g, ' ').trim() }
    })
}

/** Ordenada (pt) de cada linha da coluna, por `indiceLinha` — a mesma numeração usada na proveniência dos registros. */
export function ordenadasDasLinhasSantander(pagina: PaginaTextoPdf, coluna: ColunaSantanderFatura): Map<number, number> {
  return new Map(linhasDaColuna(pagina, coluna).map((linha) => [linha.indice, linha.y]))
}

/**
 * Sinal da célula monetária. Hífen ASCII, sinal de menos Unicode (U+2212) e travessão/meia-risca (U+2013/U+2014) COLADO ao número são
 * sinais negativos. Travessão SEPARADO do número ("— 1.125,00") não prova sinal: na fatura real de fevereiro ele aparece como glifo de
 * moeda/marcador e contradiz o total de créditos declarado — o valor é lido em módulo e a linha é marcada `sinalAmbiguo` (nunca vira
 * crédito nem despesa por suposição; a reconciliação do documento nunca é "exata" com ela).
 */
function lerCelulaMonetaria(texto: string): { valor: number; sinalAmbiguo: boolean } | null {
  const digitos = texto.replace(/\D/g, '')
  if (digitos.length === 0) return null
  const centavos = Number(digitos)
  if (!Number.isSafeInteger(centavos)) return null
  const negativo = /[-−]/.test(texto) || /[–—]\d/.test(texto)
  const sinalAmbiguo = !negativo && /[–—]/.test(texto)
  return { valor: (negativo ? -centavos : centavos) / 100, sinalAmbiguo }
}

function dinheiroDaCelula(texto: string): number | null {
  return lerCelulaMonetaria(texto)?.valor ?? null
}

/** Prefixo de ícone (contactless etc.) que a camada textual funde à data: um dígito opcional, parênteses/sinais e travessão. */
const RE_PREFIXO_ICONE = /^(?:\d?[\s)\]%@&*–—−-]{1,6})?(?=\d{2}\/\d{2}\s)/

function extrairDataDescricao(textoBruto: string): { dataOriginal: string; descricaoOriginal: string } | null {
  const texto = textoBruto.replace(RE_PREFIXO_ICONE, '')
  const direta = RE_DATA_DESCRICAO.exec(texto)
  if (direta) return { dataOriginal: direta[1]!, descricaoOriginal: direta[2]!.trim() }
  const separadorDegradado = RE_DATA_SEPARADOR_DEGRADADO_DESCRICAO.exec(texto)
  if (separadorDegradado) {
    const dia = Number(separadorDegradado[1])
    const mes = Number(separadorDegradado[2])
    if (dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12) {
      return { dataOriginal: `${separadorDegradado[1]}/${separadorDegradado[2]}`, descricaoOriginal: separadorDegradado[3]!.trim() }
    }
  }
  const iconeFundido = RE_ICONE_FUNDIDO_DATA_DESCRICAO.exec(texto)
  if (iconeFundido) {
    const [dia, mes] = iconeFundido[1]!.split('/').map(Number)
    if (dia! >= 1 && dia! <= 31 && mes! >= 1 && mes! <= 12) {
      return { dataOriginal: iconeFundido[1]!, descricaoOriginal: iconeFundido[2]!.trim() }
    }
  }
  const degradada = RE_DATA_SEM_SEPARADOR_DESCRICAO.exec(texto)
  if (!degradada) return null
  const dia = Number(degradada[1])
  const mes = Number(degradada[2])
  if (dia < 1 || dia > 31 || mes < 1 || mes > 12) return null
  // A célula está sob a coluna documental "Data" e preserva os quatro
  // algarismos; apenas o glifo da barra se perdeu na camada textual.
  return { dataOriginal: `${degradada[1]}/${degradada[2]}`, descricaoOriginal: degradada[3]!.trim() }
}

function classificar(descricao: string, secao: Secao, valor: number): NaturezaLancamentoSantanderFatura {
  const chave = normalizarTextoSantanderFatura(descricao)
  if (chave === 'pagamento' || chave.includes('pagamento de fatura')) return 'pagamento'
  if (chave.includes('saque')) return 'saque'
  if (/anuidade|tarifa/.test(chave)) return 'tarifa'
  if (/encargo|juros|\biof\b/.test(chave)) return 'encargo'
  if (secao === 'creditos' || valor < 0) return 'credito-nao-classificado'
  return 'compra'
}

/** Texto de rótulo (alfabético, sem número nem moeda) que fica logo ACIMA da data, na mesma faixa horizontal: o "dono" da data. */
function rotuloDaData(pagina: PaginaTextoPdf, data: ItemTextoPdf): string | null {
  const dono = pagina.itens
    .filter((item) => item !== data && item.y > data.y && item.y - data.y <= 40 && Math.abs(item.x - data.x) <= 60 && /^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ .]{3,}$/.test(item.texto.trim()))
    .sort((a, b) => (a.y - data.y) - (b.y - data.y) || Math.abs(a.x - data.x) - Math.abs(b.x - data.x))[0]
  return dono ? normalizarTextoSantanderFatura(dono.texto) : null
}

/** Rótulos de OUTRAS datas impressas na capa/boleto: nunca são vencimento. */
const RE_ROTULO_OUTRA_DATA = /^(melhor|data|emissao|process)/

/**
 * Último recurso quando o rótulo "Vencimento" não tem a data legível: uma data completa que NÃO pertence a outro rótulo conhecido (Melhor dia,
 * Data Documento, Data Processamento) e que a própria fatura corrobora na frase "... até o dia dd/mm". Sem corroboração, não há vencimento —
 * a competência fica para decisão humana, nunca vem de vizinhança.
 */
function vencimentoCorroborado(pagina: PaginaTextoPdf): string | null {
  const corroboradas = new Set<string>()
  for (const item of pagina.itens) {
    const frase = /ate o dia (\d{2}\/\d{2})(?!\d)/.exec(normalizarTextoSantanderFatura(item.texto))
    if (frase) corroboradas.add(frase[1]!)
  }
  if (corroboradas.size === 0) return null
  const candidatas = new Set<string>()
  for (const item of pagina.itens) {
    const data = RE_DATA_COMPLETA.exec(item.texto)?.[1]
    if (!data || !corroboradas.has(data.slice(0, 5))) continue
    const dono = rotuloDaData(pagina, item)
    if (dono !== null && RE_ROTULO_OUTRA_DATA.test(dono)) continue
    candidatas.add(data)
  }
  return candidatas.size === 1 ? [...candidatas][0]! : null
}

function extrairMetadados(paginas: readonly PaginaTextoPdf[]): EvidenciaDocumentoFaturaSantander {
  let titularObservado: string | null = null
  let produtoObservado: string | null = null
  let cartaoObservado: string | null = null
  let vencimentoOriginal: string | null = null
  let cobertura: { inicioOriginal: string; fimOriginal: string } | null = null

  for (const pagina of paginas) {
    if (cobertura === null) {
      const ordenados = [...pagina.itens].sort((a, b) => Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x)
      const indiceEstaFatura = ordenados.findIndex((item) => normalizarTextoSantanderFatura(item.texto) === 'esta fatura')
      if (indiceEstaFatura >= 0) {
        const referencia = ordenados[indiceEstaFatura]!
        const candidatas = pagina.itens
          .filter((item) => Math.abs(item.y - referencia.y) <= 24 && item.x > referencia.x)
          // A faixa da MESMA linha do rótulo "Esta Fatura" (a tabela "Histórico de Faturas" lista várias faixas logo acima/abaixo): a mais próxima na vertical.
          .sort((a, b) => Math.abs(a.y - referencia.y) - Math.abs(b.y - referencia.y) || a.x - b.x)
        for (const candidata of candidatas) {
          const faixa = /\b(\d{2}\/\d{2}\/\d{2,4})\s+a\s+(\d{2}\/\d{2}\/\d{2,4})\b/i.exec(candidata.texto)
          if (faixa) {
            cobertura = { inicioOriginal: faixa[1]!, fimOriginal: faixa[2]! }
            break
          }
        }
      }
    }
    const linhas = [...linhasDaColuna(pagina, 'esquerda'), ...linhasDaColuna(pagina, 'direita')]
    if (cobertura === null) {
      for (const coluna of ['esquerda', 'direita'] as const) {
        const faixa = RE_COBERTURA.exec(linhasDaColuna(pagina, coluna).map((linha) => normalizarTextoSantanderFatura(linha.texto)).join(' '))
        if (faixa) {
          cobertura = { inicioOriginal: faixa[1]!, fimOriginal: faixa[2]! }
          break
        }
      }
    }
    for (let i = 0; i < linhas.length; i++) {
      const linha = linhas[i]!
      const chave = normalizarTextoSantanderFatura(linha.texto)
      const saudacao = /^ola,\s*(.+?)!\s*esta e a fatura do seu cartao/.exec(chave)
      if (saudacao && titularObservado === null) titularObservado = saudacao[1]!.trim()
      if (produtoObservado === null && (/black mastercard/.test(chave) || /unique visa/.test(chave))) {
        produtoObservado = linha.texto.trim()
      }
      const cabecalhoCartao = /-\s*(\d{4}\s+x{4}\s+x{4}\s+\d{4})/i.exec(linha.texto)
      if (cabecalhoCartao && cartaoObservado === null) cartaoObservado = cabecalhoCartao[1]!.replace(/\s+/g, ' ')
      const faixa = RE_COBERTURA.exec(chave)
      if (faixa && cobertura === null) cobertura = { inicioOriginal: faixa[1]!, fimOriginal: faixa[2]! }
      if (vencimentoOriginal === null && chave.includes('total a pagar') && chave.includes('vencimento')) {
        for (const candidata of linhas.slice(i + 1, i + 5)) {
          const datas = candidata.itens.filter((item) => item.x >= pagina.largura / 2 - 210).map((item) => RE_DATA_COMPLETA.exec(item.texto)?.[1]).filter(Boolean)
          if (datas[0]) {
            vencimentoOriginal = datas[0]
            break
          }
        }
      }
    }
    if (vencimentoOriginal === null) {
      const rotulo = pagina.itens.find((item) => normalizarTextoSantanderFatura(item.texto) === 'vencimento' && item.y > pagina.altura / 2)
      if (rotulo) {
        // A data mais próxima do rótulo só vale se o rótulo que está logo acima dela for o próprio "Vencimento" (ou nenhum): na fatura Master
        // de fevereiro a caixa "Melhor dia para compras" fica entre o rótulo e a data e foi lida como vencimento.
        const candidata = pagina.itens
          .filter((item) => item.y < rotulo.y && rotulo.y - item.y <= 120 && Math.abs(item.x - rotulo.x) <= 110 && RE_DATA_COMPLETA.test(item.texto))
          .filter((item) => { const dono = rotuloDaData(pagina, item); return dono === null || dono === 'vencimento' })
          .sort((a, b) => (rotulo.y - a.y) - (rotulo.y - b.y))[0]
        if (candidata) vencimentoOriginal = RE_DATA_COMPLETA.exec(candidata.texto)?.[1] ?? null
      }
    }
    if (vencimentoOriginal === null) vencimentoOriginal = vencimentoCorroborado(pagina)
  }
  return {
    titularObservado, produtoObservado, cartaoObservado, vencimentoOriginal, cobertura, fechamentoOriginal: null,
    resumoDeclarado: null, reconciliacaoLancamentos: 'indisponivel'
  }
}

function valorDoResumo(paginas: readonly PaginaTextoPdf[], rotulo: string): number | null {
  const alvo = normalizarTextoSantanderFatura(rotulo)
  for (const pagina of paginas) {
    for (const referencia of pagina.itens.filter((item) => normalizarTextoSantanderFatura(item.texto).includes(alvo))) {
      const corte = pagina.largura / 2
      const mesmaColuna = referencia.x < corte ? (x: number) => x < corte : (x: number) => x >= corte
      const candidata = pagina.itens
        .filter((item) => mesmaColuna(item.x) && item.x > referencia.x && Math.abs(item.y - referencia.y) <= 4 && /\d/.test(item.texto))
        .sort((a, b) => b.x - a.x)[0]
      if (candidata) return dinheiroDaCelula(candidata.texto)
    }
  }
  return null
}

export function classificarNaturezaSantander(descricao: string, secao: 'compras' | 'creditos' | 'parcelamentos' | 'despesas', valor: number): NaturezaLancamentoSantanderFatura {
  return classificar(descricao, secao, valor)
}

/** Somas por natureza, em centavos, usadas na conferência com o resumo impresso. */
export type LinhaSomavelSantander = Pick<RegistroExtraidoFaturaSantander, 'valorReais' | 'natureza'>

export function somarLancamentosSantander(registros: readonly LinhaSomavelSantander[]): { despesas: number; pagamentos: number; creditos: number } {
  const soma = (filtro: (r: LinhaSomavelSantander) => boolean) =>
    registros.filter(filtro).reduce((total, r) => total + Math.round(Math.abs(r.valorReais) * 100), 0)
  return {
    despesas: soma((r) => r.natureza !== 'pagamento' && r.natureza !== 'credito-nao-classificado'),
    pagamentos: soma((r) => r.natureza === 'pagamento'),
    creditos: soma((r) => r.natureza === 'credito-nao-classificado')
  }
}

/**
 * Conferência independente com o resumo impresso. Sinal não provado numa linha (travessão separado do valor, ou leitura de imagem incerta)
 * impede a reconciliação "exata": o documento fica retido para decisão humana.
 */
export function reconciliarLancamentos(
  registros: readonly LinhaSomavelSantander[],
  resumoDeclarado: EvidenciaDocumentoFaturaSantander['resumoDeclarado'],
  temPendenciaDeLeitura: boolean
): 'exata' | 'divergente' | 'indisponivel' {
  if (resumoDeclarado === null) return 'indisponivel'
  if (temPendenciaDeLeitura) return 'divergente'
  const somas = somarLancamentosSantander(registros)
  return somas.despesas === Math.round((resumoDeclarado.despesasBrasil + resumoDeclarado.despesasExterior) * 100) &&
    somas.pagamentos === Math.round(resumoDeclarado.pagamentos * 100) &&
    somas.creditos === Math.round(resumoDeclarado.creditos * 100)
    ? 'exata'
    : 'divergente'
}

export function extrairFaturaSantander(
  bytesOriginais: Uint8Array,
  paginas: readonly PaginaTextoPdf[],
  /** Regras de cartão ativas (decisão do usuário): só servem para reconhecer que uma dúvida de cartão é imaterial. Ausente → nenhuma dúvida é imaterial. */
  regrasDeCartao: ReadonlyMap<string, RegraCartao> = new Map()
): ResultadoExtracaoFaturaSantander {
  const deteccao = detectarFormatoSantanderFatura(paginas)
  if (!deteccao.reconhecido) throw new FormatoNaoReconhecidoErrorSantanderFatura(deteccao.motivo)

  const documentoFisicoId = identificarDocumentoFisico(bytesOriginais).id
  const documento = extrairMetadados(paginas)
  const registros: RegistroExtraidoFaturaSantander[] = []
  let sinaisAmbiguos = 0
  const estado: Record<ColunaSantanderFatura, { secao: Secao; tabelaAtiva: boolean; titular: string | null; cartao: string | null }> = {
    esquerda: { secao: 'compras', tabelaAtiva: false, titular: documento.titularObservado, cartao: documento.cartaoObservado },
    direita: { secao: 'compras', tabelaAtiva: false, titular: documento.titularObservado, cartao: documento.cartaoObservado }
  }
  // Cartão vigente em ORDEM DE LEITURA (página a página, coluna esquerda e depois direita): o cabeçalho de cartão vale até o próximo cabeçalho, mesmo
  // atravessando coluna e página. Vira a atribuição (`cartaoObservado`) quando o "VALOR TOTAL" do cartão a prova (`atribuirCartoesPorOrdemDeLeitura`);
  // sem prova continua só como SUGESTÃO para o revisor, e `cartaoObservado` segue sendo o estado por coluna.
  let cartaoEmOrdemDeLeitura = documento.cartaoObservado
  let titularEmOrdemDeLeitura = documento.titularObservado
  // Seção vigente em ordem de leitura (acompanha o cartão: uma continuação no topo da coluna direita pertence à seção em que a esquerda terminou).
  let secaoEmOrdemDeLeitura: Secao = 'compras'
  // Bloco = tudo o que o banco soma sob UM cartão: do cabeçalho do cartão até o "VALOR TOTAL" impresso (parcelamentos + despesas; "Pagamento e Demais
  // Créditos" fica fora do subtotal). O subtotal prova — ou não — que as linhas lidas nesse intervalo, em ordem de leitura, são exatamente as que o
  // banco somou: nenhuma perdida e nenhuma de outro cartão.
  let blocoAberto: BlocoLeitura = { indices: [], somaCentavos: 0 }
  const blocos: BlocoFechado[] = []
  const fecharBloco = (subtotalCentavos: number | null) => {
    if (blocoAberto.indices.length > 0 || subtotalCentavos !== null) blocos.push({ ...blocoAberto, subtotalCentavos })
    blocoAberto = { indices: [], somaCentavos: 0 }
  }

  for (const pagina of paginas) {
    // O título de detalhe é único para a página inteira. Em faturas
    // Master a coluna direita pode começar por continuação de tabela antes
    // de repetir seu cabeçalho; o marcador global comprova que ambas as
    // colunas pertencem ao detalhamento, sem depender de coordenada de cartão.
    if (pagina.itens.some((item) => normalizarTextoSantanderFatura(item.texto).includes('detalhamento da fatura'))) {
      estado.esquerda.tabelaAtiva = true
      estado.direita.tabelaAtiva = true
    }
    for (const coluna of ['esquerda', 'direita'] as const) {
      const atual = estado[coluna]
      for (const linha of linhasDaColuna(pagina, coluna)) {
        const chave = normalizarTextoSantanderFatura(linha.texto)
        if (chave.includes('resumo da fatura')) {
          atual.tabelaAtiva = false
          fecharBloco(null)
          continue
        }
        const cabecalhoCartao = /@?\s*(.+?)\s*-\s*(\d{4}\s+x{4}\s+x{4}\s+\d{4})/i.exec(linha.texto)
        if (cabecalhoCartao) {
          atual.titular = cabecalhoCartao[1]!.replace(/^@\s*/, '').trim()
          atual.cartao = cabecalhoCartao[2]!.replace(/\s+/g, ' ')
          cartaoEmOrdemDeLeitura = atual.cartao
          titularEmOrdemDeLeitura = atual.titular
          secaoEmOrdemDeLeitura = 'compras'
          fecharBloco(null)
          continue
        }
        if (chave === 'pagamento e demais creditos') {
          atual.secao = 'creditos'
          secaoEmOrdemDeLeitura = 'creditos'
          continue
        }
        if (chave === 'parcelamentos') {
          atual.secao = 'parcelamentos'
          secaoEmOrdemDeLeitura = 'parcelamentos'
          continue
        }
        if (chave === 'despesas') {
          atual.secao = 'despesas'
          secaoEmOrdemDeLeitura = 'despesas'
          continue
        }
        if (chave.includes('compra') && chave.includes('data') && chave.includes('descricao') && chave.includes('parcela')) {
          atual.tabelaAtiva = true
          continue
        }
        if (!atual.tabelaAtiva) continue
        if (/^valor\s*total/.test(chave)) {
          // O R$ é a primeira célula numérica a partir de x=180 (o US$ vem depois e, na camada degradada de fevereiro, cai na mesma janela).
          const celulaSubtotal = linha.itens.find((item) => item.x >= 180 && item.x < 235 && /\d/.test(item.texto))
          const subtotal = celulaSubtotal ? dinheiroDaCelula(celulaSubtotal.texto) : null
          fecharBloco(subtotal === null ? null : Math.round(Math.abs(subtotal) * 100))
          continue
        }

        const itemPrincipal = linha.itens.find((item) => item.x >= 10 && item.x < 135 && (extrairDataDescricao(item.texto) !== null || /^\d{2}\/\d{2}$/.test(item.texto)))
        if (!itemPrincipal) continue
        let dataDescricao = extrairDataDescricao(itemPrincipal.texto)
        if (!dataDescricao && /^\d{2}\/\d{2}$/.test(itemPrincipal.texto)) {
          const descricaoSeparada = linha.itens.find((item) => item.x > itemPrincipal.x && item.x < 150 && item.texto.trim() !== '')
          if (descricaoSeparada) dataDescricao = { dataOriginal: itemPrincipal.texto, descricaoOriginal: descricaoSeparada.texto.trim() }
        }
        if (!dataDescricao) continue
        const { dataOriginal, descricaoOriginal } = dataDescricao
        // A célula R$ começa em x≈184,6 em algumas linhas (fatura real de fevereiro): janela a partir de 180, abaixo da coluna de parcela (≤ 166).
        const celulaReais = [...linha.itens].reverse().find((item) => item.x >= 180 && item.x < 235 && /\d/.test(item.texto))
        if (!celulaReais) continue
        const leituraReais = lerCelulaMonetaria(celulaReais.texto)
        if (leituraReais === null) throw new CampoInesperadoErrorSantanderFatura('célula monetária R$ em formato inesperado')
        const valorReais = leituraReais.valor
        // Travessão separado da célula (item próprio logo antes do valor) também não prova sinal.
        const travessaoAntes = linha.itens.some((item) => item.x >= 175 && item.x < celulaReais.x && /^[–—]$/.test(item.texto.trim()))
        if (leituraReais.sinalAmbiguo || (travessaoAntes && valorReais > 0)) sinaisAmbiguos++
        const celulaDolares = [...linha.itens].reverse().find((item) => item.x >= 235 && /\d/.test(item.texto))
        const valorDolares = celulaDolares ? dinheiroDaCelula(celulaDolares.texto) : null
        const parcelaItem = linha.itens.find((item) => item.x >= 135 && item.x < 190 && RE_PARCELA.test(item.texto))
        const parcelaMatch = parcelaItem ? RE_PARCELA.exec(parcelaItem.texto) : null
        const parcela = parcelaMatch
          ? { parcelaAtual: Number(parcelaMatch[1]), totalParcelas: Number(parcelaMatch[2]), textoOriginal: parcelaItem!.texto }
          : null
        const natureza = classificar(descricaoOriginal, atual.secao, valorReais)

        // O VALOR TOTAL do cartão soma só compras/encargos/tarifas: seção de créditos, pagamentos e estornos/créditos dentro do bloco ficam de fora (o resumo os declara à parte).
        if (secaoEmOrdemDeLeitura !== 'creditos' && natureza !== 'credito-nao-classificado' && natureza !== 'pagamento') {
          blocoAberto.indices.push(registros.length)
          blocoAberto.somaCentavos += Math.round(Math.abs(valorReais) * 100)
        }
        registros.push({
          documentoFisicoId,
          provenancia: { pagina: pagina.numero, coluna, indiceLinha: linha.indice },
          natureza,
          secaoOriginal: atual.secao,
          titularObservado: atual.titular,
          cartaoObservado: atual.cartao,
          cartaoPorOrdemDeLeitura: cartaoEmOrdemDeLeitura,
          titularPorOrdemDeLeitura: titularEmOrdemDeLeitura,
          produtoObservado: documento.produtoObservado,
          dataOriginal,
          descricaoOriginal,
          parcela,
          valorReais,
          valorDolares,
          internacional: valorDolares !== null && valorDolares !== 0,
          textoValorReaisOriginal: celulaReais.texto,
          textoValorDolaresOriginal: celulaDolares?.texto ?? null
        })
      }
    }
  }

  fecharBloco(null)
  if (registros.length === 0) throw new CampoInesperadoErrorSantanderFatura('nenhum lançamento encontrado nas tabelas reconhecidas')
  const despesasBrasil = valorDoResumo(paginas, 'Total Despesas/Débitos no Brasil')
  const despesasExterior = valorDoResumo(paginas, 'Total Despesas/Débitos no Exterior')
  const pagamentos = valorDoResumo(paginas, 'Total de pagamentos')
  const creditos = valorDoResumo(paginas, 'Total de créditos')
  const resumoDeclarado = [despesasBrasil, despesasExterior, pagamentos, creditos].every((valor) => valor !== null)
    ? { despesasBrasil: despesasBrasil!, despesasExterior: despesasExterior!, pagamentos: pagamentos!, creditos: creditos! }
    : null
  const blocosDeCartao: BlocoDeCartaoSantander[] = blocos.map((b) => ({ linhas: b.indices.map((i) => chaveDeProvenancia(registros[i]!.provenancia)), subtotalCentavos: b.subtotalCentavos }))
  // Cartão sem prova de subtotal NÃO bloqueia nem rebaixa o documento: o valor é comprovado pelas somas, o cartão segue a ordem de leitura (estrutura do documento) e a
  // linha leva um aviso informativo (`cartaoNaoConferido`). Só sinal ambíguo de valor impede a reconciliação "exata".
  const atribuidos = finalizarAtribuicaoDeCartao(aplicarProvaDeCartao(registros, blocosDeCartao), regrasDeCartao)
  const reconciliacaoLancamentos = reconciliarLancamentos(atribuidos, resumoDeclarado, sinaisAmbiguos > 0)
  const registrosFinais = reconciliacaoLancamentos === 'exata' ? atribuidos.map(({ cartaoPorOrdemDeLeitura: _cartao, titularPorOrdemDeLeitura: _titular, ...resto }) => resto) : atribuidos
  return { documentoFisicoId, documento: { ...documento, resumoDeclarado, reconciliacaoLancamentos }, registros: registrosFinais, blocosDeCartao }
}
