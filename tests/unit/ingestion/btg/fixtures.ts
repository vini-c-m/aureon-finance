import ExcelJS from 'exceljs'
import {
  BANNER_MOVIMENTACAO_ACOES,
  BANNER_POSICAO_ACOES,
  BANNER_POSICAO_FUNDOS,
  BANNER_MOVIMENTACOES_CONTA_CORRENTE,
  BANNER_VALORES_TRANSITO_RENDA_VARIAVEL,
  CABECALHO_MOVIMENTACAO_ACOES,
  CABECALHO_MOVIMENTACOES_CONTA_CORRENTE,
  CABECALHO_POSICAO_ACOES,
  CABECALHO_POSICAO_RENDA_FIXA,
  CABECALHO_VALORES_TRANSITO,
  SHEET_CONTA_CORRENTE,
  SHEET_FUNDOS,
  SHEET_RENDA_FIXA,
  SHEET_RENDA_VARIAVEL,
  SHEET_VALORES_EM_TRANSITO,
  TITULO_SHEET_CONTA_CORRENTE,
  TITULO_SHEET_FUNDOS,
  TITULO_SHEET_RENDA_FIXA,
  TITULO_SHEET_RENDA_VARIAVEL
} from '../../../../app/ingestion/btg/estrutura.js'

export interface LinhaPosicaoSintetica {
  codigo: string
  acao: string
  qtde: number
  precoFechamento: number
  precoMedio: number | '-'
  saldoBruto: number
}

export interface LinhaTransitoSintetica {
  data: Date | 'N/D'
  descricao: string
  valor: number
}

/** Fase 3 — aba "Renda Fixa", bloco "Posição > {classeAtivo}". Linhas consecutivas com a mesma `classeAtivo` viram um único bloco (mesma estrutura real: um bloco por classe, cada um com seu próprio banner/cabeçalho/Total). */
export interface LinhaRendaFixaSintetica {
  classeAtivo: string
  emissor: string
  ativo: string
  emissao: Date
  vencimento: Date
  liquidez: string
  diasCarenciaLiquidez: number | '-'
  dataInicialLiquidez: Date | '-'
  taxa: string
  quantidade: number
  preco: number
  saldoBruto: number
}

/** Fase 3 — aba "Fundos", bloco "Posição > Portfólio de fundos" (par de linha nome/dados por fundo). */
export interface LinhaFundoSintetica {
  nomeAtivo: string
  dataReferencia: Date
  saldoLiquidoAnterior: number | '-'
  quantidadeCotas: number
  cotacaoAtual: number
  saldoBruto: number
  provisaoIr: number | '-'
  provisaoIof: number | '-'
  saldoLiquido: number
  variacaoNominal: number
}

/** Aba "Fundos", blocos "Rentabilidade" e "Movimentações" — percentuais em pontos percentuais; '-' = ausência declarada. */
export interface RetornoFundoSintetico {
  /** Nome como aparece em "Rentabilidade" (pode ser prefixo do nome da Posição). */
  fundo: string
  benchmark: string | '-'
  mes: [number | '-', number | '-']
  ano: [number | '-', number | '-']
  dozeMeses: [number | '-', number | '-']
  /** Movimentações do fundo (valor líquido); omitido = sem bloco "Movimentação > fundo". */
  movimentacoes?: { aplicacoes: number | '-'; resgates: number | '-' }
}

/** Aba "Conta Corrente > Movimentações" — dados 100% sintéticos (nenhuma descrição/valor real). */
export interface LinhaContaCorrenteSintetica {
  data: Date | string | null
  descricao: string
  valor: number | string | null
  saldo?: number
}

/** Aba "Renda Variavel > Movimentação > Ações" (razão de operações/proventos) — dados 100% sintéticos. */
export interface LinhaMovimentacaoAcoesSintetica {
  data: Date | string
  transacao: string
  codigo: string
  qtde?: number
  valorBruto?: number
  valorLiquido: number | string
}

/** Capa sintética (rótulos reais, valores 100% fictícios) — só o necessário para o escopo do extrato. */
export interface CapaSintetica {
  /** Texto de apresentação do banco — NÃO participa da identidade da conta. */
  banco: string
  /** Nome do titular (linha sem rótulo na Capa real) — NÃO participa da identidade. */
  titular?: string
  agencia: string
  conta: string
  /** `dd/mm/aa` */
  periodoInicio: string
  periodoFim: string
  /** `dd/mm/aa hh:mm` */
  emitidoEm: string
}

