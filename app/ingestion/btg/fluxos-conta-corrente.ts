import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type {
  LinhaFluxoIgnorada,
  MeioFluxoContaBtg,
  MotivoLinhaFluxoIgnorada,
  RegistroExtraidoFluxoContaBtg,
  ResultadoExtracaoFluxosContaBtg
} from '../../domain/registro-extraido.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import { normalizarNomeProva } from '../../domain/prova-transferencia-propria.js'
import { lerNomeTitularCapa } from './escopo-conta-corrente.js'
import {
  BANNER_MOVIMENTACOES_CONTA_CORRENTE,
  CABECALHO_MOVIMENTACOES_CONTA_CORRENTE,
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  SHEET_CONTA_CORRENTE,
  TITULO_SHEET_CONTA_CORRENTE,
  localizarBloco,
  normalizarDataBtg,
  normalizarTexto
} from './estrutura.js'

/**
 * Formas de descrição observadas nos extratos reais (Fev–Abr/2026) para movimentos que cruzam a
 * fronteira da conta. Conjunto FECHADO ancorado no início da descrição — nunca "contém a palavra".
 * `CONTA REMUNERADA - RESGATE REMUNERAÇÃO` (rendimento do saldo) não casa com nenhuma: o prefixo
 * numérico + "RESGATE DE COTAS NO FUNDO" é o que identifica resgate de fundo.
 */
const FORMAS_FLUXO: ReadonlyArray<{ padrao: RegExp; meio: MeioFluxoContaBtg }> = [
  { padrao: /^TRANSFERÊNCIA A CRÉDITO VIA PIX(\s|$)/, meio: 'pix' },
  { padrao: /^DÉBITO EM C\/C VIA CIP(\s|$)/, meio: 'cip' },
  { padrao: /^ENVIO TRANSFERÊNCIA - /, meio: 'transferencia-btg-envio' },
  { padrao: /^RECEBIMENTO TRANSFERÊNCIA - /, meio: 'transferencia-btg-recebimento' },
  { padrao: /^\d+ - AQUISICAO DE COTAS NO FUNDO /, meio: 'fundo-aplicacao' },
  { padrao: /^\d+ - RESGATE DE COTAS NO FUNDO /, meio: 'fundo-resgate' },
  { padrao: /^EMISSAO - /, meio: 'renda-fixa-emissao' }
]

export type ClassificacaoDescricaoFluxo =
  | { situacao: 'fluxo'; meio: MeioFluxoContaBtg }
  | { situacao: 'ignorada'; motivo: MotivoLinhaFluxoIgnorada }
  | { situacao: 'irrelevante' }

/**
 * Classificação puramente estrutural da descrição. `irrelevante` = nada a ver com fronteira (bolsa,
 * taxas, rendimento do saldo, proventos...): nunca listado. `ignorada` = tem cara de fluxo de
 * fronteira mas a forma não foi observada: fica fora, SEMPRE com motivo explícito — nunca promovida
 * nem perdida em silêncio.
 */
export function classificarDescricaoFluxo(descricao: string): ClassificacaoDescricaoFluxo {
  const d = descricao.normalize('NFC')
  for (const { padrao, meio } of FORMAS_FLUXO) {
    if (padrao.test(d)) return { situacao: 'fluxo', meio }
  }
  if (/\b(PIX|TED|CIP|DOC)\b|TRANSFER[ÊE]NCIA/.test(d)) return { situacao: 'ignorada', motivo: 'forma-fluxo-nao-reconhecida' }
  if (!d.startsWith('CONTA REMUNERADA') && /^(\d+ - )?(RESGATE|VENCIMENTO|APLICA)/.test(d)) {
    return { situacao: 'ignorada', motivo: 'forma-renda-fixa-nao-observada' }
  }
  return { situacao: 'irrelevante' }
}

/** Só o ativo (fundo/emissão); PIX, CIP e transferências levam nome de pessoa na descrição e nunca o expõem. */
function detalheDoAtivo(meio: MeioFluxoContaBtg, descricao: string): string | null {
  if (meio === 'fundo-aplicacao' || meio === 'fundo-resgate') {
    return /^\d+ - (?:AQUISICAO|RESGATE) DE COTAS NO FUNDO (.+)$/.exec(descricao)?.[1]?.trim() ?? null
  }
  if (meio === 'renda-fixa-emissao') return descricao.replace(/^EMISSAO - /, '').trim() || null
  return null
}

/** Contraparte nomeada de um PIX/CIP: tudo depois do primeiro " - " da descrição. `null` quando a descrição não segue o molde. */
function contraparteDaDescricao(meio: MeioFluxoContaBtg, descricao: string): string | null {
  if (meio !== 'pix' && meio !== 'cip') return null
  const m = /^(?:TRANSFERÊNCIA A CRÉDITO VIA PIX|DÉBITO EM C\/C VIA CIP) - (.+)$/.exec(descricao.normalize('NFC'))
  return m ? m[1]!.trim() : null
}

