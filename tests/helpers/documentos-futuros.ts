import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { construirFaturaC6Sintetica, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirC6Sintetico } from '../unit/ingestion/c6/fixtures.js'

/**
 * Documentos SINTÉTICOS de meses futuros (nomes, cartões, valores e datas inventados) para testar a classificação, o aprendizado e a persistência de categorias em
 * bancos descartáveis. Os formatos seguem o layout real de cada emissor (colunas por posição no PDF, planilha cifrada no C6), nunca dado real.
 */

export const CREDENCIAL_SINTETICA = 'credencial-sintetica-futuro-0001'

/** Perfil descartável com a credencial sintética no DPAPI do usuário atual (a mesma forma em que o aplicativo a guarda). Devolve o LOCALAPPDATA anterior para restaurar. */
export function instalarCredenciaisSinteticas(raiz: string): string | undefined {
  const anterior = process.env['LOCALAPPDATA']
  process.env['LOCALAPPDATA'] = path.join(raiz, 'AppData')
  const dir = path.join(raiz, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dir, { recursive: true })
  for (const arquivo of ['c6-fatura-master.dpapi', 'c6-extrato-conta.dpapi']) {
    writeFileSync(path.join(dir, arquivo), Buffer.from(Dpapi.protectData(Buffer.from(CREDENCIAL_SINTETICA, 'utf16le'), null, 'CurrentUser')).toString('hex'), 'utf-8')
  }
  return anterior
}

const cifrar = (xlsx: Uint8Array) => new Uint8Array(officeCrypto.encrypt(Buffer.from(xlsx), { password: CREDENCIAL_SINTETICA }))

export const centavosDe = (valor: number) => Math.round(valor * 100)
const dinheiro = (c: number) => `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100).toLocaleString('pt-BR')},${String(Math.abs(c) % 100).padStart(2, '0')}`
const dois = (n: number) => String(n).padStart(2, '0')

// ---------- PDF de texto (fonte pequena, como as faturas reais, para as colunas não se fundirem) ----------
export function pdfSintetico(linhas: ReadonlyArray<{ x: number; y: number; texto: string }>, fonte = 6): Uint8Array {
  const esc = (t: string) => t.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  const conteudo = `BT\n/F1 ${fonte} Tf\n${linhas.map((l) => `1 0 0 1 ${l.x} ${l.y} Tm (${esc(l.texto)}) Tj`).join('\n')}\nET`
  const stream = Buffer.from(conteudo, 'latin1')
  const objetos: Array<string | Buffer> = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n',
    Buffer.concat([Buffer.from(`4 0 obj\n<< /Length ${stream.length} >>\nstream\n`, 'latin1'), stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]),
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n'
  ]
  const partes: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')]
  const offsets: number[] = []
  let pos = partes[0]!.length
  for (const o of objetos) {
    offsets.push(pos)
    const b = typeof o === 'string' ? Buffer.from(o, 'latin1') : o
    partes.push(b)
    pos += b.length
  }
  partes.push(Buffer.from(`xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF`, 'latin1'))
  return new Uint8Array(Buffer.concat(partes))
}