/** Identidade de conta 100% fictícia — nunca um dado real. */
export const CONTA_SINTETICA_A = { banco: 'BANCO SINTETICO A', agencia: 'AG-SINT-77', conta: 'CT-SINT-990011223' }
export const CONTA_SINTETICA_B = { banco: 'BANCO SINTETICO A', agencia: 'AG-SINT-77', conta: 'CT-SINT-990011224' }

export interface MovimentoExtratoSintetico {
  /** yyyy-mm-dd */
  data: string
  descricao: string
  valor: number
}

function emCentavos(v: number): number {
  return Math.round(v * 100)
}

/**
 * Linhas de Conta Corrente com "Saldo Anterior", movimentos (na ORDEM dada — inclusive fora de
 * ordem de data, como o extrato real de Fev) com saldo encadeado, e "Saldo Final + Rendimento
 * Provisionado". `abertura` em reais.
 */
export function linhasExtratoContaCorrente(
  periodo: { inicio: string; fim: string },
  abertura: number,
  movimentos: readonly MovimentoExtratoSintetico[]
): LinhaContaCorrenteSintetica[] {
  const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
  let saldo = emCentavos(abertura)
  const linhas: LinhaContaCorrenteSintetica[] = [{ data: d(periodo.inicio), descricao: 'Saldo Anterior', valor: null, saldo: abertura }]
  for (const m of movimentos) {
    saldo += emCentavos(m.valor)
    linhas.push({ data: d(m.data), descricao: m.descricao, valor: m.valor, saldo: saldo / 100 })
  }
  linhas.push({ data: d(periodo.fim), descricao: 'Saldo Final + Rendimento Provisionado de Saldo Remunerado', valor: '-', saldo: saldo / 100 })
  return linhas
}

export interface OpcaoBtgSintetica {
  codigo: string
  ativoRef: string
  qtde: number
  precoExercicio: number
  dataExercicio: Date
  tipo: 'Call' | 'Put'
  posicao: 'vendida' | 'comprada'
  premio: number
  valorMercado: number
}

export interface SumarioSintetico {
  /** Duas datas de coluna, ex.: ['28/02/26', '31/03/26']. */
  datas: [string, string]
  /** [mercado, [bruto anterior, líquido anterior, bruto atual, líquido atual]] */
  mercados: Array<[string, [number, number, number, number]]>
}

export interface AluguelSintetico {
  codigo: string
  qtde: number
  posicao: 'Doador' | 'Tomador'
  valorContratado: number
  resultado: number | '-'
}

export interface PlanoPrevidenciaSintetico {
  aba: 'Previdência Externa' | 'Previdência Individual'
  certificado: string
  produto: string
  fundo: string
  cnpj?: string
  dataReferencia: Date
  quantidadeCotas: number
  cotacaoAtual: number
  saldoBruto: number
}

interface OpcoesBtgSintetico {
  /** Aba "Sumario" (duas colunas de data, bruto e líquido). */
  sumario?: SumarioSintetico
  /** Bloco "Posição > Ações | Aluguel" da aba "Renda Variavel". */
  aluguel?: AluguelSintetico[]
  /** Bloco "Posição" da Conta Corrente (data e valor financeiro). Exige `incluirContaCorrente`. */
  saldoPosicaoContaCorrente?: { data: Date; valor: number }
  /** Bloco "Posição > Opções" da aba "Renda Variavel" (omitido por padrão). */
  opcoesBtg?: OpcaoBtgSintetica[]
  /** Planos das abas "Previdência Externa/Individual" (omitidas por padrão: conta sem plano não tem a aba). */
  planosPrevidencia?: PlanoPrevidenciaSintetico[]
  /** Capa (aba "Capa") com conta, período e emissão. */
  capa?: CapaSintetica
  /** Aba "Conta Corrente" opcional; omitida por padrão (nem todo teste precisa dela). */
  incluirContaCorrente?: boolean
  linhasContaCorrente?: LinhaContaCorrenteSintetica[]
  tituloContaCorrente?: string
  omitirBlocoMovimentacoes?: boolean
  incluirPosicao?: boolean
  incluirReceita?: boolean
  linhasPosicao?: LinhaPosicaoSintetica[]
  linhasTransito?: LinhaTransitoSintetica[]
  /** Permite forçar um título de conteúdo diferente do esperado, para testes negativos. */
  tituloRendaVariavel?: string
  /** Permite omitir a aba "Renda Variavel" inteira, para testes negativos. */
  omitirAbaRendaVariavel?: boolean
  /** Bloco "Movimentação > Ações" da aba "Renda Variavel" (omitido por padrão). */
  movimentacaoAcoes?: LinhaMovimentacaoAcoesSintetica[]
  /** Cabeçalho alternativo do bloco "Movimentação > Ações", para testes negativos. */
  cabecalhoMovimentacaoAcoes?: readonly string[]
  /** Fase 3 — aba "Renda Fixa" opcional; omitida por padrão (nem todo teste precisa dela). */
  incluirRendaFixa?: boolean
  linhasRendaFixa?: LinhaRendaFixaSintetica[]
  tituloRendaFixa?: string
  /** Fase 3 — aba "Fundos" opcional; omitida por padrão. */
  incluirFundos?: boolean
  linhasFundos?: LinhaFundoSintetica[]
  tituloFundos?: string
  /** Blocos "Rentabilidade"/"Movimentações" da aba "Fundos" (exige `incluirFundos`). */
  retornosFundos?: RetornoFundoSintetico[]
}

