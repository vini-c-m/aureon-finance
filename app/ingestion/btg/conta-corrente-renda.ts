import { D9_RENDIMENTO_ACAO_EM_PROVENTOS } from '../../domain/decisoes-produto-pendentes.js'
import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  ComponenteAluguelAcoesBtg,
  LinhaRendaIgnorada,
  LinhaRendaPendenteQualificacaoBtg,
  MotivoLinhaRendaIgnorada,
  NaturezaRendaRecebidaBtg,
  RegistroExtraidoAluguelAcoesBtg,
  RegistroExtraidoRendaRecebidaBtgContaCorrente,
  ResultadoExtracaoRendaRecebidaBtgContaCorrente
} from '../../domain/registro-extraido.js'
import { paraDinheiro } from '../../domain/dinheiro.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  BANNER_MOVIMENTACAO_ACOES,
  BANNER_MOVIMENTACOES_CONTA_CORRENTE,
  CABECALHO_MOVIMENTACAO_ACOES,
  CABECALHO_MOVIMENTACOES_CONTA_CORRENTE,
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  SHEET_CONTA_CORRENTE,
  SHEET_FUNDOS,
  SHEET_RENDA_VARIAVEL,
  TITULO_SHEET_CONTA_CORRENTE,
  TITULO_SHEET_RENDA_VARIAVEL,
  TRANSACAO_JCP_MOVIMENTACAO_ACOES,
  localizarBloco,
  localizarBlocoPosicaoFundos,
  normalizarDataBtg,
  normalizarTexto
} from './estrutura.js'

/**
 * Formas de descrição observadas nos extratos reais (Fev–Abr/2026) para os
 * três tipos em escopo. Conjunto FECHADO ancorado no início da descrição —
 * nunca "contém a palavra".
 *
 * F14 (P3 — decisão do usuário): Dividendo/JCP recebidos durante
 * aluguel de ações permanecem na respectiva natureza/grupo (Dividendos),
 * exatamente como o crédito "À VISTA" equivalente — "ALUGUEL" aqui qualifica
 * a origem do crédito (ação emprestada), não a natureza do provento. Formas
 * reais confirmadas no corpus (BTG titulares A e B, Mar–Abr/2026)
 * "JUROS S/ CAPITAL - ALUGUEL s/ {ativo}" e "DIVIDENDOS - ALUGUEL DE AÇÕES
 * s/ {ativo}". A remuneração do empréstimo em si ("TAXA REMUNERAÇÃO - BTC",
 * IR/corretagem/emolumentos BTC, "REEMBOLSO DE CUSTÓDIA REMUNERADA -
 * ALUGUEL") permanece FORA de escopo: pertence a "Aluguel Ações"
 * mas o método técnico para o valor líquido por ativo continua sem prova
 *  — nenhuma dessas linhas é extraída aqui como provento.
 *
 * "RENDIMENTOS - ALUGUEL s/ {ação}": é o provento da PRÓPRIA ação
 * creditado enquanto ela estava emprestada (o razão "Renda Variavel >
 * Proventos" do mesmo extrato o registra como RENDIMENTO da ação) — mesmo
 * princípio da F14. Vira `RendimentoAcao` (ver `classificarDescricaoRenda`).
 * Não é a remuneração do empréstimo (essa vem em linhas "... - BTC"), então
 * não há dupla contagem com Aluguel Ações. A forma com FII continua fora:
 * não há evidência dela no corpus.
 */
const FORMAS_EM_ESCOPO: ReadonlyArray<{ prefixo: string; natureza: NaturezaRendaRecebidaBtg }> = [
  { prefixo: 'DIVIDENDOS - À VISTA s/ ', natureza: 'Dividendo' },
  { prefixo: 'JUROS S/ CAPITAL - À VISTA s/ ', natureza: 'JurosSobreCapital' },
  { prefixo: 'RENDIMENTOS - À VISTA s/ FII ', natureza: 'RendimentoFii' },
  { prefixo: 'JUROS S/ CAPITAL - ALUGUEL s/ ', natureza: 'JurosSobreCapital' },
  { prefixo: 'DIVIDENDOS - ALUGUEL DE AÇÕES s/ ', natureza: 'Dividendo' }
]

