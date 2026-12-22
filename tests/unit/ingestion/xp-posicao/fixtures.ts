import ExcelJS from 'exceljs'
import { SHEET_XP_POSICAO } from '../../../../app/ingestion/xp-posicao/estrutura.js'

export interface LinhaFundoXpSintetica {
  nomeAtivo: string
  valorPosicao: string
  percentualAlocacao: string
  rentabilidadeLiquida: string
  rentabilidadeBruta: string
  valorAplicado: string
  valorLiquido: string
}

const LINHA_FUNDO_PADRAO: LinhaFundoXpSintetica = {
  nomeAtivo: 'Fundo Teste FIC FI RL',
  valorPosicao: 'R$ 8.021,85',
  percentualAlocacao: '100%',
  rentabilidadeLiquida: '0%',
  rentabilidadeBruta: '0%',
  valorAplicado: 'R$ 5.900,13',
  valorLiquido: 'R$ 7.980,35'
}

interface OpcoesXpSintetico {
  conta?: string
  dataPosicaoBr?: string
  titular?: string
  linhasFundo?: LinhaFundoXpSintetica[]
  /** Reproduz o bloco real "Tesouro Direto"/"Pós-Fixado" (titular B Fev-2026) — schema de colunas diferente do de Fundos. */
  incluirBlocoNaoSuportado?: boolean
  /** Bloco de classe com cabeçalho de colunas DESCONHECIDO (nenhum layout suportado) — deve ser preservado em blocosIgnorados. */
  incluirBlocoDesconhecido?: boolean
  /** Permite omitir o bloco de Fundos, para testar um documento só com blocos não suportados. */
  omitirBlocoFundo?: boolean
}

/** Planilha sintética com a assinatura estrutural real de "Posição Detalhada Histórica" XP — nenhum dado real do usuário. */
export async function construirXpPosicaoSintetico(opcoes: OpcoesXpSintetico = {}): Promise<Uint8Array> {
  const conta = opcoes.conta ?? '11491417'
  const dataPosicaoBr = opcoes.dataPosicaoBr ?? '31/03/2026'
  const titular = opcoes.titular ?? 'Titular Teste'
  const linhasFundo = opcoes.linhasFundo ?? [LINHA_FUNDO_PADRAO]

  const workbook = new ExcelJS.Workbook()
  const ws = workbook.addWorksheet(SHEET_XP_POSICAO)

  ws.getCell(1, 6).value = `Conta: ${conta} | Data da consulta: 27/08/2026 | Data da Posição Histórica: ${dataPosicaoBr}`
  ws.getCell(3, 1).value = `${titular}, este é o seu patrimônio`

  let linha = 6
  if (!opcoes.omitirBlocoFundo) {
    ws.getCell(linha, 1).value = 'Fundos de Investimentos'
    linha++
    linha++ // linha em branco, mesmo espaçamento real
    ws.getCell(linha, 1).value = '100% | Alternativos'
    ws.getCell(linha, 2).value = 'Posição'
    ws.getCell(linha, 3).value = '% Alocação'
    ws.getCell(linha, 4).value = 'Rentabilidade Líquida'
    ws.getCell(linha, 5).value = 'Rentabilidade Bruta'
    ws.getCell(linha, 6).value = 'Valor aplicado'
    ws.getCell(linha, 7).value = 'Valor líquido'
    linha++
    for (const l of linhasFundo) {
      ws.getCell(linha, 1).value = l.nomeAtivo
      ws.getCell(linha, 2).value = l.valorPosicao
      ws.getCell(linha, 3).value = l.percentualAlocacao
      ws.getCell(linha, 4).value = l.rentabilidadeLiquida
      ws.getCell(linha, 5).value = l.rentabilidadeBruta
      ws.getCell(linha, 6).value = l.valorAplicado
      ws.getCell(linha, 7).value = l.valorLiquido
      linha++
    }
    linha++ // linha em branco encerrando o bloco
  }

  if (opcoes.incluirBlocoNaoSuportado) {
    ws.getCell(linha, 1).value = 'Tesouro Direto'
    linha++
    linha++
    ws.getCell(linha, 1).value = '22% | Pós-Fixado'
    ws.getCell(linha, 2).value = 'Posição'
    ws.getCell(linha, 3).value = '% Alocação'
    ws.getCell(linha, 4).value = 'Total aplicado'
    ws.getCell(linha, 5).value = 'Qtd.'
    ws.getCell(linha, 6).value = 'Disponível'
    ws.getCell(linha, 7).value = 'Vencimento'
    linha++
    ws.getCell(linha, 1).value = 'LFT mar/2028'
    ws.getCell(linha, 2).value = 'R$ 14.400,42'
    ws.getCell(linha, 3).value = '22%'
    ws.getCell(linha, 4).value = 'R$ 0,00'
    ws.getCell(linha, 5).value = '0,78'
    ws.getCell(linha, 6).value = '0,78'
    ws.getCell(linha, 7).value = '01/03/2028'
    linha++
  }

  if (opcoes.incluirBlocoDesconhecido) {
    linha++
    ws.getCell(linha, 1).value = '10% | Classe Sintetica'
    ws.getCell(linha, 2).value = 'Posição'
    ws.getCell(linha, 3).value = 'Coluna Estranha'
    linha++
    ws.getCell(linha, 1).value = 'ATIVO DESCONHECIDO'
    ws.getCell(linha, 2).value = 'R$ 10,00'
    linha++
  }

  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}