// ---------- Fatura Santander ----------
export interface LinhaSantander { data: string; descricao: string; valor: number; parcela?: string }
export interface CartaoSantander { titular: string; cartao: string; despesas?: LinhaSantander[]; parcelamentos?: LinhaSantander[]; creditos?: LinhaSantander[] }
export function faturaSantanderBytes(args: { vencimento: string; periodo: string; cartoes: CartaoSantander[]; produto?: string }): Uint8Array {
  const itens: Array<{ x: number; y: number; texto: string }> = [
    { x: 10, y: 790, texto: 'Santander' },
    { x: 10, y: 775, texto: 'Ola, PESSOA A! Esta e a fatura do seu cartao' },
    { x: 10, y: 760, texto: `${args.produto ?? 'UNIQUE VISA'} contendo compras e pagamentos realizados` },
    { x: 10, y: 745, texto: `Esta fatura ${args.periodo}` },
    { x: 10, y: 730, texto: 'Total a Pagar Vencimento' },
    { x: 300, y: 720, texto: args.vencimento },
    { x: 10, y: 710, texto: 'Detalhamento da Fatura' }
  ]
  let y = 690
  let totBrasil = 0
  let totCred = 0
  let totPag = 0
  let primeiro = true
  const linha = (l: LinhaSantander) => {
    itens.push({ x: 33, y, texto: `${l.data} ${l.descricao}` })
    if (l.parcela) itens.push({ x: 165, y, texto: l.parcela })
    itens.push({ x: 205, y, texto: dinheiro(centavosDe(l.valor)) })
    y -= 9
  }
  for (const c of args.cartoes) {
    itens.push({ x: 10, y, texto: `${c.titular} - ${c.cartao}` })
    y -= 9
    let sub = 0
    if (primeiro || c.creditos?.length) {
      itens.push({ x: 10, y, texto: 'Pagamento e Demais Creditos' })
      y -= 9
      itens.push({ x: 10, y, texto: 'Compra Data Descricao Parcela R$ US$' })
      y -= 9
      if (primeiro) {
        linha({ data: args.vencimento.slice(0, 5), descricao: 'PAGAMENTO DE FATURA-INTERNET', valor: -100 })
        totPag += 10000
      }
      for (const l of c.creditos ?? []) {
        linha(l)
        totCred += -centavosDe(l.valor)
      }
      primeiro = false
    }
    if (c.parcelamentos?.length) {
      itens.push({ x: 10, y, texto: 'Parcelamentos' })
      y -= 9
      itens.push({ x: 10, y, texto: 'Compra Data Descricao Parcela R$ US$' })
      y -= 9
      for (const l of c.parcelamentos) {
        linha(l)
        sub += centavosDe(l.valor)
      }
    }
    if (c.despesas?.length) {
      itens.push({ x: 10, y, texto: 'Despesas' })
      y -= 9
      itens.push({ x: 10, y, texto: 'Compra Data Descricao Parcela R$ US$' })
      y -= 9
      for (const l of c.despesas) {
        linha(l)
        sub += centavosDe(l.valor)
      }
    }
    itens.push({ x: 33, y, texto: 'VALOR TOTAL' }, { x: 205, y, texto: dinheiro(sub) })
    y -= 12
    totBrasil += sub
  }
  if (y < 40) throw new Error('fatura sintética grande demais para uma página')
  itens.push(
    { x: 460, y: 420, texto: 'Resumo da Fatura' },
    { x: 460, y: 400, texto: 'Total Despesas/Debitos no Brasil' },
    { x: 655, y: 400, texto: dinheiro(totBrasil) },
    { x: 460, y: 380, texto: 'Total Despesas/Debitos no Exterior' },
    { x: 655, y: 380, texto: '0,00' },
    { x: 460, y: 360, texto: 'Total de pagamentos' },
    { x: 655, y: 360, texto: dinheiro(totPag) },
    { x: 460, y: 340, texto: 'Total de creditos' },
    { x: 655, y: 340, texto: dinheiro(totCred) }
  )
  return pdfSintetico(itens)
}

