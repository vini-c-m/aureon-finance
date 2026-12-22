import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { comecarDoZero, concluirReinicioPendente, reinicioPendente, segredosDoPin, ErroReinicioPerfil, type PontoReinicio } from '../../app/persistence/reinicio-perfil.js'
import { recuperarRestauracaoInterrompida } from '../../app/persistence/restauracao-backup.js'
import { lerMarcadorPerfil, atualizarMarcadorPerfil } from '../../app/persistence/perfil-aureon.js'
import { criarPerfilLegadoSintetico } from '../helpers/perfil-legado-sintetico.js'

/**
 * "Começar do zero" (D6, critério 17 / C2) em pasta DESCARTÁVEL, com perfil legado sintético e segredos FICTÍCIOS (bytes aleatórios — nenhum segredo
 * real, nenhum DPAPI): backup integral verificado ANTES; perfil MOVIDO (nunca apagado) para `anterior-*`; K mantida; inventário por hash prova que
 * nenhum arquivo foi perdido; queda simulada em cada ponto é revertida/retomável na abertura seguinte.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
let base: string
let dados: string
let secrets: string
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'aureon-do-zero-'))
  dados = path.join(base, 'dados')
  secrets = path.join(base, 'localappdata', 'AureonFinancePortfolio', 'secrets')
  mkdirSync(secrets, { recursive: true })
})
afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* descartável */ } })

function montar() {
  criarPerfilLegadoSintetico(dados)
  mkdirSync(path.join(dados, 'retencao'), { recursive: true })
  writeFileSync(path.join(dados, 'retencao', `${'a'.repeat(64)}.enc`), randomBytes(300))
  writeFileSync(path.join(dados, 'retencao.chave'), randomBytes(60))
  writeFileSync(path.join(dados, 'identidade-conta.chave'), randomBytes(60))
  atualizarMarcadorPerfil(dados, (m) => { m.ultimoBuildAberto = 'build-antigo'; m.boasVindasExibidas = true })
  const pin = path.join(secrets, 'pin-privacidade.dpapi')
  writeFileSync(pin, randomBytes(80)); writeFileSync(`${pin}.bak`, randomBytes(80)); writeFileSync(path.join(secrets, 'pin-privacidade.ativo'), '{"v":1}')
  writeFileSync(path.join(secrets, 'identidade-propria.dpapi'), randomBytes(40))
  writeFileSync(path.join(secrets, 'base-conhecimento-chave.dpapi'), randomBytes(90)) // K: fica
  return {
    pin,
    segredos: [...segredosDoPin(pin), { rotulo: 'identidades', caminho: path.join(secrets, 'identidade-propria.dpapi') }]
  }
}

/** Inventário: hash de cada arquivo em `base` (exceto os do próprio backup/anterior, que são cópias). */
function inventario(raiz: string): Map<string, string> {
  const m = new Map<string, string>()
  const andar = (d: string) => { for (const n of readdirSync(d)) { const p = path.join(d, n); if (statSync(p).isDirectory()) andar(p); else m.set(path.relative(raiz, p), sha(readFileSync(p))) } }
  andar(raiz)
  return m
}
/** Todo conteúdo que existia antes continua existindo em algum lugar (mesmo hash). */
function nadaPerdido(antes: Map<string, string>, depois: Map<string, string>) {
  const hashesDepois = new Set(depois.values())
  for (const [arquivo, h] of antes) expect(hashesDepois.has(h), `perdido: ${arquivo}`).toBe(true)
}

