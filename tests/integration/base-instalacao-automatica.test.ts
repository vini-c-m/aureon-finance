import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { gerarChaveCifraBase, gerarParAssinaturaBase, selarPacoteBase, type ChaveCifraBase } from '../../app/secrets/pacote-base-conhecimento.js'
import { armazemChaveEmbarcada, NOME_ARQUIVO_CHAVE_EMBARCADA, serializarChaveEmbarcada } from '../../app/secrets/chave-base-embarcada.js'
import { serializarChavesPublicas, lerChavesPublicasConfiaveis } from '../../app/secrets/chaves-publicas-base.js'
import { copiarBancoSqlite, instalarBaseDisponivel, listarExecucoesAtivacao, obterEstadoBase, retomarAtivacaoPendente, type DependenciasBase, type PontoFalhaAtivacao } from '../../app/application/base-conhecimento-servico.js'
import { impressaoTabelas } from '../../app/persistence/backup-banco.js'
import { ALVO_NATUREZA_SEM_DESTINO } from '../../app/domain/decisoes-aprovadas.js'

/**
 * Instalação AUTOMÁTICA da base com a chave de conteúdo EMBARCADA nos recursos do instalador (o caminho de produção: o boot chama
 * `instalarBaseDisponivel` sem nada informado). Pacote, chave e assinatura 100% SINTÉTICOS; perfis DESCARTÁVEIS. Prova: instala sozinha; sem chave ou com
 * chave de outra emissão nada é gravado; pacote adulterado é recusado pela assinatura; dois perfis independentes; queda em cada etapa → retomada idêntica
 * e auditada; fatos persistidos fiéis em cada falha; nenhum DPAPI; K nunca aparece no banco, nos backups, na resposta ou em log.
 */
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

interface Emissao { chaveCifra: ChaveCifraBase; par: ReturnType<typeof gerarParAssinaturaBase> }
const emissao = (): Emissao => ({ chaveCifra: gerarChaveCifraBase(), par: gerarParAssinaturaBase() })

function fontes(): FontesBaseConhecimento {
  const regras = [{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }, { chave: 'viagem ficticia', categoria: 'Lazer', subcategoria: 'Viagem' }]
  return {
    despesas: {
      planoDeContas: [{ categoria: 'Casa', subcategoria: 'Manutenção' }, { categoria: 'Lazer', subcategoria: 'Viagem' }],
      tabRegras: [],
      historico: regras.flatMap((r, i) => [0, 1].map((k) => ({ palavraChave: r.chave, categoria: r.categoria, subcategoria: r.subcategoria, sentido: null, ancora: `compra-${i}-${k}` }))),
      regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [],
      // Transferência própria aprovada (só natureza, direção e valor exatos) — a origem auditável precisa sobreviver à retomada
      decisoesAprovadas: [{ chaves: ['titular ficticio'], sentido: 'entrada', categoria: ALVO_NATUREZA_SEM_DESTINO.categoria, subcategoria: ALVO_NATUREZA_SEM_DESTINO.subcategoria, natureza: 'TransferenciaInterna', valorCentavos: 5000 }]
    },
    patrimonio: { taxonomia: [{ categoria: 'Renda Variável', subcategoria: 'Ações' }], mapeamentoAtivos: [{ palavraChave: 'ATIV3', categoria: 'Renda Variável', subcategoria: 'Ações' }] }
  }
}

const limpar: string[] = []
const abertos: OpenedDatabase[] = []
afterEach(async () => {
  for (const o of abertos.splice(0)) await closeDatabase(o).catch(() => undefined)
  for (const d of limpar.splice(0)) { try { rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* descartável */ } }
})

