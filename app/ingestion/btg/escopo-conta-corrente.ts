import { createHash, createHmac } from 'node:crypto'
import { paraDinheiro } from '../../domain/dinheiro.js'
import { hmacDeNome, normalizarNomeProva, textoVarianteCpf, variantesDoTitular, variantesPalavrasDoTitular } from '../../domain/prova-transferencia-propria.js'
import type { DiaExtratoConta, EscopoExtratoContaCorrente } from '../../domain/escopo-extrato-conta.js'
import { carregarWorkbook, valorCelula } from '../shared/workbook.js'
import {
  BANNER_MOVIMENTACOES_CONTA_CORRENTE,
  CABECALHO_MOVIMENTACOES_CONTA_CORRENTE,
  CampoInesperadoBtgError,
  CapacidadeNaoEncontradaError,
  SHEET_CONTA_CORRENTE,
  TITULO_SHEET_CONTA_CORRENTE,
  localizarBloco,
  normalizarTexto
} from './estrutura.js'

/**
 * Escopo do extrato da Conta Corrente BTG.
 * Lê SÓ campos estruturados do próprio documento — Capa (agência,
 * conta controle, período, emissão) e a tabela de movimentações. Nunca usa
 * nome de arquivo, `mtime`, ordem de importação nem titular. Agência e
 * conta existem em claro apenas dentro desta função: o resultado carrega só o
 * HMAC (chave da instalação), então nenhum dado pessoal é persistido.
 *
 * Estrutura ausente/ilegível (Capa sem rótulo, número de contas ambíguo,
 * bloco sem cabeçalho) → erro explícito. Violação de integridade interna
 * (corrente de saldo, marcadores, datas fora do período) NÃO é erro: vira
 * `integridade.bloqueantes` e o documento é preservado como `rejeitado`.
 */

const MIN_BYTES_CHAVE = 16

export interface CampoCapa {
  agencia: string
  conta: string
  periodoInicio: string
  periodoFim: string
  emitidoEm: string
}

function anoDeDoisDigitos(yy: string): string {
  return String(2000 + Number(yy))
}

export function lerCapa(workbook: Awaited<ReturnType<typeof carregarWorkbook>>): CampoCapa {
  const capa = workbook.getWorksheet('Capa') ?? workbook.worksheets[0]
  if (!capa) throw new CapacidadeNaoEncontradaError('aba de Capa ausente')

  const achados: Record<string, string[]> = { agencia: [], conta: [], periodo: [], emissao: [] }
  const periodo: string[] = []
  const emissao: string[] = []
  const limite = Math.min(capa.rowCount, 80)
  for (let linha = 1; linha <= limite; linha++) {
    capa.getRow(linha).eachCell((celula) => {
      const texto = normalizarTexto(valorCelula(celula.value))
      let m: RegExpExecArray | null
      if ((m = /^Agência:\s*(.+)$/.exec(texto))) achados['agencia']!.push(m[1]!)
      else if ((m = /^Conta Controle:\s*(.+)$/.exec(texto))) achados['conta']!.push(m[1]!)
      else if ((m = /^Período de (\d{2})\/(\d{2})\/(\d{2}) a (\d{2})\/(\d{2})\/(\d{2})$/.exec(texto))) {
        periodo.push(`${anoDeDoisDigitos(m[3]!)}-${m[2]}-${m[1]}|${anoDeDoisDigitos(m[6]!)}-${m[5]}-${m[4]}`)
      } else if ((m = /^Emitido em (\d{2})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})$/.exec(texto))) {
        emissao.push(`${anoDeDoisDigitos(m[3]!)}-${m[2]}-${m[1]} ${m[4]}:${m[5]}`)
      }
    })
  }

  const unico = (lista: string[], nome: string): string => {
    if (lista.length !== 1) throw new CampoInesperadoBtgError(`Capa: "${nome}" ${lista.length === 0 ? 'ausente' : 'ambíguo'}`)
    if (lista[0]!.trim() === '') throw new CampoInesperadoBtgError(`Capa: "${nome}" vazio`)
    return lista[0]!
  }
  const [periodoInicio, periodoFim] = unico(periodo, 'período').split('|') as [string, string]
  return {
    agencia: unico(achados['agencia']!, 'agência'),
    conta: unico(achados['conta']!, 'conta controle'),
    periodoInicio,
    periodoFim,
    emitidoEm: unico(emissao, 'emissão')
  }
}