/**
 * Forma sem código e sem "À VISTA": `RENDIMENTO - {nome} - CETIP` (fundo
 * registrado na CETIP, não negociado em bolsa). NUNCA classificada só pelo
 * texto: exige (a) o token "FII" no nome e (b) EXATAMENTE UM fundo em
 * "Fundos > Posição > Portfólio de fundos" do MESMO documento cujo nome
 * comece pelo nome da descrição — evidência estrutural de que o crédito
 * pertence a um fundo imobiliário efetivamente em carteira.
 */
const PADRAO_RENDIMENTO_CETIP = /^RENDIMENTO - (.+) - CETIP\s*$/

function colapsarEspacos(texto: string): string {
  return texto.normalize('NFC').replace(/\s+/g, ' ').trim()
}

const PADRAO_TICKER_FINAL = /\s-\s([A-Z0-9]{4}\d{1,2})\s*$/

/**
 * Ticker de TAXA REMUNERAÇÃO/IR/TAXA EMOLUMENTOS - BTC: forma documental DIFERENTE das demais (evidência
 * real, BTG titulares A e B Mar-2026) — o ticker vem direto após "BTC " (ex.: "TAXA REMUNERAÇÃO - BTC
 * BBDC4"), sem nome de empresa nem " - " extra antes dele. `PADRAO_TICKER_FINAL` (usado por Dividendo/JCP)
 * NUNCA bate aqui — por isso um padrão próprio, nunca reaproveitado por coincidência textual.
 */
const PADRAO_TICKER_BTC = /^(?:TAXA REMUNERAÇÃO|IR|TAXA EMOLUMENTOS) - BTC\s+([A-Z0-9]{4}\d{1,2})\s*$/

export type ClassificacaoDescricaoRenda =
  | { situacao: 'em-escopo'; natureza: NaturezaRendaRecebidaBtg }
  | { situacao: 'ignorada'; motivo: MotivoLinhaRendaIgnorada }
  | { situacao: 'pendente-qualificacao'; naturezaBase: NaturezaRendaRecebidaBtg }
  | { situacao: 'aluguel-acoes'; componente: ComponenteAluguelAcoesBtg }
  | { situacao: 'irrelevante' }

/**
 * Formas da remuneração do empréstimo em si e seus descontos (Pacote 4 ETAPA 3, D6/D7).
 * `TAXA REMUNERAÇÃO`/`IR`/`TAXA EMOLUMENTOS - BTC {ativo} - {ticker}` trazem o ticker na própria
 * descrição; `LIQ BOLSA (CORRETAGEM BTC ALUGUEL)` e `REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL`
 * nunca trazem ativo — ver `app/domain/aluguel-acoes.ts` para a prova de que corretagem não é
 * atribuível por data. Conjunto FECHADO, ancorado no início/substring exato já comprovado.
 */
const FORMAS_ALUGUEL_ACOES: ReadonlyArray<{ padrao: RegExp | string; componente: ComponenteAluguelAcoesBtg; tipo: 'prefixo' | 'substring' }> = [
  { padrao: /^TAXA REMUNERAÇÃO - BTC/, componente: 'TaxaRemuneracao', tipo: 'prefixo' },
  { padrao: /^IR - BTC/, componente: 'Ir', tipo: 'prefixo' },
  { padrao: /^TAXA EMOLUMENTOS - BTC/, componente: 'Emolumentos', tipo: 'prefixo' },
  { padrao: 'CORRETAGEM BTC', componente: 'Corretagem', tipo: 'substring' },
  { padrao: /^REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL/, componente: 'ReembolsoCustodia', tipo: 'prefixo' }
]

/**
 * F13 (G1a — decisão do usuário, 2026-10-16): única forma SEM
 * qualificação com evidência real de ambiguidade no corpus (ver comentário
 * de `LinhaRendaPendenteQualificacaoBtg`). Ancorado no início, igual às
 * demais formas — nunca generalizado para "DIVIDENDOS S/ "/"RENDIMENTO S/ "
 * sem evidência própria de que essa forma exista e seja igualmente ambígua.
 */
const PADRAO_JUROS_CAPITAL_SEM_QUALIFICACAO = /^JUROS S\/ CAPITAL S\/ /

/**
 * Classificação puramente estrutural da descrição. `irrelevante` = nada a ver
 * com renda/aluguel (PIX, LIQ BOLSA, IR de venda, ...): nunca listado.
 * `ignorada` = tem cara de renda/aluguel mas fica fora desta capacidade,
 * sempre com motivo explícito — nenhuma dessas linhas vira registro.
 */