/** Contraparte nomeada de qualquer movimento de transferência (PIX, CIP, envio/recebimento BTG), só para derivar o fingerprint na importação — o nome nunca é persistido. */
function contraparteNomeadaDaDescricao(meio: MeioFluxoContaBtg, descricao: string): string | null {
  const d = descricao.normalize('NFC')
  const nome =
    meio === 'pix' || meio === 'cip'
      ? contraparteDaDescricao(meio, d)
      : meio === 'transferencia-btg-envio' || meio === 'transferencia-btg-recebimento'
        ? (/^(?:ENVIO|RECEBIMENTO) TRANSFERÊNCIA - (.+)$/.exec(d)?.[1]?.trim() ?? null)
        : null
  return nome === null || nome === '' ? null : nome
}

function valorMovimentoNaoNulo(valor: unknown): number {
  if (typeof valor === 'number' && Number.isFinite(valor) && valor !== 0) return valor
  throw new CampoInesperadoBtgError('valor em formato inesperado na Conta Corrente (esperado número diferente de zero)')
}

/**
 * Extrai a capacidade `fluxos-conta` da aba "Conta Corrente > Movimentações": só EVIDÊNCIA
 * DOCUMENTAL de movimentos de fronteira, na ordem do documento, com proveniência de linha. Não recebe
 * nome de arquivo, nunca produz titular e nunca atribui semântica financeira ao movimento.
 */
export async function extrairFluxosContaCorrenteBtg(bytes: Uint8Array): Promise<ResultadoExtracaoFluxosContaBtg> {
  return (await extrairFluxosContaCorrenteBtgComContrapartes(bytes)).resultado
}

/**
 * Mesma extração, mais o nome normalizado da contraparte de cada movimento de transferência, por linha do documento. Existe só para quem tem a chave da instalação derivar o
 * fingerprint (HMAC) na importação: o nome em si NÃO faz parte do registro extraído nem é persistido.
 */
export async function extrairFluxosContaCorrenteBtgComContrapartes(bytes: Uint8Array): Promise<{ resultado: ResultadoExtracaoFluxosContaBtg; contrapartePorLinha: ReadonlyMap<number, string> }> {
  const contrapartePorLinha = new Map<number, string>()
  const workbook = await carregarWorkbook(bytes)
  const worksheet = workbook.getWorksheet(SHEET_CONTA_CORRENTE)
  if (!worksheet) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_CONTA_CORRENTE}" ausente`)
  }
  if (normalizarTexto(valorCelula(worksheet.getRow(2).getCell(2).value)) !== TITULO_SHEET_CONTA_CORRENTE) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_CONTA_CORRENTE}" sem o título de conteúdo esperado`)
  }
  const bloco = localizarBloco(worksheet, BANNER_MOVIMENTACOES_CONTA_CORRENTE, CABECALHO_MOVIMENTACOES_CONTA_CORRENTE, 2, 4)
  if (!bloco) {
    throw new CapacidadeNaoEncontradaError(`bloco "${BANNER_MOVIMENTACOES_CONTA_CORRENTE}" não encontrado`)
  }

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const nomeTitular = lerNomeTitularCapa(workbook)
  const titularNormalizado = nomeTitular === null ? null : normalizarNomeProva(nomeTitular)
  const registros: RegistroExtraidoFluxoContaBtg[] = []
  const ignorados: LinhaFluxoIgnorada[] = []

  for (let linha = bloco.linhaInicioDados; linha <= worksheet.rowCount; linha++) {
    const row = worksheet.getRow(linha)
    const dataBruta = valorCelula(row.getCell(2).value)
    const descricao = normalizarTexto(valorCelula(row.getCell(3).value))

    if ((dataBruta === null || dataBruta === undefined || dataBruta === '') && descricao === '') continue
    if (typeof dataBruta === 'string') {
      if (dataBruta.trim().toLowerCase().startsWith('total')) break
      throw new CampoInesperadoBtgError('texto inesperado na coluna Data da Conta Corrente')
    }

    const classificacao = classificarDescricaoFluxo(descricao)
    if (classificacao.situacao === 'irrelevante') continue

    const provenancia = { aba: SHEET_CONTA_CORRENTE, linha }
    if (classificacao.situacao === 'ignorada') {
      ignorados.push({ provenancia, motivo: classificacao.motivo })
      continue
    }

    const valor = valorMovimentoNaoNulo(valorCelula(row.getCell(4).value))
    const contraparte = titularNormalizado === null ? null : contraparteDaDescricao(classificacao.meio, descricao)
    const contraparteNomeada = contraparteNomeadaDaDescricao(classificacao.meio, descricao)
    if (contraparteNomeada !== null) contrapartePorLinha.set(linha, normalizarNomeProva(contraparteNomeada))
    registros.push({
      documentoFisicoId,
      provenancia,
      detalheAtivo: detalheDoAtivo(classificacao.meio, descricao),
      meio: classificacao.meio,
      data: normalizarDataBtg(dataBruta),
      sentido: valor > 0 ? 'entrada' : 'saida',
      valor: Math.abs(valor),
      ...(contraparte === null ? {} : { contraparteEhTitular: normalizarNomeProva(contraparte) === titularNormalizado })
    })
  }

  return { resultado: { documentoFisicoId, registros, ignorados }, contrapartePorLinha }
}