const LINHA_RENDA_FIXA_PADRAO: LinhaRendaFixaSintetica = {
  classeAtivo: 'Debênture',
  emissor: 'EMISSOR TESTE S.A',
  ativo: 'DEB-TEST01',
  emissao: new Date(Date.UTC(2023, 4, 14)),
  vencimento: new Date(Date.UTC(2043, 4, 14)),
  liquidez: 'Não',
  diasCarenciaLiquidez: '-',
  dataInicialLiquidez: '-',
  taxa: 'IPCA + 8,20%',
  quantidade: 20,
  preco: 1316.63,
  saldoBruto: 26332.66
}

const LINHA_FUNDO_PADRAO: LinhaFundoSintetica = {
  nomeAtivo: 'FUNDO TESTE - Classe CNPJ: 00.000.000/0001-00',
  dataReferencia: new Date(Date.UTC(2026, 2, 30)),
  saldoLiquidoAnterior: 1023.44,
  quantidadeCotas: 100,
  cotacaoAtual: 10.2907589,
  saldoBruto: 1029.08,
  provisaoIr: 3.65,
  provisaoIof: '-',
  saldoLiquido: 1025.43,
  variacaoNominal: 1.99
}

const LINHA_POSICAO_PADRAO: LinhaPosicaoSintetica = {
  codigo: 'TEST3',
  acao: 'EMPRESA TESTE ON NM',
  qtde: 100,
  precoFechamento: 10.5,
  precoMedio: 9.2,
  saldoBruto: 1050
}

const LINHA_TRANSITO_PADRAO: LinhaTransitoSintetica = {
  data: new Date(Date.UTC(2026, 2, 15)),
  descricao: 'DIVIDENDOS - EMPRESA TESTE ON NM',
  valor: 12.34
}