export function classificarDescricaoRenda(
  descricao: string,
  fundosEmPosicao: readonly string[] = [],
  /** Desligado por padrão até a confirmação do produto (ver `decisoes-produto-pendentes.ts`). */
  opcoes: { rendimentoAcao?: boolean } = {}
): ClassificacaoDescricaoRenda {
  const d = descricao.normalize('NFC')

  for (const { prefixo, natureza } of FORMAS_EM_ESCOPO) {
    if (d.startsWith(prefixo)) return { situacao: 'em-escopo', natureza }
  }

  const cetip = PADRAO_RENDIMENTO_CETIP.exec(d)
  if (cetip) {
    const nome = colapsarEspacos(cetip[1]!)
    if (/(^|\s)FII(\s|$)/.test(nome)) {
      const correspondentes = fundosEmPosicao.filter((f) => colapsarEspacos(f).startsWith(nome))
      if (correspondentes.length === 1) return { situacao: 'em-escopo', natureza: 'RendimentoFii' }
    }
    return { situacao: 'ignorada', motivo: 'forma-provento-nao-reconhecida' }
  }

  // Remuneração do empréstimo em si e seus descontos (Pacote 4 ETAPA 3, D6/D7) — vira registro
  // próprio (`aluguelAcoes`), nunca ignorada: o líquido AGREGADO do período é seguro e evidenciado
  // mesmo sem atribuição por ativo (ver `app/domain/aluguel-acoes.ts`).
  for (const { padrao, componente, tipo } of FORMAS_ALUGUEL_ACOES) {
    const bate = tipo === 'substring' ? d.includes(padrao as string) : (padrao as RegExp).test(d)
    if (bate) return { situacao: 'aluguel-acoes', componente }
  }
  // Rendimento da própria AÇÃO creditado enquanto emprestada. FII fica fora (sem evidência no corpus) — cai na regra seguinte.
  if (d.startsWith('RENDIMENTOS - ALUGUEL s/ ') && !d.startsWith('RENDIMENTOS - ALUGUEL s/ FII ')) {
    if (opcoes.rendimentoAcao ?? D9_RENDIMENTO_ACAO_EM_PROVENTOS) return { situacao: 'em-escopo', natureza: 'RendimentoAcao' }
    return { situacao: 'ignorada', motivo: 'aluguel-acoes' }
  }
  // Dividendo/JCP "- ALUGUEL" já saíram em FORMAS_EM_ESCOPO acima; o que ainda chega aqui (outra forma de "- ALUGUEL", inclusive FII) fica fora, sem decisão própria.
  if (/^(DIVIDENDOS|JUROS S\/ CAPITAL|RENDIMENTOS?) - ALUGUEL/.test(d)) {
    return { situacao: 'ignorada', motivo: 'aluguel-acoes' }
  }
  if (d.startsWith('RENDIMENTOS - À VISTA s/ ')) {
    // "RENDIMENTOS - À VISTA s/ FII …" já saiu acima (RendimentoFii); aqui só ação. Com D9 ligado vira provento de natureza própria.
    if (opcoes.rendimentoAcao ?? D9_RENDIMENTO_ACAO_EM_PROVENTOS) return { situacao: 'em-escopo', natureza: 'RendimentoAcao' }
    return { situacao: 'ignorada', motivo: 'rendimento-acao' }
  }
  if (d.startsWith('LEILÃO DE FRAÇÕES')) {
    return { situacao: 'ignorada', motivo: 'leilao-fracoes' }
  }
  if (PADRAO_JUROS_CAPITAL_SEM_QUALIFICACAO.test(d)) {
    return { situacao: 'pendente-qualificacao', naturezaBase: 'JurosSobreCapital' }
  }
  if (/^(DIVIDENDOS|JUROS S\/ CAPITAL|RENDIMENTO)/.test(d)) {
    return { situacao: 'ignorada', motivo: 'forma-provento-nao-reconhecida' }
  }
  return { situacao: 'irrelevante' }
}

/** Nomes dos fundos em "Fundos > Posição > Portfólio de fundos" (linha de nome de cada par nome/dados); vazio se a aba/bloco não existir. */
function nomesFundosEmPosicao(workbook: Awaited<ReturnType<typeof carregarWorkbook>>): string[] {
  const aba = workbook.getWorksheet(SHEET_FUNDOS)
  const bloco = aba ? localizarBlocoPosicaoFundos(aba, 3) : null
  if (!aba || !bloco) return []
  const nomes: string[] = []
  let aguardandoDados = false
  for (let linha = bloco.linhaInicioDados; linha <= aba.rowCount; linha++) {
    if (aguardandoDados) {
      aguardandoDados = false
      continue
    }
    const nome = normalizarTexto(valorCelula(aba.getRow(linha).getCell(2).value))
    if (nome === '') continue
    if (nome.toLowerCase().startsWith('total')) break
    nomes.push(nome)
    aguardandoDados = true
  }
  return nomes
}