// ---------- Extrato Santander (data x<55, descrição até 300, valor 410–490, saldo depois; complemento na linha seguinte) ----------
const MESES_MIN = ['', 'janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
/**
 * `banner`: apresentação do mês/ano no topo (AUR-GEN-04) — `junto` (histórico), `espaco` ("julho/ 2026") ou `partido` ("julho/" e o ano 5 pt abaixo); `so-mes` ("julho/" sem ano junto; só o ano decorativo 15 pt abaixo: competência não identificável);
 * `num-item` ("Julho/2026" num só item de texto e NENHUM ano avulso na página — revalidação 06/12/2026).
 */
export function extratoSantanderBytes(mes: number, linhas: Array<{ dia: number; descricao: string; complemento: string | null; valor: number }>, ano = 2026, banner: 'junto' | 'espaco' | 'partido' | 'so-mes' | 'num-item' = 'junto'): Uint8Array {
  const mesCapitalizado = MESES_MIN[mes]!.charAt(0).toUpperCase() + MESES_MIN[mes]!.slice(1)
  const topo: Array<{ x: number; y: number; texto: string }> =
    banner === 'num-item'
      ? [{ x: 420, y: 780, texto: `${mesCapitalizado}/${ano}` }]
      : banner === 'partido' || banner === 'so-mes'
        ? [{ x: 420, y: 780, texto: `${MESES_MIN[mes]}/` }, banner === 'partido' ? { x: 425, y: 775, texto: String(ano) } : { x: 520, y: 765, texto: String(ano) }]
        : [{ x: 420, y: 780, texto: banner === 'espaco' ? `${MESES_MIN[mes]}/ ${ano}` : `${MESES_MIN[mes]}/${ano}` }, { x: 520, y: 765, texto: String(ano) }]
  const itens: Array<{ x: number; y: number; texto: string }> = [
    { x: 20, y: 790, texto: 'EXTRATO CONSOLIDADO INTELIGENTE' },
    ...topo,
    { x: 20, y: 750, texto: '0001 01.234567-8' },
    { x: 20, y: 740, texto: 'Movimentação' }
  ]
  let y = 728
  let saldo = 1_000_000
  const v = (c: number) => `${dinheiro(Math.abs(c))}${c < 0 ? '-' : ''}`
  for (const l of [...linhas].sort((a, b) => a.dia - b.dia)) {
    saldo += centavosDe(l.valor)
    itens.push({ x: 20, y, texto: `${dois(l.dia)}/${dois(mes)}` }, { x: 60, y, texto: l.descricao }, { x: 420, y, texto: v(centavosDe(l.valor)) }, { x: 500, y, texto: v(saldo) })
    y -= 9
    if (l.complemento) {
      itens.push({ x: 60, y, texto: l.complemento })
      y -= 9
    }
  }
  itens.push({ x: 20, y: y - 5, texto: 'Resumo' })
  if (y < 30) throw new Error('extrato sintético grande demais')
  return pdfSintetico(itens)
}

// ---------- Fatura Itaú (parcela colada no nome, como em parte das linhas reais, ou em item próprio) ----------
export interface LinhaItau { data: string; descricao: string; valor: number; parcela?: string }
export function faturaItauBytes(portador: string, linhas: LinhaItau[]): Uint8Array {
  const itens: Array<{ x: number; y: number; texto: string }> = [
    { x: 400, y: 780, texto: 'Titular' },
    { x: 400, y: 760, texto: 'Cartão 1234.XXXX.XXXX.5678' },
    { x: 400, y: 740, texto: 'Lançamentos: compras e saques' },
    { x: 400, y: 720, texto: portador },
    { x: 400, y: 700, texto: 'DATA' },
    { x: 470, y: 700, texto: 'ESTABELECIMENTO' },
    { x: 750, y: 700, texto: 'VALOR EM R$' }
  ]
  let y = 680
  for (const l of linhas) {
    itens.push({ x: 400, y, texto: l.data }, { x: 470, y, texto: l.descricao }, { x: 750, y, texto: dinheiro(centavosDe(l.valor)) })
    if (l.parcela) itens.push({ x: 690, y, texto: l.parcela })
    y -= 20
  }
  if (y < 20) throw new Error('fatura Itaú sintética grande demais')
  // 10pt como o construtor dos demais testes do Itaú (as colunas deste layout são largas)
  return pdfSintetico(itens, 10)
}

// ---------- Fatura C6 (planilha cifrada) ----------
const MESES = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
export interface LinhaC6Futura { data: string; descricao: string; valor: number; parcela?: string; categoria?: string; final?: string }
export async function faturaC6Bytes(mesVencimento: number, linhas: LinhaC6Futura[]): Promise<Uint8Array> {
  const l: LinhaFaturaSintetica[] = linhas.map((x) => ({ dataCompra: x.data, nomeCartao: 'TITULAR TESTE', finalCartao: x.final ?? '1234', categoria: x.categoria ?? 'Departamento', descricao: x.descricao, parcela: x.parcela ?? 'Única', valorDolares: 0, cotacaoReais: 0, valorReais: x.valor }))
  return cifrar(await construirFaturaC6Sintetica({ linhas: l, nomeAba: `10 de ${MESES[mesVencimento]}` }))
}

// ---------- Extrato C6 (planilha cifrada) ----------
/** `conta`: imprime o bloco de metadados do real ("Agência: 1 / Conta: <conta>", fictícia) — sem ela o cabeçalho não declara conta. */
/** `contaEmLinhasSeparadas`: "Agência: 1" na linha 2 e "Conta: N" na linha 3 (leiaute dos arquivos originais da auditoria independente); senão, as duas na mesma célula da linha 3 (real). */
export async function extratoC6Bytes(linhas: Array<{ data: string; titulo: string; descricao: string | null; valor: number }>, opcoes: { conta?: string; contaEmLinhasSeparadas?: boolean } = {}): Promise<Uint8Array> {
  let saldo = 5000
  const l = linhas.map((x) => {
    saldo += x.valor
    return { dataLancamento: x.data, dataContabil: x.data, titulo: x.titulo, descricao: x.descricao ?? '', entrada: x.valor > 0 ? x.valor : 0, saida: x.valor < 0 ? -x.valor : 0, saldoDoDia: Math.round(saldo * 100) / 100 }
  })
  const metadados: Record<number, string> | undefined =
    opcoes.conta === undefined
      ? undefined
      : opcoes.contaEmLinhasSeparadas === true
        ? { 2: 'Agência: 1', 3: `Conta: ${opcoes.conta}`, 4: 'Extrato gerado em 01/01/2027 - às 10:00:00' }
        : { 3: `Agência: 1 / Conta: ${opcoes.conta}`, 4: 'Extrato gerado em 01/01/2027 - às 10:00:00' }
  return cifrar(await construirC6Sintetico({ linhas: l, ...(metadados !== undefined ? { metadados } : {}) }))
}

// ---------- Extrato BB (Banco A) ----------
export async function extratoBBBytes(linhas: Array<{ data: string; lancamento: string; detalhe: string; valor: number }>): Promise<Uint8Array> {
  let saldo = 1_000_000
  const corpo: string[][] = [[linhas[0]!.data, 'Saldo Anterior', ' ', ' ', dinheiro(saldo), ' ']]
  let i = 1
  for (const l of linhas) {
    saldo += centavosDe(l.valor)
    corpo.push([l.data, l.lancamento, l.detalhe, String(10000 + i++), dinheiro(centavosDe(l.valor)), l.valor < 0 ? 'Saída' : 'Entrada'])
  }
  corpo.push([linhas[linhas.length - 1]!.data, 'S A L D O', ' ', ' ', dinheiro(saldo), ' '])
  return construirBancoASintetico(corpo)
}