/**
 * Nome do titular da Capa — `null` quando não há exatamente UM candidato inequívoco. A Capa não rotula o nome: ele é a única célula de texto de pessoa
 * entre "Emitido em …" e "Banco: …". O nome só existe em claro dentro destas funções; quem persiste recebe apenas HMACs (`titularVariantes`).
 */
export function lerNomeTitularCapa(workbook: Awaited<ReturnType<typeof carregarWorkbook>>): string | null {
  const capa = workbook.getWorksheet('Capa') ?? workbook.worksheets[0]
  if (!capa) return null
  const limite = Math.min(capa.rowCount, 80)
  let dentro = false
  const candidatos: string[] = []
  for (let linha = 1; linha <= limite; linha++) {
    const textos: string[] = []
    capa.getRow(linha).eachCell((celula) => {
      const t = normalizarTexto(valorCelula(celula.value))
      if (t !== '') textos.push(t)
    })
    if (textos.some((t) => /^Emitido em /.test(t))) {
      dentro = true
      continue
    }
    if (textos.some((t) => /^Banco:/.test(t))) break
    if (!dentro) continue
    for (const t of textos) if (/^[\p{L}][\p{L}'. -]{4,79}$/u.test(t) && t.trim().split(/\s+/).length >= 2) candidatos.push(t)
  }
  return candidatos.length === 1 ? candidatos[0]! : null
}

/**
 * CPF do titular da Capa ("CPF: 000.000.000-00") — `null` quando não há exatamente UM CPF distinto. Existe em claro só dentro desta função: quem persiste recebe apenas o HMAC
 * (`titularVariantes`), que confirma por documento que o remetente de uma TED recebida é o titular (o nome sozinho não basta).
 */
export function lerCpfTitularCapa(workbook: Awaited<ReturnType<typeof carregarWorkbook>>): string | null {
  const capa = workbook.getWorksheet('Capa') ?? workbook.worksheets[0]
  if (!capa) return null
  const limite = Math.min(capa.rowCount, 80)
  const cpfs = new Set<string>()
  for (let linha = 1; linha <= limite; linha++) {
    capa.getRow(linha).eachCell((celula) => {
      const m = /^CPF:\s*(\d{3}\.?\d{3}\.?\d{3}-?\d{2})$/.exec(normalizarTexto(valorCelula(celula.value)))
      if (m) cpfs.add(m[1]!.replace(/\D/g, ''))
    })
  }
  return cpfs.size === 1 ? [...cpfs][0]! : null
}

function normalizarParteIdentidade(valor: string): string {
  return valor.normalize('NFC').replace(/\s+/g, ' ').trim().toUpperCase()
}

/**
 * Identificador técnico opaco da conta, dentro do namespace BTG. Deriva SÓ dos
 * identificadores estruturais da Capa — agência + conta controle. O texto do
 * campo "Banco" (apresentação), o titular e o nome do arquivo NUNCA participam:
 * uma mudança puramente textual na identificação do banco não pode transformar
 * a mesma conta em outra. A chave da instalação nunca é logada; sem ela não há
 * como reverter o valor por força bruta.
 */
export function derivarContaId(chave: Uint8Array, agencia: string, conta: string): string {
  const material = ['btg-conta-corrente', agencia, conta].map(normalizarParteIdentidade).join('|')
  return createHmac('sha256', Buffer.from(chave)).update(material).digest('hex')
}

function centavosDe(valor: unknown): number | null {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return null
  try {
    return paraDinheiro(valor).centavos
  } catch {
    return null // precisão além de centavos: tratado como não numérico (bloqueante), nunca arredondado
  }
}

function dataIso(valor: unknown): string | null {
  if (!(valor instanceof Date)) return null
  return valor.toISOString().slice(0, 10)
}

export async function extrairEscopoContaCorrenteBtg(bytes: Uint8Array, chaveIdentidadeConta: Uint8Array): Promise<EscopoExtratoContaCorrente> {
  if (chaveIdentidadeConta.length < MIN_BYTES_CHAVE) {
    throw new Error('chave de identidade da conta ausente ou curta demais')
  }
  const workbook = await carregarWorkbook(bytes)
  const aba = workbook.getWorksheet(SHEET_CONTA_CORRENTE)
  if (!aba) throw new CapacidadeNaoEncontradaError(`aba "${SHEET_CONTA_CORRENTE}" ausente`)
  if (normalizarTexto(valorCelula(aba.getRow(2).getCell(2).value)) !== TITULO_SHEET_CONTA_CORRENTE) {
    throw new CapacidadeNaoEncontradaError(`aba "${SHEET_CONTA_CORRENTE}" sem o título de conteúdo esperado`)
  }
  const bloco = localizarBloco(aba, BANNER_MOVIMENTACOES_CONTA_CORRENTE, CABECALHO_MOVIMENTACOES_CONTA_CORRENTE, 2, 4)
  if (!bloco) throw new CapacidadeNaoEncontradaError(`bloco "${BANNER_MOVIMENTACOES_CONTA_CORRENTE}" não encontrado`)

  const capa = lerCapa(workbook)
  const contaId = derivarContaId(chaveIdentidadeConta, capa.agencia, capa.conta)
  const nomeTitular = lerNomeTitularCapa(workbook)
  const cpfTitular = lerCpfTitularCapa(workbook)
  const titularVariantes = [
    ...(nomeTitular === null ? [] : variantesDoTitular(nomeTitular).map((v) => ({ hmac: hmacDeNome(chaveIdentidadeConta, v.texto), completa: v.completa }))),
    ...(nomeTitular === null ? [] : variantesPalavrasDoTitular(nomeTitular).map((texto) => ({ hmac: hmacDeNome(chaveIdentidadeConta, texto), completa: true }))),
    ...(cpfTitular === null ? [] : [{ hmac: hmacDeNome(chaveIdentidadeConta, textoVarianteCpf(cpfTitular)), completa: true }])
  ]

  interface Linha {
    data: string
    descricao: string
    movimento: number | null
    saldo: number | null
  }
  const linhas: Linha[] = []
  let totalCreditos: number | null = null
  let totalDebitos: number | null = null
  for (let n = bloco.linhaInicioDados; n <= aba.rowCount; n++) {
    const row = aba.getRow(n)
    const b = valorCelula(row.getCell(2).value)
    const descricao = normalizarTexto(valorCelula(row.getCell(3).value))
    if (typeof b === 'string') {
      const rotulo = b.trim().toLowerCase()
      if (rotulo.startsWith('total de créditos')) totalCreditos = centavosDe(valorCelula(row.getCell(4).value))
      else if (rotulo.startsWith('total de débitos')) totalDebitos = centavosDe(valorCelula(row.getCell(4).value))
      else if (rotulo.startsWith('total')) continue
      else throw new CampoInesperadoBtgError('texto inesperado na coluna Data da Conta Corrente')
      continue
    }
    const data = dataIso(b)
    if (data === null) {
      if ((b === null || b === undefined) && descricao === '') continue
      throw new CampoInesperadoBtgError('data em formato inesperado na Conta Corrente')
    }
    linhas.push({
      data,
      descricao,
      movimento: centavosDe(valorCelula(row.getCell(4).value)),
      saldo: centavosDe(valorCelula(row.getCell(5).value))
    })
  }
  if (linhas.length === 0) throw new CapacidadeNaoEncontradaError('bloco de movimentações sem linhas')

  const bloqueantes: string[] = []
  const alertas: string[] = []
  if (capa.periodoFim < capa.periodoInicio) bloqueantes.push('periodo-invertido')
  if (capa.emitidoEm.slice(0, 10) < capa.periodoFim) bloqueantes.push('emissao-anterior-ao-fim-do-periodo')

  const primeira = linhas[0]!
  const ultima = linhas[linhas.length - 1]!
  if (!primeira.descricao.startsWith('Saldo Anterior') || primeira.saldo === null) bloqueantes.push('primeira-linha-nao-e-saldo-anterior')
  if (!ultima.descricao.startsWith('Saldo Final') || ultima.saldo === null) bloqueantes.push('ultima-linha-nao-e-saldo-final')
  if (primeira.data !== capa.periodoInicio) bloqueantes.push('primeira-data-diverge-do-periodo')
  if (ultima.data !== capa.periodoFim) bloqueantes.push('ultima-data-diverge-do-periodo')

  const saldoAbertura = primeira.saldo ?? 0
  const movimentos = linhas.slice(1, -1)
  let corrente = saldoAbertura
  let correnteQuebrada = false
  let foraDoPeriodo = false
  let naoNumerica = false
  const porDia = new Map<string, number[]>()
  const textosPorDia = new Map<string, string[]>()
  for (const l of movimentos) {
    if (l.movimento === null || l.saldo === null) {
      naoNumerica = true
      continue
    }
    if (corrente + l.movimento !== l.saldo) correnteQuebrada = true
    corrente = l.saldo
    if (l.data < capa.periodoInicio || l.data > capa.periodoFim) foraDoPeriodo = true
    const lista = porDia.get(l.data) ?? []
    lista.push(l.movimento)
    porDia.set(l.data, lista)
    textosPorDia.set(l.data, [...(textosPorDia.get(l.data) ?? []), `${l.movimento}|${l.descricao.replace(/\s+/g, ' ').trim()}`])
  }
  if (naoNumerica) bloqueantes.push('movimentacao-nao-numerica')
  if (correnteQuebrada) bloqueantes.push('corrente-de-saldo-quebrada')
  if (foraDoPeriodo) bloqueantes.push('movimento-fora-do-periodo')

  const saldoFechamento = ultima.saldo ?? corrente
  if (ultima.saldo !== null && ultima.saldo !== corrente) alertas.push('rendimento-provisionado-diferente-de-zero')
  if (totalCreditos === null || totalDebitos === null) {
    alertas.push('totais-ausentes')
  } else if (totalCreditos + totalDebitos !== saldoFechamento - saldoAbertura) {
    alertas.push('totais-liquidos-divergem-da-variacao-do-saldo')
  }

  const dias: DiaExtratoConta[] = [...porDia.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([data, valores]) => {
      const ordenados = [...valores].sort((x, y) => x - y)
      return {
        data,
        quantidade: valores.length,
        liquidoCentavos: valores.reduce((s, v) => s + v, 0),
        digestValores: createHash('sha256').update(ordenados.join(',')).digest('hex').slice(0, 16),
        digestLancamentos: createHash('sha256').update(textosPorDia.get(data)!.sort().join('\n')).digest('hex').slice(0, 16)
      }
    })

  return {
    contaId,
    periodoInicio: capa.periodoInicio,
    periodoFim: capa.periodoFim,
    emitidoEm: capa.emitidoEm,
    saldoAberturaCentavos: saldoAbertura,
    saldoFechamentoCentavos: saldoFechamento,
    dias,
    integridade: { bloqueantes, alertas },
    titularVariantes
  }
}