/** Um JCP do razão "Renda Variavel > Movimentação > Ações" (data, código, valor líquido em centavos e linha). */
export interface JcpMovimentacaoAcoes {
  data: string
  codigo: string
  centavos: number
  linha: number
}

/**
 * Os JCP do bloco "Movimentação > Ações" do MESMO extrato. Leitura só de evidência — qualquer forma inesperada (aba/título/bloco
 * ausente, data não nativa, valor não positivo) devolve lista vazia: sem prova, o JCP sem qualificação continua pendente (nunca falha a
 * extração da Conta Corrente, nunca promove nada por aproximação).
 */
export function lerJcpMovimentacaoAcoes(workbook: Awaited<ReturnType<typeof carregarWorkbook>>): JcpMovimentacaoAcoes[] {
  const aba = workbook.getWorksheet(SHEET_RENDA_VARIAVEL)
  if (!aba || normalizarTexto(valorCelula(aba.getRow(2).getCell(2).value)) !== TITULO_SHEET_RENDA_VARIAVEL) return []
  const bloco = localizarBloco(aba, BANNER_MOVIMENTACAO_ACOES, CABECALHO_MOVIMENTACAO_ACOES, 2, 3)
  if (!bloco) return []
  const saida: JcpMovimentacaoAcoes[] = []
  for (let linha = bloco.linhaInicioDados; linha <= aba.rowCount; linha++) {
    const row = aba.getRow(linha)
    const data = valorCelula(row.getCell(2).value)
    if (!(data instanceof Date)) break // "Total de Compras"/linha vazia: fim do bloco
    if (normalizarTexto(valorCelula(row.getCell(3).value)) !== TRANSACAO_JCP_MOVIMENTACAO_ACOES) continue
    const codigo = normalizarTexto(valorCelula(row.getCell(4).value))
    const liquido = valorCelula(row.getCell(9).value)
    if (codigo === '' || typeof liquido !== 'number' || !Number.isFinite(liquido) || liquido <= 0) return []
    // Prova exige centavos exatos (só ruído de ponto flutuante é tolerado); fração de centavo = forma inesperada, nenhuma prova.
    if (Math.abs(liquido * 100 - Math.round(liquido * 100)) > 1e-6) return []
    saida.push({ data: normalizarDataBtg(data), codigo, centavos: paraDinheiro(liquido).centavos, linha })
  }
  return saida
}

/**
 *  (decisão do usuário, 2026-10-30): substitui a exigência da F13 para o JCP DOCUMENTALMENTE comprovado. Um "JUROS S/ CAPITAL S/ {ativo}"
 * sem qualificação é JCP comprovado quando, para a mesma (data, código), há EXATAMENTE um crédito de JCP na Conta Corrente (em qualquer forma:
 * à vista, aluguel ou sem qualificação) e EXATAMENTE um "JUROS S/CAPITAL" no razão, com o MESMO valor líquido. Qualquer outra configuração
 * (razão agregando dois créditos, dois eventos iguais, valor diferente, sem código) não comprova nada: a linha continua pendente.
 */
function comprovarJcpSemQualificacao(
  pendentes: readonly LinhaRendaPendenteQualificacaoBtg[],
  registros: readonly RegistroExtraidoRendaRecebidaBtgContaCorrente[],
  razao: readonly JcpMovimentacaoAcoes[]
): Map<LinhaRendaPendenteQualificacaoBtg, JcpMovimentacaoAcoes> {
  const comprovados = new Map<LinhaRendaPendenteQualificacaoBtg, JcpMovimentacaoAcoes>()
  if (razao.length === 0) return comprovados
  const chave = (data: string, codigo: string) => `${data}|${codigo}`
  const creditos = new Map<string, number>()
  const contar = (data: string, ticker: string | null) => {
    if (ticker !== null) creditos.set(chave(data, ticker), (creditos.get(chave(data, ticker)) ?? 0) + 1)
  }
  for (const r of registros) if (r.natureza === 'JurosSobreCapital') contar(r.dataCredito, r.ticker)
  for (const p of pendentes) if (p.naturezaBase === 'JurosSobreCapital') contar(p.dataCredito, p.ticker)
  const eventos = new Map<string, JcpMovimentacaoAcoes[]>()
  for (const e of razao) eventos.set(chave(e.data, e.codigo), [...(eventos.get(chave(e.data, e.codigo)) ?? []), e])
  for (const p of pendentes) {
    if (p.naturezaBase !== 'JurosSobreCapital' || p.ticker === null) continue
    const k = chave(p.dataCredito, p.ticker)
    const candidatos = eventos.get(k) ?? []
    if (creditos.get(k) !== 1 || candidatos.length !== 1) continue
    if (candidatos[0]!.centavos !== paraDinheiro(p.valorCreditado).centavos) continue
    comprovados.set(p, candidatos[0]!)
  }
  return comprovados
}