/** Planilha sintética com a assinatura estrutural do BTG — nenhum dado real. */
export async function construirBtgSintetico(opcoes: OpcoesBtgSintetico = {}): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()

  if (!opcoes.omitirAbaRendaVariavel) {
    const rv = workbook.addWorksheet(SHEET_RENDA_VARIAVEL)
    rv.getCell('B2').value = opcoes.tituloRendaVariavel ?? TITULO_SHEET_RENDA_VARIAVEL

    if (opcoes.incluirPosicao ?? true) {
      rv.getCell('B4').value = 'Posição'
      rv.getCell('B5').value = BANNER_POSICAO_ACOES
      CABECALHO_POSICAO_ACOES.forEach((rotulo, i) => {
        rv.getCell(6, 2 + i).value = rotulo
      })
      const linhas = opcoes.linhasPosicao ?? [LINHA_POSICAO_PADRAO]
      let linha = 7
      for (const l of linhas) {
        rv.getCell(linha, 2).value = l.codigo
        rv.getCell(linha, 3).value = l.acao
        rv.getCell(linha, 4).value = l.qtde
        rv.getCell(linha, 5).value = l.precoFechamento
        rv.getCell(linha, 6).value = l.precoMedio
        rv.getCell(linha, 7).value = l.saldoBruto
        linha++
      }
      rv.getCell(linha, 2).value = 'Total em Ações R$'
      rv.getCell(linha, 7).value = linhas.reduce((s, l) => s + l.saldoBruto, 0)
    }

    if (opcoes.movimentacaoAcoes) {
      let linha = rv.rowCount + 3
      rv.getCell(linha, 2).value = 'Movimentação'
      rv.getCell(linha + 1, 2).value = BANNER_MOVIMENTACAO_ACOES
      ;(opcoes.cabecalhoMovimentacaoAcoes ?? CABECALHO_MOVIMENTACAO_ACOES).forEach((rotulo, i) => {
        rv.getCell(linha + 2, 2 + i).value = rotulo
      })
      linha += 3
      for (const m of opcoes.movimentacaoAcoes) {
        rv.getCell(linha, 2).value = m.data
        rv.getCell(linha, 3).value = m.transacao
        rv.getCell(linha, 4).value = m.codigo
        rv.getCell(linha, 5).value = m.qtde ?? 100
        rv.getCell(linha, 6).value = '-'
        rv.getCell(linha, 7).value = m.valorBruto ?? m.valorLiquido
        rv.getCell(linha, 8).value = '-'
        rv.getCell(linha, 9).value = m.valorLiquido
        linha++
      }
      rv.getCell(linha, 2).value = 'Total de Compras'
    }

    if (opcoes.aluguel) {
      let linha = rv.rowCount + 3
      rv.getCell(linha, 2).value = 'Posição > Ações | Aluguel'
      ;['Código', 'Qtde.', 'Posição', 'Preço de Referência R$', 'Valor Contratado R$', 'Data Operação', 'Data Vencimento', 'Taxa Ano %', 'IR R$', 'Valor Repasse R$', 'Result. Acum. Líq.  R$'].forEach((rotulo, i) => {
        rv.getCell(linha + 1, 2 + i).value = rotulo
      })
      linha += 2
      for (const a of opcoes.aluguel) {
        rv.getCell(linha, 2).value = a.codigo
        rv.getCell(linha, 3).value = a.qtde
        rv.getCell(linha, 4).value = a.posicao
        rv.getCell(linha, 6).value = a.valorContratado
        rv.getCell(linha, 12).value = a.resultado
        linha++
      }
      rv.getCell(linha, 2).value = 'Total em Aluguel de Ações R$'
      rv.getCell(linha, 6).value = opcoes.aluguel.reduce((t, a) => t + a.valorContratado, 0)
      rv.getCell(linha, 12).value = Math.round(opcoes.aluguel.reduce((t, a) => t + (typeof a.resultado === 'number' ? a.resultado : 0), 0) * 100) / 100
    }

    if (opcoes.opcoesBtg) {
      let linha = rv.rowCount + 3
      rv.getCell(linha, 2).value = 'Posição > Opções'
      ;['Código', 'Ativo Ref.', 'Qtde.', 'Preço Exercício R$', 'Data Exercício R$', 'Tipo', 'Posição', 'Prêmio Mercado R$', 'Valor de Mercado R$', 'Preço de Prêmio R$'].forEach((rotulo, i) => {
        rv.getCell(linha + 1, 2 + i).value = rotulo
      })
      linha += 2
      for (const o of opcoes.opcoesBtg) {
        ;[o.codigo, o.ativoRef, o.qtde, o.precoExercicio, o.dataExercicio, o.tipo, o.posicao, o.premio, o.valorMercado, '-'].forEach((v, i) => {
          rv.getCell(linha, 2 + i).value = v as ExcelJS.CellValue
        })
        linha++
      }
      rv.getCell(linha, 2).value = 'Total em Opções R$'
      rv.getCell(linha, 3).value = opcoes.opcoesBtg.reduce((t, o) => t + o.valorMercado, 0)
    }
  }

  if (opcoes.incluirReceita ?? true) {
    const vt = workbook.addWorksheet(SHEET_VALORES_EM_TRANSITO)
    vt.getCell('B2').value = 'Valores em Trânsito'
    vt.getCell('B4').value = BANNER_VALORES_TRANSITO_RENDA_VARIAVEL
    CABECALHO_VALORES_TRANSITO.forEach((rotulo, i) => {
      vt.getCell(6, 2 + i).value = rotulo
    })
    const linhas = opcoes.linhasTransito ?? [LINHA_TRANSITO_PADRAO]
    let linha = 7
    for (const l of linhas) {
      vt.getCell(linha, 2).value = l.data
      vt.getCell(linha, 3).value = l.descricao
      vt.getCell(linha, 4).value = l.valor
      linha++
    }
    vt.getCell(linha, 2).value = 'Total'
    vt.getCell(linha, 4).value = linhas.reduce((s, l) => s + l.valor, 0)
  }

  if (opcoes.incluirRendaFixa) {
    const rf = workbook.addWorksheet(SHEET_RENDA_FIXA)
    rf.getCell('B2').value = opcoes.tituloRendaFixa ?? TITULO_SHEET_RENDA_FIXA
    rf.getCell('B4').value = 'Posições'

    const linhasPorClasse = new Map<string, LinhaRendaFixaSintetica[]>()
    for (const l of opcoes.linhasRendaFixa ?? [LINHA_RENDA_FIXA_PADRAO]) {
      if (!linhasPorClasse.has(l.classeAtivo)) linhasPorClasse.set(l.classeAtivo, [])
      linhasPorClasse.get(l.classeAtivo)!.push(l)
    }

    let linha = 6
    for (const [classeAtivo, linhasClasse] of linhasPorClasse) {
      rf.getCell(linha, 2).value = `Posição > ${classeAtivo}`
      linha++
      CABECALHO_POSICAO_RENDA_FIXA.forEach((rotulo, i) => {
        rf.getCell(linha, 2 + i).value = rotulo
      })
      linha++
      for (const l of linhasClasse) {
        rf.getCell(linha, 2).value = l.emissor
        rf.getCell(linha, 3).value = l.ativo
        rf.getCell(linha, 4).value = l.emissao
        rf.getCell(linha, 5).value = l.vencimento
        rf.getCell(linha, 6).value = l.liquidez
        rf.getCell(linha, 7).value = l.diasCarenciaLiquidez
        rf.getCell(linha, 8).value = l.dataInicialLiquidez
        rf.getCell(linha, 9).value = l.taxa
        rf.getCell(linha, 10).value = l.quantidade
        rf.getCell(linha, 11).value = l.preco
        rf.getCell(linha, 12).value = l.saldoBruto
        linha++
      }
      rf.getCell(linha, 2).value = 'Total'
      rf.getCell(linha, 12).value = linhasClasse.reduce((s, l) => s + l.saldoBruto, 0)
      linha += 2 // linha em branco entre blocos, mesmo espaçamento observado no documento real
    }
  }

  if (opcoes.incluirFundos) {
    const fd = workbook.addWorksheet(SHEET_FUNDOS)
    fd.getCell('B2').value = opcoes.tituloFundos ?? TITULO_SHEET_FUNDOS
    fd.getCell('B4').value = 'Posições'
    fd.getCell('B6').value = BANNER_POSICAO_FUNDOS
    fd.getCell(8, 2).value = 'Data Referência'
    fd.getCell(8, 3).value = 'Saldo Líquido R$ 28/02/26' // rótulo dinâmico real — só o prefixo é exigido pelo parser
    fd.getCell(8, 4).value = 'Quantidade de Cotas'
    fd.getCell(8, 5).value = 'Cotação Atual R$'
    fd.getCell(8, 6).value = 'Saldo Bruto R$'
    fd.getCell(8, 7).value = 'Provisão de IR R$'
    fd.getCell(8, 8).value = 'Provisão de IOF R$'
    fd.getCell(8, 9).value = 'Saldo Líquido R$'
    fd.getCell(8, 10).value = 'Variação Nominal R$'

    const linhas = opcoes.linhasFundos ?? [LINHA_FUNDO_PADRAO]
    let linha = 9
    for (const l of linhas) {
      fd.getCell(linha, 2).value = l.nomeAtivo
      linha++
      fd.getCell(linha, 2).value = l.dataReferencia
      fd.getCell(linha, 3).value = l.saldoLiquidoAnterior
      fd.getCell(linha, 4).value = l.quantidadeCotas
      fd.getCell(linha, 5).value = l.cotacaoAtual
      fd.getCell(linha, 6).value = l.saldoBruto
      fd.getCell(linha, 7).value = l.provisaoIr
      fd.getCell(linha, 8).value = l.provisaoIof
      fd.getCell(linha, 9).value = l.saldoLiquido
      fd.getCell(linha, 10).value = l.variacaoNominal
      linha++
    }
    linha++ // linha em branco antes do total, mesmo espaçamento observado no documento real
    fd.getCell(linha, 2).value = 'Total em fundos'
    fd.getCell(linha, 6).value = linhas.reduce((s, l) => s + l.saldoBruto, 0)

    if (opcoes.retornosFundos) {
      linha += 3
      fd.getCell(linha, 2).value = 'Rentabilidade'
      linha += 2
      ;['Fundo', 'Benchmark', 'Fundo Mês %', 'Benchmark Mês %', 'Fundo Ano %', 'Benchmark Ano %', 'Fundo 12 meses %', 'Benchmark 12 meses %'].forEach((r, i) => {
        fd.getCell(linha, 2 + i).value = r
      })
      linha++
      for (const r of opcoes.retornosFundos) {
        const valores = [r.fundo, r.benchmark, r.mes[0], r.mes[1], r.ano[0], r.ano[1], r.dozeMeses[0], r.dozeMeses[1]]
        valores.forEach((v, i) => {
          fd.getCell(linha, 2 + i).value = v
        })
        linha++
      }
      linha += 2
      fd.getCell(linha, 2).value = 'Movimentações'
      linha += 2
      for (const r of opcoes.retornosFundos) {
        if (!r.movimentacoes) continue
        fd.getCell(linha, 2).value = `Movimentação > ${r.fundo} - Classe CNPJ: 00.000.000/0001-00`
        linha++
        ;['Data', 'Transação', 'Quantidade de Cotas', 'Valor da Cota R$', 'Valor Bruto R$', 'IR R$', 'IOF R$', 'Valor Líquido R$'].forEach((c, i) => {
          fd.getCell(linha, 2 + i).value = c
        })
        linha++
        fd.getCell(linha, 2).value = 'Total de Aplicações'
        fd.getCell(linha, 9).value = r.movimentacoes.aplicacoes
        linha++
        fd.getCell(linha, 2).value = 'Total de Resgates'
        fd.getCell(linha, 9).value = r.movimentacoes.resgates
        linha += 2
      }
    }
  }

  if (opcoes.sumario) {
    const sm = workbook.addWorksheet('Sumario')
    sm.getCell('B2').value = 'Sumário'
    sm.getCell('B4').value = 'Distribuição'
    sm.getCell(6, 2).value = 'Mercados'
    const [d0, d1] = opcoes.sumario.datas
    ;[`Saldo Bruto R$ ${d0}`, `Saldo Líquido R$ ${d0}`, `Saldo Bruto R$ ${d1}`, `Saldo Líquido R$ ${d1}`].forEach((r, i) => { sm.getCell(6, 3 + i).value = r })
    let linha = 7
    const tot = [0, 0, 0, 0]
    for (const [nome, v] of opcoes.sumario.mercados) {
      sm.getCell(linha, 2).value = nome
      v.forEach((x, i) => { sm.getCell(linha, 3 + i).value = x; tot[i] = Math.round(((tot[i] ?? 0) + x) * 100) / 100 })
      linha++
    }
    sm.getCell(linha, 2).value = 'Total'
    tot.forEach((x, i) => { sm.getCell(linha, 3 + i).value = x })
  }

  for (const aba of ['Previdência Externa', 'Previdência Individual'] as const) {
    const planos = (opcoes.planosPrevidencia ?? []).filter((p) => p.aba === aba)
    if (planos.length === 0) continue
    const ws = workbook.addWorksheet(aba)
    ws.getCell('B2').value = aba
    ws.getCell('B4').value = 'Posições'
    let linha = 6
    for (const p of planos) {
      ws.getCell(linha, 2).value = `Plano > ${p.certificado}/${p.produto}`
      ws.getCell(linha + 1, 2).value = 'N° Cert.'
      ws.getCell(linha + 1, 3).value = 'Produto'
      ws.getCell(linha + 2, 2).value = p.certificado
      ws.getCell(linha + 2, 3).value = p.produto
      ws.getCell(linha + 5, 2).value = `Posição > ${p.certificado}/${p.produto}`
      const cab = aba === 'Previdência Individual' ? ['Fundo', 'CNPJ', 'Data Referência', 'Quantidade de Cotas', 'Cotação Atual R$', 'Saldo Bruto R$'] : ['Fundo', 'Data Referência', 'Quantidade de Cotas', 'Cotação Atual R$', 'Saldo Bruto R$']
      cab.forEach((r, i) => { ws.getCell(linha + 6, 2 + i).value = r })
      const dados = aba === 'Previdência Individual' ? [p.fundo, p.cnpj ?? '', p.dataReferencia, p.quantidadeCotas, p.cotacaoAtual, p.saldoBruto] : [p.fundo, p.dataReferencia, p.quantidadeCotas, p.cotacaoAtual, p.saldoBruto]
      dados.forEach((v, i) => { ws.getCell(linha + 7, 2 + i).value = v })
      if (aba === 'Previdência Individual') { ws.getCell(linha + 8, 2).value = 'Total'; ws.getCell(linha + 8, 7).value = p.saldoBruto }
      linha += 10
    }
    ws.getCell(linha, 2).value = 'Rentabilidade'
  }

  if (opcoes.incluirContaCorrente) {
    const cc = workbook.addWorksheet(SHEET_CONTA_CORRENTE)
    cc.getCell('B2').value = opcoes.tituloContaCorrente ?? TITULO_SHEET_CONTA_CORRENTE
    cc.getCell('B4').value = 'Posição'
    if (opcoes.saldoPosicaoContaCorrente) {
      cc.getCell('B6').value = 'Data'
      cc.getCell('C6').value = 'Valor financeiro R$'
      cc.getCell('B7').value = opcoes.saldoPosicaoContaCorrente.data
      cc.getCell('C7').value = opcoes.saldoPosicaoContaCorrente.valor
    }
    if (!opcoes.omitirBlocoMovimentacoes) {
      cc.getCell('B10').value = BANNER_MOVIMENTACOES_CONTA_CORRENTE
      CABECALHO_MOVIMENTACOES_CONTA_CORRENTE.forEach((rotulo, i) => {
        cc.getCell(12, 2 + i).value = rotulo
      })
      let linha = 13
      for (const l of opcoes.linhasContaCorrente ?? []) {
        cc.getCell(linha, 2).value = l.data
        cc.getCell(linha, 3).value = l.descricao
        cc.getCell(linha, 4).value = l.valor
        cc.getCell(linha, 5).value = l.saldo ?? 0
        linha++
      }
      const movimentos = (opcoes.linhasContaCorrente ?? []).map((l) => l.valor).filter((v): v is number => typeof v === 'number')
      cc.getCell(linha, 2).value = 'Total de Créditos'
      cc.getCell(linha, 4).value = Math.round(movimentos.filter((v) => v > 0).reduce((t, v) => t + v, 0) * 100) / 100
      cc.getCell(linha + 1, 2).value = 'Total de Débitos'
      cc.getCell(linha + 1, 4).value = Math.round(movimentos.filter((v) => v < 0).reduce((t, v) => t + v, 0) * 100) / 100
    }
  }

  if (opcoes.capa) {
    const capa = workbook.addWorksheet('Capa')
    capa.getCell('C4').value = 'Extrato da Conta Investimento'
    capa.getCell('C12').value = `Período de ${opcoes.capa.periodoInicio} a ${opcoes.capa.periodoFim}`
    capa.getCell('C14').value = `Emitido em ${opcoes.capa.emitidoEm}`
    if (opcoes.capa.titular) capa.getCell('C17').value = opcoes.capa.titular
    capa.getCell('C21').value = `Banco: ${opcoes.capa.banco}`
    capa.getCell('C22').value = `Agência: ${opcoes.capa.agencia}`
    capa.getCell('C23').value = `Conta Controle: ${opcoes.capa.conta}`
  }

  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}

/**
 * Corrompe deliberadamente uma célula de dados (para testar falha isolada
 * de uma capacidade sem afetar a outra) — não representa um caso real
 * observado, só exercita o caminho defensivo de campo inesperado.
 */
export async function corromperCelula(
  bytes: Uint8Array,
  sheet: string,
  linha: number,
  coluna: number,
  valor: unknown
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(Buffer.from(bytes) as never)
  const ws = workbook.getWorksheet(sheet)
  if (!ws) throw new Error(`aba ${sheet} não encontrada na fixture`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- valor de teste deliberadamente fora do tipo esperado
  ws.getCell(linha, coluna).value = valor as any
  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}