describe('começar do zero', () => {
  it('backup integral verificado ANTES, perfil movido para anterior-*, K mantida, segredos do perfil acompanham, nada apagado', async () => {
    const { segredos, pin } = montar()
    const antes = inventario(base)
    const r = await comecarDoZero({ diretorioDados: dados, segredosDoPerfil: segredos, buildAtual: 'build-novo' })

    // backup: pasta final (não .parcial), manifesto com hashes conferidos
    expect(r.backup.pasta.endsWith('.parcial')).toBe(false)
    expect(existsSync(path.join(r.backup.pasta, 'manifesto.json'))).toBe(true)
    const manifesto = JSON.parse(readFileSync(path.join(r.backup.pasta, 'manifesto.json'), 'utf8')) as { arquivos: Array<{ caminho: string; sha256: string }> }
    for (const a of manifesto.arquivos) expect(sha(readFileSync(path.join(r.backup.pasta, ...a.caminho.split('/'))))).toBe(a.sha256)
    expect(manifesto.arquivos.some((a) => a.caminho.startsWith('retencao/'))).toBe(true)
    expect(manifesto.arquivos.some((a) => a.caminho.endsWith('.db'))).toBe(true)

    // perfil movido: o banco não está mais no lugar; está em anterior-*
    expect(existsSync(path.join(dados, 'aureon.db'))).toBe(false)
    expect(existsSync(path.join(dados, r.anterior, 'aureon.db'))).toBe(true)
    expect(existsSync(path.join(dados, r.anterior, 'retencao'))).toBe(true)
    // segredos do perfil foram para anterior-*/segredos-locais; K continua no lugar
    expect(existsSync(pin)).toBe(false)
    expect(existsSync(path.join(secrets, 'pin-privacidade.ativo'))).toBe(false)
    expect(existsSync(path.join(dados, r.anterior, 'segredos-locais', 'pin-privacidade.dpapi'))).toBe(true)
    expect(existsSync(path.join(secrets, 'base-conhecimento-chave.dpapi'))).toBe(true)
    // marcador novo = primeiro uso, com a escolha registrada
    const m = lerMarcadorPerfil(dados)
    expect(m.estado).toBe('presente')
    if (m.estado === 'presente') {
      expect(m.marcador.boasVindasExibidas).toBe(false)
      expect(m.marcador.ultimoBuildAberto).toBeNull()
      expect(m.marcador.escolhas.at(-1)).toMatchObject({ escolha: 'do-zero', build: 'build-novo', anterior: r.anterior })
    }
    nadaPerdido(antes, inventario(base))
  })

  const PONTOS_MOVER: PontoReinicio[] = ['apos-diario', 'durante-guarda', 'apos-guardar-anterior', 'antes-concluir']
  it.each(PONTOS_MOVER)('queda em "%s" durante a mudança: a abertura seguinte devolve o perfil ao lugar; nada perdido', async (ponto) => {
    const { segredos } = montar()
    const antes = inventario(base)
    const foto = path.join(base, '..', `${path.basename(base)}-queda`)
    await expect(comecarDoZero({
      diretorioDados: dados, segredosDoPerfil: segredos, buildAtual: 'b',
      falhaInjetada: (p) => { if (p === ponto) { cpSync(base, foto, { recursive: true }); throw new Error('queda-simulada') } }
    })).rejects.toBeInstanceOf(ErroReinicioPerfil)
    try {
      const dadosFoto = path.join(foto, 'dados')
      const r = recuperarRestauracaoInterrompida(dadosFoto, { caminhoIdentidadesProprias: null, caminhoContrapartes: null })
      expect(['revertida', 'nenhuma']).toContain(r)
      expect(existsSync(path.join(dadosFoto, 'aureon.db'))).toBe(true)
      expect(recuperarRestauracaoInterrompida(dadosFoto, { caminhoIdentidadesProprias: null, caminhoContrapartes: null })).toBe('nenhuma')
      nadaPerdido(antes, inventario(foto))
    } finally { rmSync(foto, { recursive: true, force: true }) }
    // e no próprio processo (reversão imediata): o perfil está no lugar
    expect(existsSync(path.join(dados, 'aureon.db'))).toBe(true)
  })

  it.each(['apos-backup-banco', 'antes-verificar-manifesto'] as PontoReinicio[])('falha em "%s" no backup: nada é movido; o backup incompleto fica .parcial (nunca parece válido)', async (ponto) => {
    const { segredos } = montar()
    const antes = inventario(base)
    await expect(comecarDoZero({ diretorioDados: dados, segredosDoPerfil: segredos, buildAtual: 'b', falhaInjetada: (p) => { if (p === ponto) throw new Error('falha') } })).rejects.toBeInstanceOf(ErroReinicioPerfil)
    expect(existsSync(path.join(dados, 'aureon.db'))).toBe(true)
    const pastas = readdirSync(path.join(dados, 'backups-reinicio'))
    expect(pastas.every((p) => p.endsWith('.parcial'))).toBe(true)
    nadaPerdido(antes, inventario(base))
  })

  it('queda durante a remoção dos segredos: os que já saíram têm cópia conferida em anterior-*; o PIN nunca fica com sentinela sem registro', async () => {
    const { segredos, pin } = montar()
    const antes = inventario(base)
    await expect(comecarDoZero({ diretorioDados: dados, segredosDoPerfil: segredos, buildAtual: 'b', falhaInjetada: (p) => { if (p === 'durante-segredos') throw new Error('queda') } })).rejects.toBeInstanceOf(ErroReinicioPerfil)
    // só a sentinela saiu; o registro do PIN continua (o serviço do PIN se repara a partir dele)
    expect(existsSync(path.join(secrets, 'pin-privacidade.ativo'))).toBe(false)
    expect(existsSync(pin)).toBe(true)
    nadaPerdido(antes, inventario(base))
  })
})