function extrairTickerDaDescricao(descricao: string): string | null {
  const match = PADRAO_TICKER_FINAL.exec(descricao)
  return match ? match[1]! : null
}

/** Ticker de Aluguel Ações: só TaxaRemuneracao/Ir/Emolumentos trazem (forma "BTC {ticker}"); Corretagem/ReembolsoCustodia nunca trazem ativo. */
function extrairTickerAluguel(componente: ComponenteAluguelAcoesBtg, descricao: string): string | null {
  if (componente === 'Corretagem' || componente === 'ReembolsoCustodia') return null
  const match = PADRAO_TICKER_BTC.exec(descricao)
  return match ? match[1]! : null
}

function valorCreditadoPositivo(valor: unknown): number {
  if (typeof valor === 'number' && Number.isFinite(valor) && valor > 0) return valor
  throw new CampoInesperadoBtgError('valor creditado em formato inesperado na Conta Corrente (esperado número positivo)')
}

/** Aluguel Ações: créditos e débitos documentais — sempre devolvido em MÓDULO (o sinal vem do `componente`, nunca deste valor). */
function valorAluguelEmModulo(valor: unknown): number {
  if (typeof valor === 'number' && Number.isFinite(valor) && valor !== 0) return Math.abs(valor)
  throw new CampoInesperadoBtgError('valor de Aluguel Ações em formato inesperado na Conta Corrente (esperado número diferente de zero)')
}

/**
 * Extrai a capacidade `renda-recebida` da aba "Conta Corrente > Movimentações"
 * (Pacote 4 ETAPA 3 para Aluguel
 * Ações). Dividendo e JCP "À VISTA" OU "ALUGUEL", Rendimento de FII
 * "À VISTA" (e o rendimento CETIP de fundo imobiliário em carteira) viram
 * `registros`. A remuneração do empréstimo em si e seus descontos (taxa,
 * IR, emolumentos, corretagem, reembolso de custódia) viram `aluguelAcoes`
 * — registro próprio, nunca ignorado, nunca somado às naturezas de
 * Dividendos/FII. Rendimento de ação "À VISTA" ou "ALUGUEL" vira
 * `RendimentoAcao`. "RENDIMENTOS - ALUGUEL s/ FII", leilão
 * de frações e demais formas não reconhecidas de renda ficam em `ignorados`
 * com motivo. A forma "JUROS S/ CAPITAL S/
 * {ativo}" sem qualificação vira registro de JCP (subtipo `nao-informada`)
 * quando o razão "Renda Variavel > Movimentação > Ações" do mesmo extrato a
 * comprova de forma inequívoca; sem essa prova fica em
 * `pendentesQualificacao`: fora de `registros` e de
 * qualquer total até decisão humana explícita e rastreável. Nenhuma dessas
 * linhas é silenciosamente promovida nem silenciosamente perdida. Não
 * recebe nome de arquivo e nunca produz titular: a Conta Corrente não
 * prova titularidade por linha.
 */
