import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ProtetorLocal } from '../../../app/secrets/chaves-base-conhecimento-dev.js'
import {
  ALFABETO_CODIGO,
  caminhoPinPrivacidade,
  codigoTemFormatoValido,
  criarServicoPin,
  ESPERA_MAXIMA_MS,
  esperaAposFalhas,
  gerarCodigoRecuperacao,
  normalizarCodigo,
  pinTemFormatoValido,
  type ResultadoComCodigoPin
} from '../../../app/secrets/pin-privacidade.js'

/**
 * PIN de privacidade: só verificadores são guardados; código de recuperação (uso único, regenerado); espera progressiva persistente e COMPARTILHADA entre PIN e
 * código; integridade (escrita atômica, cópia, sentinela: nada desativa o PIN em silêncio). Protetor falso (XOR), pasta temporária, relógio controlado.
 */
const protetorFalso: ProtetorLocal = { proteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a), desproteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a) }
const PIN = '482915'
const OUTRO = '73019284'

let pasta: string
let arquivo: string
let t: number
const servico = () => criarServicoPin({ caminho: arquivo, protetor: protetorFalso, agora: () => t })
const copia = () => `${arquivo}.bak`
const sentinela = () => path.join(path.dirname(arquivo), 'pin-privacidade.ativo')
const codigoDe = (r: ResultadoComCodigoPin): string => {
  if (!r.ok) throw new Error('esperava ok: ' + r.motivo)
  return r.codigoRecuperacao
}
async function ativar(pin = PIN): Promise<{ s: ReturnType<typeof servico>; codigo: string }> {
  const s = servico()
  return { s, codigo: codigoDe(await s.criar(pin)) }
}
const claro = (f: string) => Buffer.from(protetorFalso.desproteger(new Uint8Array(readFileSync(f)))).toString('utf8')

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-pin-'))
  arquivo = path.join(pasta, 'secrets', 'pin-privacidade.dpapi')
  t = 1_000_000
})
afterEach(() => {
  if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('formato, espera e código', () => {
  it('PIN: só dígitos, de 6 a 8', () => {
    for (const ok of ['123456', '1234567', '12345678']) expect(pinTemFormatoValido(ok), ok).toBe(true)
    for (const ruim of ['12345', '123456789', '12345a', '12 456', '', '١٢٣٤٥٦', 123456 as unknown as string]) expect(pinTemFormatoValido(ruim), String(ruim)).toBe(false)
  })
  it('espera progressiva: livre até a 2ª falha, depois 5 s, 10 s, 20 s… com teto de 15 min', () => {
    expect([1, 2, 3, 4, 5, 6].map(esperaAposFalhas)).toEqual([0, 0, 5000, 10000, 20000, 40000])
    expect(esperaAposFalhas(50)).toBe(ESPERA_MAXIMA_MS)
  })
  it('o caminho fica em LOCALAPPDATA (pasta de credenciais locais, fora do banco)', () => {
    expect(caminhoPinPrivacidade({ LOCALAPPDATA: 'X:\\L' })).toBe(path.join('X:\\L', 'AureonFinancePortfolioDev', 'secrets', 'pin-privacidade.dpapi'))
    expect(caminhoPinPrivacidade({})).toBeNull()
  })
  it('código de recuperação: 20 símbolos de um alfabeto de 32 sem ambíguos, em grupos de 5, aleatório a cada geração', () => {
    expect(ALFABETO_CODIGO).toHaveLength(32)
    expect(ALFABETO_CODIGO).not.toMatch(/[01OI]/)
    const codigos = new Set<string>()
    for (let i = 0; i < 200; i++) {
      const c = gerarCodigoRecuperacao()
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{5}(-[A-HJ-NP-Z2-9]{5}){3}$/)
      expect(codigoTemFormatoValido(c)).toBe(true)
      codigos.add(c)
    }
    expect(codigos.size).toBe(200) // sem repetição em 200 gerações (100 bits)
    // distribuição sem viés grosseiro: nenhum símbolo domina (esperado ≈ 4000/32 = 125 cada)
    const cont = new Map<string, number>()
    for (const c of codigos) for (const ch of c.replace(/-/g, '')) cont.set(ch, (cont.get(ch) ?? 0) + 1)
    for (const n of cont.values()) expect(n).toBeGreaterThan(70)
    for (const n of cont.values()) expect(n).toBeLessThan(190)
  })
  it('normaliza o código digitado (caixa, hífens, espaços) e recusa formato inválido', () => {
    expect(normalizarCodigo(' abcde-fghjk-23456 -7898 ')).toBe('ABCDEFGHJK234567898')
    expect(codigoTemFormatoValido('ABCDE-FGHJK-LMNPQ-RSTU')).toBe(false) // 19
    expect(codigoTemFormatoValido('ABCDE-FGHJK-LMNPQ-RSTU0')).toBe(false) // 0 não existe no alfabeto
    expect(codigoTemFormatoValido(42 as unknown as string)).toBe(false)
  })
})

describe('criar, validar, alterar e desativar', () => {
  it('sem PIN: estado não configurado', () => {
    expect(servico().estado()).toEqual({ configurado: false, ilegivel: false, esperaMs: 0, reparadoPelaCopia: false })
  })

  it('cria e devolve o código; valida o certo e recusa o errado; um segundo "criar" não sobrescreve', async () => {
    const s = servico()
    expect(await s.criar('123')).toMatchObject({ ok: false, motivo: 'formato' })
    const codigo = codigoDe(await s.criar(PIN))
    expect(codigoTemFormatoValido(codigo)).toBe(true)
    expect(s.estado()).toMatchObject({ configurado: true, ilegivel: false, esperaMs: 0 })
    expect(await s.verificar(PIN)).toEqual({ ok: true })
    expect(await s.verificar(OUTRO)).toMatchObject({ ok: false, motivo: 'incorreto' })
    expect(await s.criar(OUTRO)).toMatchObject({ ok: false, motivo: 'ja-configurado' })
    expect(await s.verificar(PIN)).toEqual({ ok: true })
  })

  it('só verificadores são guardados: nem o PIN nem o código (nem normalizado) existem em qualquer arquivo; salts aleatórios', async () => {
    const { codigo } = await ativar()
    for (const f of [arquivo, copia(), sentinela()]) {
      const bruto = readFileSync(f)
      for (const segredo of [PIN, codigo, normalizarCodigo(codigo)]) expect(bruto.includes(Buffer.from(segredo)), f).toBe(false)
    }
    const j = JSON.parse(claro(arquivo))
    expect(JSON.stringify(j)).not.toContain(PIN)
    expect(JSON.stringify(j)).not.toContain(normalizarCodigo(codigo))
    expect(Object.keys(j).sort()).toEqual(['N', 'bloqueadoAte', 'falhas', 'hash', 'kdf', 'p', 'r', 'recHash', 'recSalt', 'salt', 'v'])
    expect(j).toMatchObject({ v: 2, kdf: 'scrypt', N: 32768 })
    expect(j.salt).not.toBe(j.recSalt)
    // mesmo PIN em outro perfil: salts, hashes e código diferentes
    const outro = path.join(pasta, 'outro.dpapi')
    const codigo2 = codigoDe(await criarServicoPin({ caminho: outro, protetor: protetorFalso, agora: () => t }).criar(PIN))
    const b = JSON.parse(claro(outro))
    expect(b.salt).not.toBe(j.salt)
    expect(b.hash).not.toBe(j.hash)
    expect(codigo2).not.toBe(codigo)
  })

  it('alterar exige o PIN atual; troca o PIN mas MANTÉM o código de recuperação', async () => {
    const { s, codigo } = await ativar()
    expect(await s.alterar(OUTRO, '55555555')).toMatchObject({ ok: false, motivo: 'incorreto' })
    expect(await s.verificar(PIN)).toEqual({ ok: true })
    expect(await s.alterar(PIN, '12')).toMatchObject({ ok: false, motivo: 'formato' })
    expect(await s.alterar(PIN, OUTRO)).toEqual({ ok: true })
    expect(await s.verificar(PIN)).toMatchObject({ ok: false })
    expect(await s.verificar(OUTRO)).toEqual({ ok: true })
    expect(codigoDe(await s.recuperar(codigo, '99999999'))).toBeTruthy() // o mesmo código ainda vale
  })

  it('desativar exige o PIN atual e, certo, remove TODOS os arquivos (principal, cópia, sentinela)', async () => {
    const s = servico()
    expect(await s.desativar(PIN)).toMatchObject({ ok: false, motivo: 'nao-configurado' })
    await s.criar(PIN)
    expect(await s.desativar(OUTRO)).toMatchObject({ ok: false, motivo: 'incorreto' })
    expect(s.estado().configurado).toBe(true)
    expect(await s.desativar(PIN)).toEqual({ ok: true })
    for (const f of [arquivo, copia(), sentinela()]) expect(existsSync(f), f).toBe(false)
    expect(s.estado().configurado).toBe(false)
  })
})

describe('recuperação por código', () => {
  it('código certo define PIN novo, INVALIDA o código usado e devolve outro; o PIN antigo deixa de valer', async () => {
    const { s, codigo } = await ativar()
    const r = await s.recuperar(codigo, OUTRO)
    const novoCodigo = codigoDe(r)
    expect(novoCodigo).not.toBe(codigo)
    expect(await s.verificar(OUTRO)).toEqual({ ok: true })
    expect(await s.verificar(PIN)).toMatchObject({ ok: false, motivo: 'incorreto' })
    // o código anterior não funciona mais
    expect(await s.recuperar(codigo, '11112222')).toMatchObject({ ok: false, motivo: 'incorreto' })
    // o novo funciona (e, de novo, gera outro)
    const terceiro = codigoDe(await s.recuperar(novoCodigo, '33334444'))
    expect(terceiro).not.toBe(novoCodigo)
    expect(await s.verificar('33334444')).toEqual({ ok: true })
  })

  it('aceita o código digitado em minúsculas, sem hífens e com espaços', async () => {
    const { s, codigo } = await ativar()
    expect(codigoDe(await s.recuperar(` ${codigo.toLowerCase().replace(/-/g, ' ')} `, OUTRO))).toBeTruthy()
  })

  it('código errado, de formato inválido ou PIN novo inválido: nada muda; o PIN atual continua valendo', async () => {
    const { s, codigo } = await ativar()
    expect(await s.recuperar('AAAAA-BBBBB-CCCCC-DDDDD', OUTRO)).toMatchObject({ ok: false, motivo: 'incorreto' })
    expect(await s.recuperar('curto', OUTRO)).toMatchObject({ ok: false, motivo: 'incorreto' })
    expect(await s.recuperar(codigo, '123')).toMatchObject({ ok: false, motivo: 'formato' }) // formato do PIN novo é checado ANTES (não gasta tentativa)
    expect(await s.verificar(PIN)).toEqual({ ok: true })
  })

  it('espera progressiva COMPARTILHADA: falhas de PIN e de código somam; durante a espera nem o código certo vale; reiniciar não zera', async () => {
    const { s, codigo } = await ativar()
    expect(await s.verificar('000001')).toMatchObject({ ok: false, motivo: 'incorreto', esperaMs: 0 })
    expect(await s.recuperar('AAAAA-AAAAA-AAAAA-AAAAA', OUTRO)).toMatchObject({ ok: false, motivo: 'incorreto', esperaMs: 0 })
    expect(await s.recuperar('BBBBB-BBBBB-BBBBB-BBBBB', OUTRO)).toMatchObject({ ok: false, motivo: 'incorreto', esperaMs: 5000 }) // 3ª falha (1 PIN + 2 código)
    expect(await s.recuperar(codigo, OUTRO)).toMatchObject({ ok: false, motivo: 'bloqueado', esperaMs: 5000 })
    expect(await s.verificar(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado' })
    const reiniciado = servico()
    expect(reiniciado.estado()).toMatchObject({ configurado: true, esperaMs: 5000 })
    expect(await reiniciado.recuperar(codigo, OUTRO)).toMatchObject({ ok: false, motivo: 'bloqueado' })
    t += 5000
    expect(codigoDe(await reiniciado.recuperar(codigo, OUTRO))).toBeTruthy()
    expect(await reiniciado.verificar(OUTRO)).toEqual({ ok: true }) // acerto zera o contador
  })

  it('sem PIN configurado não há o que recuperar', async () => {
    expect(await servico().recuperar('AAAAA-AAAAA-AAAAA-AAAAA', OUTRO)).toMatchObject({ ok: false, motivo: 'nao-configurado' })
  })

  it('recuperar não toca em nada além dos arquivos do PIN (nenhum outro arquivo na pasta)', async () => {
    const { s, codigo } = await ativar()
    await s.recuperar(codigo, OUTRO)
    expect(readdirSync(path.dirname(arquivo)).sort()).toEqual(['pin-privacidade.ativo', 'pin-privacidade.dpapi', 'pin-privacidade.dpapi.bak'])
  })
})

describe('gerar novo código de recuperação', () => {
  it('com o PIN atual: gera um código NOVO, o anterior é invalidado na hora, o PIN não muda e o código novo recupera', async () => {
    const { s, codigo } = await ativar()
    const antes = JSON.parse(claro(arquivo))
    const novo = codigoDe(await s.novoCodigo(PIN))
    expect(codigoTemFormatoValido(novo)).toBe(true)
    expect(novo).not.toBe(codigo)
    expect(await s.verificar(PIN)).toEqual({ ok: true }) // o PIN continua o mesmo
    expect(await s.recuperar(codigo, OUTRO)).toMatchObject({ ok: false, motivo: 'incorreto' }) // o código anterior morreu
    const depois = JSON.parse(claro(arquivo))
    expect(depois.recSalt).not.toBe(antes.recSalt)
    expect(depois.recHash).not.toBe(antes.recHash)
    expect(depois.salt).toBe(antes.salt) // verificador do PIN intocado
    expect(depois.hash).toBe(antes.hash)
    expect(codigoDe(await s.recuperar(novo, OUTRO))).toBeTruthy() // o novo funciona
  })

  it('PIN atual errado: nada muda (o código antigo segue valendo), a falha conta e a espera se aplica', async () => {
    const { s, codigo } = await ativar()
    const antes = readFileSync(arquivo)
    expect(await s.novoCodigo(OUTRO)).toMatchObject({ ok: false, motivo: 'incorreto' })
    const j = JSON.parse(claro(arquivo))
    expect(j.falhas).toBe(1)
    expect(JSON.parse(Buffer.from(protetorFalso.desproteger(new Uint8Array(antes))).toString('utf8')).recHash).toBe(j.recHash) // verificador do código intacto
    await s.novoCodigo('000001'); await s.novoCodigo('000002')
    expect(await s.novoCodigo(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado' }) // 3ª falha: espera, nem o PIN certo gera
    t += 5000
    expect(codigoDe(await s.recuperar(codigo, OUTRO))).toBeTruthy() // o código antigo nunca deixou de valer enquanto a troca não foi autorizada
  })

  it('sem PIN configurado, com formato inválido de entrada ou arquivo ilegível: recusa sem gerar nada', async () => {
    expect(await servico().novoCodigo(PIN)).toMatchObject({ ok: false, motivo: 'nao-configurado' })
    const { s } = await ativar()
    writeFileSync(arquivo, Buffer.from('lixo 1'))
    writeFileSync(copia(), Buffer.from('lixo 2'))
    expect(await s.novoCodigo(PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' })
  })

  it('o código novo não existe em claro em nenhum arquivo; principal e cópia ficam idênticos; nenhum temporário sobra', async () => {
    const { s } = await ativar()
    const novo = codigoDe(await s.novoCodigo(PIN))
    for (const f of [arquivo, copia(), sentinela()]) {
      const bruto = readFileSync(f)
      for (const segredo of [novo, normalizarCodigo(novo), PIN]) expect(bruto.includes(Buffer.from(segredo)), f).toBe(false)
    }
    expect(readFileSync(copia()).equals(readFileSync(arquivo))).toBe(true)
    expect(readdirSync(path.dirname(arquivo)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('falha ao gravar (proteção do Windows indisponível): o código ANTERIOR continua válido', async () => {
    const { s, codigo } = await ativar()
    let quebrar = true
    const instavel: ProtetorLocal = { desproteger: protetorFalso.desproteger, proteger: (d) => { if (quebrar) throw new Error('dpapi'); return protetorFalso.proteger(d) } }
    expect(await criarServicoPin({ caminho: arquivo, protetor: instavel, agora: () => t }).novoCodigo(PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' })
    quebrar = false
    expect(codigoDe(await s.recuperar(codigo, OUTRO))).toBeTruthy()
  })

  it('sobrevive a reiniciar: o código novo vale e o antigo não, com serviço novo sobre os mesmos arquivos', async () => {
    const { s, codigo } = await ativar()
    const novo = codigoDe(await s.novoCodigo(PIN))
    const reiniciado = servico()
    expect(await reiniciado.recuperar(codigo, OUTRO)).toMatchObject({ ok: false })
    expect(codigoDe(await reiniciado.recuperar(novo, OUTRO))).toBeTruthy()
  })
})

describe('tentativas excessivas e reinicialização', () => {
  it('2 falhas livres; a 3ª impõe 5 s; durante a espera até o PIN certo é recusado; depois da espera entra e zera', async () => {
    const { s } = await ativar()
    expect(await s.verificar('000000')).toEqual({ ok: false, motivo: 'incorreto', esperaMs: 0 })
    expect(await s.verificar('000001')).toEqual({ ok: false, motivo: 'incorreto', esperaMs: 0 })
    expect(await s.verificar('000002')).toEqual({ ok: false, motivo: 'incorreto', esperaMs: 5000 })
    expect(await s.verificar(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado', esperaMs: 5000 })
    t += 2000
    expect(await s.verificar(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado', esperaMs: 3000 })
    t += 3000
    expect(await s.verificar(PIN)).toEqual({ ok: true })
    expect(s.estado().esperaMs).toBe(0)
    expect(await s.verificar('000003')).toEqual({ ok: false, motivo: 'incorreto', esperaMs: 0 })
  })

  it('a espera dobra a cada falha seguinte', async () => {
    const { s } = await ativar()
    for (let i = 0; i < 2; i++) await s.verificar('000000')
    const esperas: number[] = []
    for (let i = 0; i < 3; i++) {
      const r = await s.verificar('000000')
      esperas.push(r.ok ? -1 : r.esperaMs)
      t += 60 * 60_000
    }
    expect(esperas).toEqual([5000, 10000, 20000])
  })

  it('reiniciar o aplicativo (novo serviço, mesmos arquivos) NÃO zera contador nem espera', async () => {
    const { s } = await ativar()
    for (let i = 0; i < 3; i++) await s.verificar('000000')
    const reiniciado = servico()
    expect(reiniciado.estado()).toMatchObject({ configurado: true, esperaMs: 5000 })
    expect(await reiniciado.verificar(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado' })
    t += 5000
    expect(await reiniciado.verificar(PIN)).toEqual({ ok: true })
  })

  it('tentativas em paralelo não furam o contador (operações serializadas)', async () => {
    const { s } = await ativar()
    const r = await Promise.all(['100000', '100001', '100002', '100003', '100004'].map((p) => s.verificar(p)))
    expect(r.map((x) => (x.ok ? 'ok' : x.motivo))).toEqual(['incorreto', 'incorreto', 'incorreto', 'bloqueado', 'bloqueado'])
  })

  it('alterar/desativar com PIN errado também contam falha e respeitam a espera', async () => {
    const { s } = await ativar()
    for (let i = 0; i < 3; i++) expect(await s.desativar('000000')).toMatchObject({ ok: false })
    expect(await s.desativar(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado' })
    expect(await s.alterar(PIN, OUTRO)).toMatchObject({ ok: false, motivo: 'bloqueado' })
    expect(s.estado().configurado).toBe(true)
  })
})

describe('integridade dos arquivos', () => {
  it('escrita atômica: nenhum temporário sobra e principal e cópia são idênticos a cada gravação', async () => {
    const { s } = await ativar()
    await s.verificar('000000') // grava o contador de falhas
    await s.alterar(PIN, OUTRO)
    expect(readdirSync(path.dirname(arquivo)).filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(readFileSync(copia()).equals(readFileSync(arquivo))).toBe(true)
  })

  it('falha ao gravar (proteção do Windows indisponível): o estado anterior continua intacto e válido', async () => {
    const { s } = await ativar()
    let quebrar = false
    const instavel: ProtetorLocal = { desproteger: protetorFalso.desproteger, proteger: (d) => { if (quebrar) throw new Error('dpapi'); return protetorFalso.proteger(d) } }
    const inst = criarServicoPin({ caminho: arquivo, protetor: instavel, agora: () => t })
    quebrar = true
    expect(await inst.alterar(PIN, OUTRO)).toMatchObject({ ok: false, motivo: 'indisponivel' })
    quebrar = false
    expect(await s.verificar(PIN)).toEqual({ ok: true }) // o PIN antigo segue valendo
    expect(await s.verificar(OUTRO)).toMatchObject({ ok: false })
    expect(readdirSync(path.dirname(arquivo)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('principal CORROMPIDO + cópia válida: repara sozinho, o PIN e o código continuam valendo', async () => {
    const { s, codigo } = await ativar()
    writeFileSync(arquivo, Buffer.from('arquivo corrompido'))
    const e = s.estado()
    expect(e).toMatchObject({ configurado: true, ilegivel: false, reparadoPelaCopia: true })
    expect(readFileSync(arquivo).equals(readFileSync(copia()))).toBe(true) // principal reconstituído
    expect(servico().estado()).toMatchObject({ configurado: true, ilegivel: false, reparadoPelaCopia: false })
    expect(await s.verificar(PIN)).toEqual({ ok: true })
    expect(codigoDe(await s.recuperar(codigo, OUTRO))).toBeTruthy()
  })

  it('corromper o principal NÃO zera a espera (a cópia guarda o mesmo contador)', async () => {
    const { s } = await ativar()
    for (let i = 0; i < 3; i++) await s.verificar('000000')
    writeFileSync(arquivo, Buffer.from('lixo'))
    expect(s.estado()).toMatchObject({ configurado: true, esperaMs: 5000, reparadoPelaCopia: true })
    expect(await s.verificar(PIN)).toMatchObject({ ok: false, motivo: 'bloqueado' })
  })

  it('principal AUSENTE + cópia válida: o PIN segue ativo e o principal é restaurado (nunca desativa)', async () => {
    const { s } = await ativar()
    rmSync(arquivo)
    expect(s.estado()).toMatchObject({ configurado: true, ilegivel: false, reparadoPelaCopia: true })
    expect(existsSync(arquivo)).toBe(true)
    expect(await s.verificar(PIN)).toEqual({ ok: true })
  })

  it('cópia ausente ou inválida com principal válido: a cópia é refeita', async () => {
    const { s } = await ativar()
    rmSync(copia())
    expect(s.estado().configurado).toBe(true)
    expect(readFileSync(copia()).equals(readFileSync(arquivo))).toBe(true)
    writeFileSync(copia(), Buffer.from('lixo'))
    expect(s.estado().configurado).toBe(true)
    expect(readFileSync(copia()).equals(readFileSync(arquivo))).toBe(true)
  })

  it('principal E cópia inválidos: PIN continua CONFIGURADO e ilegível (bloqueado), nada valida, nada é sobrescrito', async () => {
    const { s, codigo } = await ativar()
    writeFileSync(arquivo, Buffer.from('lixo 1'))
    writeFileSync(copia(), Buffer.from('lixo 2'))
    expect(s.estado()).toEqual({ configurado: true, ilegivel: true, esperaMs: 0, reparadoPelaCopia: false })
    expect(await s.verificar(PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' })
    expect(await s.recuperar(codigo, OUTRO)).toMatchObject({ ok: false, motivo: 'indisponivel' })
    expect(await s.desativar(PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' })
    expect(await s.criar(OUTRO)).toMatchObject({ ok: false, motivo: 'ja-configurado' }) // não recria o PIN por cima
    expect(readFileSync(arquivo).toString()).toBe('lixo 1')
    expect(existsSync(sentinela())).toBe(true)
  })

  it('principal corrompido e cópia ausente: ilegível (bloqueado), nunca "sem PIN"', async () => {
    const { s } = await ativar()
    writeFileSync(arquivo, Buffer.from('lixo'))
    rmSync(copia())
    expect(s.estado()).toMatchObject({ configurado: true, ilegivel: true })
  })

  it('os dois arquivos ausentes mas a sentinela presente: PIN configurado e ilegível (apagar os arquivos não desativa)', async () => {
    const { s } = await ativar()
    rmSync(arquivo)
    rmSync(copia())
    expect(s.estado()).toMatchObject({ configurado: true, ilegivel: true })
    expect(await s.verificar(PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' })
    expect(await s.criar(OUTRO)).toMatchObject({ ok: false, motivo: 'ja-configurado' })
  })

  it('perfil novo (nenhum arquivo, nenhuma sentinela): sem PIN — só o desativar legítimo limpa a sentinela', async () => {
    expect(servico().estado().configurado).toBe(false)
    const { s } = await ativar()
    await s.desativar(PIN)
    expect(existsSync(sentinela())).toBe(false)
    expect(servico().estado().configurado).toBe(false)
  })

  it('sem LOCALAPPDATA: nada é configurável, nada vaza', async () => {
    const s = criarServicoPin({ caminho: null, protetor: protetorFalso })
    expect(s.estado().configurado).toBe(false)
    expect(await s.criar(PIN)).toMatchObject({ ok: false, motivo: 'indisponivel' })
  })
})