describe('começar do zero: etapa dos segredos retomável (correção pós-auditoria)', () => {
  it('sucesso: nenhuma pendência fica no marcador', async () => {
    const { segredos } = montar()
    await comecarDoZero({ diretorioDados: dados, segredosDoPerfil: segredos, buildAtual: 'b' })
    expect(reinicioPendente(dados)).toBeNull()
    expect(concluirReinicioPendente(dados, segredos)).toEqual({ estado: 'nenhum' })
  })

  it.each(['antes-segredos', 'durante-segredos'] as PontoReinicio[])('falha em "%s": perfil JÁ movido, pendência registrada (só nomes), erro carrega a pasta; a retomada conclui e é idempotente', async (ponto) => {
    const { segredos, pin } = montar()
    const antes = inventario(base)
    const erro = await comecarDoZero({ diretorioDados: dados, segredosDoPerfil: segredos, buildAtual: 'b', falhaInjetada: (p) => { if (p === ponto) throw new Error('queda') } }).catch((e: unknown) => e)
    expect(erro).toBeInstanceOf(ErroReinicioPerfil)
    expect((erro as ErroReinicioPerfil).codigo).toBe('segredos-falhou')
    const anterior = (erro as ErroReinicioPerfil).anterior!
    expect(anterior).toMatch(/^anterior-/)
    expect(existsSync(path.join(dados, anterior, 'aureon.db'))).toBe(true)
    expect(reinicioPendente(dados)).toEqual({ anterior })
    const marcador = lerMarcadorPerfil(dados)
    expect(marcador.estado === 'presente' && marcador.marcador.reinicioPendente?.segredos.every((n) => /^[a-z0-9.-]+$/i.test(n))).toBe(true)
    nadaPerdido(antes, inventario(base))

    // retomada com a lista COMPLETA de caminhos: só os nomes registrados são tocados
    const extra = path.join(secrets, 'c6-extrato-conta.dpapi')
    writeFileSync(extra, randomBytes(30))
    expect(concluirReinicioPendente(dados, [...segredos, { rotulo: 'senha-documento', caminho: extra }])).toEqual({ estado: 'concluido', anterior })
    expect(reinicioPendente(dados)).toBeNull()
    expect(existsSync(pin)).toBe(false)
    expect(existsSync(path.join(secrets, 'pin-privacidade.ativo'))).toBe(false)
    expect(existsSync(path.join(dados, anterior, 'segredos-locais', 'pin-privacidade.dpapi'))).toBe(true)
    expect(existsSync(path.join(dados, anterior, 'segredos-locais', 'identidade-propria.dpapi'))).toBe(true)
    expect(existsSync(extra)).toBe(true) // não estava na pendência (a pessoa escolheu manter as senhas)
    expect(existsSync(path.join(secrets, 'base-conhecimento-chave.dpapi'))).toBe(true) // K mantida
    nadaPerdido(antes, inventario(base))
    expect(concluirReinicioPendente(dados, segredos)).toEqual({ estado: 'nenhum' })
  })

  it('retomada que falha de novo mantém a pendência e lança segredos-falhou com a pasta', async () => {
    const { segredos } = montar()
    await comecarDoZero({ diretorioDados: dados, segredosDoPerfil: segredos, buildAtual: 'b', falhaInjetada: (p) => { if (p === 'antes-segredos') throw new Error('queda') } }).catch(() => undefined)
    const pend = reinicioPendente(dados)!
    let erro: unknown
    try { concluirReinicioPendente(dados, segredos, (p) => { if (p === 'durante-segredos') throw new Error('de novo') }) } catch (e) { erro = e }
    expect(erro).toBeInstanceOf(ErroReinicioPerfil)
    expect((erro as ErroReinicioPerfil).anterior).toBe(pend.anterior)
    expect(reinicioPendente(dados)).toEqual(pend)
    expect(concluirReinicioPendente(dados, segredos).estado).toBe('concluido')
  })

  it('pendência adulterada no marcador (pasta fora do formato) é descartada e nunca vira caminho', () => {
    mkdirSync(dados, { recursive: true })
    atualizarMarcadorPerfil(dados, (m) => { (m as unknown as { reinicioPendente: unknown }).reinicioPendente = { anterior: '../fora', segredos: ['x.dpapi'] } })
    expect(reinicioPendente(dados)).toBeNull()
  })
})