export async function extrairRendaRecebidaContaCorrenteBtg(
  bytes: Uint8Array
): Promise<ResultadoExtracaoRendaRecebidaBtgContaCorrente> {
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(SHEET_CONTA_CORRENTE)
  if (!worksheet) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_CONTA_CORRENTE}" ausente`)
  }
  if (normalizarTexto(valorCelula(worksheet.getRow(2).getCell(2).value)) !== TITULO_SHEET_CONTA_CORRENTE) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_CONTA_CORRENTE}" sem o título de conteúdo esperado`)
  }

  const bloco = localizarBloco(
    worksheet,
    BANNER_MOVIMENTACOES_CONTA_CORRENTE,
    CABECALHO_MOVIMENTACOES_CONTA_CORRENTE,
    2,
    4
  )
  if (!bloco) {
    throw new CapacidadeNaoEncontradaError(`bloco "${BANNER_MOVIMENTACOES_CONTA_CORRENTE}" não encontrado`)
  }

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const fundosEmPosicao = nomesFundosEmPosicao(workbook)
  const registros: RegistroExtraidoRendaRecebidaBtgContaCorrente[] = []
  const ignorados: LinhaRendaIgnorada[] = []
  const pendentesQualificacao: LinhaRendaPendenteQualificacaoBtg[] = []
  const aluguelAcoes: RegistroExtraidoAluguelAcoesBtg[] = []

  for (let linha = bloco.linhaInicioDados; linha <= worksheet.rowCount; linha++) {
    const row = worksheet.getRow(linha)
    const dataBruta = valorCelula(row.getCell(2).value)
    const descricao = normalizarTexto(valorCelula(row.getCell(3).value))

    if ((dataBruta === null || dataBruta === undefined || dataBruta === '') && descricao === '') continue

    if (typeof dataBruta === 'string') {
      if (dataBruta.trim().toLowerCase().startsWith('total')) break // "Total de Créditos"/"Total de Débitos": fim do bloco
      throw new CampoInesperadoBtgError('texto inesperado na coluna Data da Conta Corrente')
    }

    const classificacao = classificarDescricaoRenda(descricao, fundosEmPosicao)
    if (classificacao.situacao === 'irrelevante') continue

    const provenancia = { aba: SHEET_CONTA_CORRENTE, linha }

    if (classificacao.situacao === 'ignorada') {
      ignorados.push({ provenancia, motivo: classificacao.motivo })
      continue
    }

    if (classificacao.situacao === 'pendente-qualificacao') {
      pendentesQualificacao.push({
        documentoFisicoId,
        provenancia,
        descricaoOriginal: descricao,
        naturezaBase: classificacao.naturezaBase,
        dataCredito: normalizarDataBtg(dataBruta),
        valorCreditado: valorCreditadoPositivo(valorCelula(row.getCell(4).value)),
        ticker: extrairTickerDaDescricao(descricao)
      })
      continue
    }

    if (classificacao.situacao === 'aluguel-acoes') {
      aluguelAcoes.push({
        documentoFisicoId,
        provenancia,
        descricaoOriginal: descricao,
        componente: classificacao.componente,
        dataCredito: normalizarDataBtg(dataBruta),
        valor: valorAluguelEmModulo(valorCelula(row.getCell(4).value)),
        ticker: extrairTickerAluguel(classificacao.componente, descricao)
      })
      continue
    }

    registros.push({
      documentoFisicoId,
      provenancia,
      descricaoOriginal: descricao,
      natureza: classificacao.natureza,
      dataCredito: normalizarDataBtg(dataBruta),
      valorCreditado: valorCreditadoPositivo(valorCelula(row.getCell(4).value)),
      ticker: extrairTickerDaDescricao(descricao)
    })
  }

  // JCP sem qualificação comprovado pelo razão do próprio extrato vira registro de JCP (subtipo não informado); o resto segue em F13.
  const comprovados = comprovarJcpSemQualificacao(pendentesQualificacao, registros, lerJcpMovimentacaoAcoes(workbook))
  if (comprovados.size === 0) return { documentoFisicoId, registros, ignorados, pendentesQualificacao, aluguelAcoes }
  const registrosComJcpComprovado: RegistroExtraidoRendaRecebidaBtgContaCorrente[] = [
    ...registros,
    ...[...comprovados].map(([p, evento]) => ({
      documentoFisicoId,
      provenancia: p.provenancia,
      descricaoOriginal: p.descricaoOriginal,
      natureza: 'JurosSobreCapital' as const,
      dataCredito: p.dataCredito,
      valorCreditado: p.valorCreditado,
      ticker: p.ticker,
      modalidade: 'nao-informada' as const,
      comprovacao: { aba: SHEET_RENDA_VARIAVEL, linha: evento.linha }
    }))
  ].sort((a, b) => a.provenancia.linha - b.provenancia.linha) // ordem do documento (identidade posicional)
  return {
    documentoFisicoId,
    registros: registrosComJcpComprovado,
    ignorados,
    pendentesQualificacao: pendentesQualificacao.filter((p) => !comprovados.has(p)),
    aluguelAcoes
  }
}