/** Perfil descartável: banco, "recursos do instalador" (pacote + chaves públicas + chave embarcada) e pasta de backups próprios. */
function perfil(e: Emissao, opcoes: { versao?: number; pacote?: Buffer; chave?: ChaveCifraBase | null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-base-auto-'))
  limpar.push(dir)
  const opened = openDatabase(path.join(dir, 'aureon.db'))
  abertos.push(opened)
  const recursos = path.join(dir, 'recursos')
  mkdirSync(recursos, { recursive: true })
  const { conteudo } = montarBaseConhecimento(fontes())
  writeFileSync(path.join(recursos, `base-v${opcoes.versao ?? 9}.aureonpack`), opcoes.pacote ?? selarPacoteBase({ conteudo, versaoBase: opcoes.versao ?? 9, chaveCifra: e.chaveCifra, chaveAssinatura: e.par.privada }))
  writeFileSync(path.join(recursos, 'chaves-publicas.json'), serializarChavesPublicas([e.par.publica]))
  const chave = opcoes.chave === undefined ? e.chaveCifra : opcoes.chave
  if (chave !== null) writeFileSync(path.join(recursos, NOME_ARQUIVO_CHAVE_EMBARCADA), serializarChaveEmbarcada(chave))
  let seq = 0
  const dep = (extra: Partial<DependenciasBase> = {}): DependenciasBase => ({
    db: opened.db,
    diretoriosPacotes: [recursos],
    chavesPublicas: () => lerChavesPublicasConfiaveis([recursos]),
    armazemChave: armazemChaveEmbarcada(recursos),
    copiarBanco: copiarBancoSqlite(opened.sqlite),
    diretorioBackups: path.join(dir, 'backups-base'),
    ...extra
  })
  const lancamento = (descricao: string, centavos: number): number => {
    const agora = '2026-03-01T00:00:00.000Z'
    const doc = `doc-sint-${++seq}`
    opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.xlsx`)
    const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
    const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
    const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid)
    const payload = JSON.stringify({ data: '2026-03-10', descricaoLancamento: descricao, detalheLancamento: null, identificadorDocumentoBanco: null, direcaoDeclarada: null })
    return Number(opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', ?, ?, ?, 2026, 3)").run(item, centavos, payload, agora).lastInsertRowid)
  }
  const categoria = (id: number) => (opened.sqlite.prepare('SELECT categoria, subcategoria, origem FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as { categoria: string | null; subcategoria: string | null; origem: string | null } | undefined) ?? null
  const fotografia = () => sha(JSON.stringify(impressaoTabelas(opened.sqlite)))
  const backups = () => (existsSync(path.join(dir, 'backups-base')) ? readdirSync(path.join(dir, 'backups-base')) : [])
  const comHistorico = async () => {
    const a = lancamento('LOJA SINTETICA 001', -12345)
    const b = lancamento('VIAGEM FICTICIA 77', -50000)
    const m = lancamento('LOJA SINTETICA 999', -777)
    for (const id of [a, b, m]) await aplicarClassificacaoPorRegra(opened.db, id)
    await corrigirClassificacao(opened.db, m, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' }, categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Viagem' } })
    return { a, b, m }
  }
  const classificacoes = () => opened.sqlite.prepare('SELECT entidade_definitiva_id, tipo_economico, categoria, subcategoria, origem, regra_base_id FROM classificacao_financeira ORDER BY entidade_definitiva_id').all()
  return { dir, recursos, opened, dep, lancamento, categoria, fotografia, backups, comHistorico, classificacoes }
}
const comQueda = (ponto: PontoFalhaAtivacao): Partial<DependenciasBase> => ({ falhaInjetada: (x) => { if (x === ponto) throw new Error('queda-simulada') } })

describe('instalação automática (sem ativação)', () => {
  it('a abertura instala a base sozinha com a chave embarcada; a segunda abertura não reinstala; nenhum DPAPI', async () => {
    const e = emissao()
    const p = perfil(e)
    expect((await obterEstadoBase(p.dep())).situacao).toBe('atualizacao-pendente')
    expect(await instalarBaseDisponivel(p.dep())).toMatchObject({ resultado: 'instalada', versao: 9 })
    expect(await obterEstadoBase(p.dep())).toMatchObject({ situacao: 'instalada', versaoAtiva: 9 })
    expect(await instalarBaseDisponivel(p.dep())).toEqual({ resultado: 'atualizada', versao: 9 })
    expect(readdirSync(p.dir).some((n) => /dpapi|LocalAppData/i.test(n))).toBe(false)
  })

  it('instalador SEM a chave embarcada: nada é instalado nem gravado (sem pedir nada)', async () => {
    const e = emissao()
    const p = perfil(e, { chave: null })
    await p.comHistorico()
    const antes = p.fotografia()
    expect(await instalarBaseDisponivel(p.dep())).toEqual({ resultado: 'sem-chave' })
    expect((await obterEstadoBase(p.dep())).situacao).toBe('sem-chave')
    expect(p.fotografia()).toBe(antes)
    expect(p.backups()).toEqual([])
  })

  it('chave embarcada de OUTRA emissão ou ilegível: recusada antes de qualquer escrita', async () => {
    const e = emissao()
    const outra = perfil(e, { chave: gerarChaveCifraBase() })
    const antes = outra.fotografia()
    expect(await instalarBaseDisponivel(outra.dep())).toEqual({ resultado: 'recusada', codigo: 'chave-incompativel' })
    expect(outra.fotografia()).toBe(antes)
    const ilegivel = perfil(e)
    writeFileSync(path.join(ilegivel.recursos, NOME_ARQUIVO_CHAVE_EMBARCADA), '{"formato":1,"id":"x"}')
    expect(await instalarBaseDisponivel(ilegivel.dep())).toEqual({ resultado: 'recusada', codigo: 'chave-ilegivel' })
    expect(ilegivel.backups()).toEqual([])
  })

  it('mesma emissão com bytes errados (id certo): a cifra autenticada recusa; nada gravado', async () => {
    const e = emissao()
    const p = perfil(e, { chave: { id: e.chaveCifra.id, chave: gerarChaveCifraBase().chave } })
    const antes = p.fotografia()
    expect(await instalarBaseDisponivel(p.dep())).toMatchObject({ resultado: 'recusada', codigo: 'autenticacao' })
    expect(p.fotografia()).toBe(antes)
    expect(p.backups()).toEqual([])
  })

  it('pacote adulterado: a assinatura Ed25519 recusa ANTES de decifrar; nada gravado', async () => {
    const e = emissao()
    const bytes = Buffer.from(selarPacoteBase({ conteudo: montarBaseConhecimento(fontes()).conteudo, versaoBase: 9, chaveCifra: e.chaveCifra, chaveAssinatura: e.par.privada }))
    bytes[bytes.length - 20]! ^= 0x01
    const p = perfil(e, { pacote: bytes })
    const antes = p.fotografia()
    expect((await instalarBaseDisponivel(p.dep())).resultado).toBe('recusada')
    expect(p.fotografia()).toBe(antes)
    expect(p.backups()).toEqual([])
  })

  it('pacote assinado por chave que o instalador NÃO conhece: recusado mesmo com a chave de conteúdo certa', async () => {
    const e = emissao()
    const p = perfil(e)
    writeFileSync(path.join(p.recursos, 'chaves-publicas.json'), serializarChavesPublicas([gerarParAssinaturaBase().publica]))
    expect((await instalarBaseDisponivel(p.dep())).resultado).toBe('recusada')
    expect(p.backups()).toEqual([])
  })

  it('durante uma importação → ocupado, nada gravado', async () => {
    const e = emissao()
    const p = perfil(e)
    const antes = p.fotografia()
    expect(await instalarBaseDisponivel(p.dep({ ocupado: () => true }))).toEqual({ resultado: 'ocupado' })
    expect(p.fotografia()).toBe(antes)
  })

  it('dois perfis independentes (dois computadores): ambos instalam sozinhos; nenhum dado de um aparece no outro', async () => {
    const e = emissao()
    const casa = perfil(e)
    const trabalho = perfil(e)
    await casa.comHistorico()
    expect((await instalarBaseDisponivel(casa.dep())).resultado).toBe('instalada')
    expect((await instalarBaseDisponivel(trabalho.dep())).resultado).toBe('instalada')
    expect(Number((trabalho.opened.sqlite.prepare('SELECT COUNT(*) n FROM documento_fisico').get() as { n: number }).n)).toBe(0)
    expect(Number((casa.opened.sqlite.prepare('SELECT COUNT(*) n FROM documento_fisico').get() as { n: number }).n)).toBe(3)
  })

  it('versão nova da MESMA emissão nos recursos: instala sozinha na abertura seguinte', async () => {
    const e = emissao()
    const p = perfil(e)
    await instalarBaseDisponivel(p.dep())
    writeFileSync(path.join(p.recursos, 'base-v10.aureonpack'), selarPacoteBase({ conteudo: montarBaseConhecimento(fontes()).conteudo, versaoBase: 10, chaveCifra: e.chaveCifra, chaveAssinatura: e.par.privada }))
    expect((await instalarBaseDisponivel(p.dep())).resultado).toBe('instalada')
    expect((await obterEstadoBase(p.dep())).versaoAtiva).toBe(10)
  })
})

describe('reclassificação retomável e auditável', () => {
  it('sem queda: classifica pelas regras do pacote, preserva a decisão manual e liga cada alteração do histórico à execução', async () => {
    const e = emissao()
    const p = perfil(e)
    const { a, b, m } = await p.comHistorico()
    const r = await instalarBaseDisponivel(p.dep())
    expect(r).toMatchObject({ resultado: 'instalada', fatos: { baseInstalada: true, chaveGravada: true, reclassificacao: 'concluida' } })
    expect(p.categoria(a)).toMatchObject({ categoria: 'Casa', subcategoria: 'Manutenção' })
    expect(p.categoria(b)).toMatchObject({ categoria: 'Lazer', subcategoria: 'Viagem' })
    expect(p.categoria(m)).toMatchObject({ categoria: 'Lazer', subcategoria: 'Viagem', origem: 'manual' })
    const [exec] = await listarExecucoesAtivacao(p.opened.db)
    expect(exec).toMatchObject({ estado: 'concluida', etapaConcluida: 'patrimonio', retomadas: 0, backupCriado: true })
    const ligados = p.opened.sqlite.prepare('SELECT entidade_definitiva_id FROM classificacao_historico WHERE execucao_base_id = ?').all(exec!.id) as Array<{ entidade_definitiva_id: number }>
    expect(new Set(ligados.map((l) => l.entidade_definitiva_id))).toEqual(new Set([a, b]))
    expect((p.opened.sqlite.prepare('SELECT efeitos_json FROM base_ativacao_execucao WHERE id = ?').get(exec!.id) as { efeitos_json: string | null }).efeitos_json).toBeNull()
    expect(p.backups().every((n) => n.endsWith('.db'))).toBe(true)
  })

  const ETAPAS: PontoFalhaAtivacao[] = ['apos-instalacao', 'apos-efeitos', 'apos-cartoes', 'apos-despesas']
  it.each(ETAPAS)('queda em "%s": o boot retoma até concluída e o resultado é IGUAL ao de uma execução sem queda', async (ponto) => {
    const e = emissao()
    const controle = perfil(e)
    await controle.comHistorico()
    await instalarBaseDisponivel(controle.dep())

    const p = perfil(e)
    await p.comHistorico()
    expect(await instalarBaseDisponivel(p.dep(comQueda(ponto)))).toMatchObject({ resultado: 'recusada', fatos: { baseInstalada: true, reclassificacao: 'pendente' } })
    expect((await listarExecucoesAtivacao(p.opened.db))[0]!.estado).toBe('em-andamento')

    expect((await retomarAtivacaoPendente(p.dep())).retomada).toBe(true)
    const [exec] = await listarExecucoesAtivacao(p.opened.db)
    expect(exec).toMatchObject({ estado: 'concluida', etapaConcluida: 'patrimonio', retomadas: 1 })
    expect(p.classificacoes()).toEqual(controle.classificacoes())
    expect(await retomarAtivacaoPendente(p.dep())).toEqual({ retomada: false })
    expect((p.classificacoes() as Array<{ origem: string | null }>).filter((c) => c.origem === 'manual')).toHaveLength(1)
  })

  it.each(['antes-registrar-despesas', 'antes-registrar-patrimonio'] as PontoFalhaAtivacao[])('queda em "%s" (etapa alterou e não se registrou): os totais do histórico são IGUAIS aos de uma execução sem queda', async (ponto) => {
    const e = emissao()
    const controle = perfil(e)
    await controle.comHistorico()
    const rc = await instalarBaseDisponivel(controle.dep())
    const [execControle] = await listarExecucoesAtivacao(controle.opened.db)

    const p = perfil(e)
    await p.comHistorico()
    await instalarBaseDisponivel(p.dep(comQueda(ponto)))
    const ret = await retomarAtivacaoPendente(p.dep())
    expect(ret.retomada).toBe(true)
    const [exec] = await listarExecucoesAtivacao(p.opened.db)
    expect(exec).toMatchObject({ estado: 'concluida', retomadas: 1 })
    expect(execControle!.reavaliadas).toBeGreaterThan(0)
    expect({ reavaliadas: exec!.reavaliadas, posicoes: exec!.posicoes, preservadas: exec!.preservadas, falhas: exec!.falhas })
      .toEqual({ reavaliadas: execControle!.reavaliadas, posicoes: execControle!.posicoes, preservadas: execControle!.preservadas, falhas: execControle!.falhas })
    expect(ret.retomada && ret.reavaliadas).toBe(rc.resultado === 'instalada' ? rc.reavaliadas : -1)
    expect(p.classificacoes()).toEqual(controle.classificacoes())
  })

  it.each(['apos-efeitos', 'antes-registrar-despesas'] as PontoFalhaAtivacao[])('Queda em "%s": a transferência própria aprovada sai da retomada com a MESMA regra de origem', async (ponto) => {
    const e = emissao()
    const controle = perfil(e)
    const tc = controle.lancamento('PIX RECEBIDO TITULAR FICTICIO', 5000)
    await instalarBaseDisponivel(controle.dep())
    const origem = (o: OpenedDatabase, id: number) => o.sqlite.prepare('SELECT tipo_economico, categoria, origem, regra_base_id, regra_base_versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id)
    const regra = controle.opened.sqlite.prepare("SELECT id, versao FROM base_regra WHERE alertas_json LIKE '%TransferenciaInterna%'").get() as { id: number; versao: number }
    expect(origem(controle.opened, tc)).toEqual({ tipo_economico: 'TransferenciaInterna', categoria: null, origem: 'regra', regra_base_id: regra.id, regra_base_versao: regra.versao })

    const p = perfil(e)
    const t = p.lancamento('PIX RECEBIDO TITULAR FICTICIO', 5000)
    await instalarBaseDisponivel(p.dep(comQueda(ponto)))
    expect((await retomarAtivacaoPendente(p.dep())).retomada).toBe(true)
    expect(origem(p.opened, t)).toEqual(origem(controle.opened, tc))
  })
})

describe('fatos persistidos fiéis em cada falha', () => {
  it('falha na CÓPIA de segurança: sem base; o .parcial nunca parece backup válido', async () => {
    const e = emissao()
    const p = perfil(e)
    await p.comHistorico()
    const antes = p.fotografia()
    expect(await instalarBaseDisponivel(p.dep(comQueda('backup-copiado')))).toMatchObject({ resultado: 'recusada', codigo: 'backup-falhou', fatos: { backupArquivo: null, baseInstalada: false } })
    expect(p.fotografia()).toBe(antes)
    expect(p.backups().filter((n) => n.endsWith('.db'))).toEqual([])
  })

  it('falha DENTRO da transação: desfeita; backup criado; nenhuma base, nenhuma execução', async () => {
    const e = emissao()
    const p = perfil(e)
    await p.comHistorico()
    const antes = p.fotografia()
    expect(await instalarBaseDisponivel(p.dep(comQueda('na-transacao')))).toMatchObject({ resultado: 'recusada', codigo: 'instalacao-falhou', fatos: { baseInstalada: false, reclassificacao: 'nao-iniciada' } })
    expect(p.fotografia()).toBe(antes)
    expect(p.backups().filter((n) => n.endsWith('.db'))).toHaveLength(1)
    expect(Number((p.opened.sqlite.prepare('SELECT COUNT(*) n FROM base_ativacao_execucao').get() as { n: number }).n)).toBe(0)
  })

  it('queda depois de instalar: "instalada, reclassificação pendente" e o progresso é o das etapas gravadas', async () => {
    const e = emissao()
    const p = perfil(e)
    await p.comHistorico()
    const r = await instalarBaseDisponivel(p.dep(comQueda('apos-cartoes')))
    expect((p.opened.sqlite.prepare('SELECT etapa_concluida FROM base_ativacao_execucao').get() as { etapa_concluida: string }).etapa_concluida).toBe('cartoes')
    expect(r).toMatchObject({ resultado: 'recusada', fatos: { baseInstalada: true, etapasConcluidas: 3 } })
  })
})

describe('varredura de segredo', () => {
  it('K não aparece no banco, nos backups, na resposta nem em nenhum log durante a instalação automática', async () => {
    const e = emissao()
    const p = perfil(e)
    await p.comHistorico()
    const registros: string[] = []
    const espioes = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { registros.push(a.map(String).join(' ')) }))
    let r
    try {
      r = await instalarBaseDisponivel(p.dep())
    } finally { espioes.forEach((s) => s.mockRestore()) }
    expect(r.resultado).toBe('instalada')
    const chave = Buffer.from(e.chaveCifra.chave)
    const agulhas = [chave.toString('base64'), chave.toString('hex')]
    for (const t of [JSON.stringify(r), ...registros]) for (const agulha of agulhas) expect(t.includes(agulha)).toBe(false)
    p.opened.sqlite.pragma('wal_checkpoint(TRUNCATE)')
    for (const a of [path.join(p.dir, 'aureon.db'), ...p.backups().map((n) => path.join(p.dir, 'backups-base', n))]) {
      const bytes = readFileSync(a)
      expect(bytes.indexOf(chave), a).toBe(-1)
      for (const agulha of agulhas) expect(bytes.indexOf(Buffer.from(agulha, 'utf8')), a).toBe(-1)
    }
  })
})
