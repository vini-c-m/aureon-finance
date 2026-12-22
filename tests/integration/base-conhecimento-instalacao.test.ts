import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacao, obterOrigemClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { gerarChaveCifraBase, gerarParAssinaturaBase, selarPacoteBase, type ChaveCifraBase } from '../../app/secrets/pacote-base-conhecimento.js'
import { criarArmazemChaveBaseLocal } from '../../app/secrets/chave-base-local.js'
import type { ProtetorLocal } from '../../app/secrets/chaves-base-conhecimento-dev.js'
import { serializarChavesPublicas, lerChavesPublicasConfiaveis } from '../../app/secrets/chaves-publicas-base.js'
import { copiarBancoSqlite, fontesDaBase, instalarBaseDisponivel, obterEstadoBase, reverterBaseServico, type DependenciasBase } from '../../app/application/base-conhecimento-servico.js'
import { listarHistoricoBase, listarRegrasBaseParaCorrespondencia, listarTaxonomiaBase, obterBaseAtiva } from '../../app/persistence/repositorio-base-conhecimento.js'

/** A chave de conteúdo informada diretamente (como a embarcada no instalador entrega). Cópia: o serviço pode zerá-la. */
const copiaChave = (k: { id: string; chave: Uint8Array }) => ({ id: k.id, chave: Uint8Array.from(k.chave) })

/**
 * Instalação, ativação e reversão da base de conhecimento, com banco descartável e pacotes 100% SINTÉTICOS (chaves efêmeras): idempotência
 * atualização automática, reversão, backup prévio, chave só guardada após instalação, pacote adulterado/sem confiança recusado e prioridade das
 * decisões manuais. O motor real (`aplicarClassificacaoPorRegra`) é quem classifica.
 */
let tempDir: string
let pastaPacotes: string
let opened: OpenedDatabase
let seq = 0
const protetorFalso: ProtetorLocal = { proteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a), desproteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a) }

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-base-'))
  pastaPacotes = path.join(tempDir, 'pacotes')
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
  }
})

function fontes(regras: Array<{ chave: string; categoria: string; subcategoria: string; sentido?: 'entrada' | 'saida' }>, extra: Partial<FontesBaseConhecimento['despesas']> = {}): FontesBaseConhecimento {
  return {
    despesas: {
      planoDeContas: [
        { categoria: 'Casa', subcategoria: 'Manutenção' },
        { categoria: 'Lazer', subcategoria: 'Viagem' },
        { categoria: 'Receitas', subcategoria: 'Estornos' },
        { categoria: 'Fundos', subcategoria: 'Analisar' }
      ],
      tabRegras: [],
      // cada regra vem de DUAS compras independentes do histórico (uma compra isolada fica em revisão: ver `suporte_insuficiente`)
      historico: regras.flatMap((r, i) => [0, 1].map((k) => ({ palavraChave: r.chave, categoria: r.categoria, subcategoria: r.subcategoria, sentido: r.sentido ?? null, ancora: `compra-${i}-${k}` }))),
      regrasComplementares: [],
      extensoesTaxonomia: [],
      mapeamentoCategoriaEmissor: [],
      ...extra
    },
    patrimonio: { taxonomia: [{ categoria: 'Renda Variável', subcategoria: 'Ações' }], mapeamentoAtivos: [{ palavraChave: 'ATIV3', categoria: 'Renda Variável', subcategoria: 'Ações' }] }
  }
}

interface Emissao {
  chaveCifra: ChaveCifraBase
  par: ReturnType<typeof gerarParAssinaturaBase>
}
const emissao: () => Emissao = () => ({ chaveCifra: gerarChaveCifraBase(), par: gerarParAssinaturaBase() })

function gravarPacote(e: Emissao, versao: number, f: FontesBaseConhecimento, nome = `base-v${versao}.aureonpack`): string {
  const { conteudo } = montarBaseConhecimento(f)
  const bytes = selarPacoteBase({ conteudo, versaoBase: versao, chaveCifra: e.chaveCifra, chaveAssinatura: e.par.privada })
  mkdirSync(pastaPacotes, { recursive: true })
  const arquivo = path.join(pastaPacotes, nome)
  writeFileSync(arquivo, bytes)
  writeFileSync(path.join(pastaPacotes, 'chaves-publicas.json'), serializarChavesPublicas([e.par.publica]))
  return arquivo
}

function dependencias(extra: Partial<DependenciasBase> = {}): DependenciasBase {
  const armazem = criarArmazemChaveBaseLocal({ LOCALAPPDATA: path.join(tempDir, 'AppData') }, protetorFalso)
  return {
    db: opened.db,
    diretoriosPacotes: [pastaPacotes],
    chavesPublicas: () => lerChavesPublicasConfiaveis([pastaPacotes]),
    armazemChave: armazem,
    ...extra
  }
}

function lancamento(descricao: string, centavos: number): number {
  const agora = '2026-03-01T00:00:00.000Z'
  const doc = `doc-base-${++seq}`
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.xlsx`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid)
  const payload = JSON.stringify({ data: '2026-03-10', descricaoLancamento: descricao, detalheLancamento: null, identificadorDocumentoBanco: null, direcaoDeclarada: null })
  return Number(opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', ?, ?, ?, 2026, 3)").run(item, centavos, payload, agora).lastInsertRowid)
}
const classif = (id: number) =>
  opened.sqlite.prepare('SELECT categoria, subcategoria, origem, regra_base_id, regra_base_versao, regra_categorizacao_id FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as
    | { categoria: string | null; subcategoria: string | null; origem: string | null; regra_base_id: number | null; regra_base_versao: number | null; regra_categorizacao_id: number | null }
    | undefined
const alvo = (id: number) => (classif(id)?.categoria ? `${classif(id)!.categoria}/${classif(id)!.subcategoria}` : null)
const contar = (t: string) => (opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n

describe('Estados antes da ativação', () => {
  it('sem pacote: nada a fazer; com pacote e sem chave: aguardando o código (nada é lido do pacote)', async () => {
    const dep = dependencias()
    expect(await instalarBaseDisponivel(dep)).toEqual({ resultado: 'sem-pacote' })
    expect((await obterEstadoBase(dep)).situacao).toBe('sem-pacote')

    gravarPacote(emissao(), 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    expect(await instalarBaseDisponivel(dep)).toEqual({ resultado: 'sem-chave' })
    const estado = await obterEstadoBase(dep)
    expect(estado).toMatchObject({ situacao: 'sem-chave', versaoAtiva: null, versaoDisponivel: 1, podeReverter: false, conflitosAbertos: 0 })
    expect(contar('base_regra')).toBe(0)
  })

  it('arquivo que não é pacote é ignorado e sinalizado', async () => {
    const dep = dependencias()
    mkdirSync(pastaPacotes, { recursive: true })
    writeFileSync(path.join(pastaPacotes, 'lixo.aureonpack'), Buffer.from('isto não é um pacote do aureon'))
    expect(await instalarBaseDisponivel(dep)).toEqual({ resultado: 'sem-pacote' })
    expect((await obterEstadoBase(dep)).situacao).toBe('pacote-invalido')
  })
})

describe('Instalação com a chave de conteúdo informada', () => {
  it('chave de outra emissão é recusada e NADA é guardado nem instalado', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    const dep = dependencias()
    expect(await instalarBaseDisponivel(dep, { chaveInformada: gerarChaveCifraBase() })).toEqual({ resultado: 'recusada', codigo: 'chave-incompativel' })
    expect(dep.armazemChave.ler()).toEqual({ estado: 'ausente' })
    expect(contar('base_conhecimento_versao')).toBe(0)
  })

  it('mesma emissão mas chave com bytes errados: recusada (autenticação) e a chave NÃO é guardada', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    const dep = dependencias()
    const errada = { id: e.chaveCifra.id, chave: gerarChaveCifraBase().chave }
    expect(await instalarBaseDisponivel(dep, { chaveInformada: errada })).toEqual({ resultado: 'recusada', codigo: 'autenticacao' })
    expect(dep.armazemChave.ler()).toEqual({ estado: 'ausente' })
    expect(contar('base_conhecimento_versao')).toBe(0)
  })

  it('chave certa: instala, guarda a chave, classifica o que estava sem categoria e é IDEMPOTENTE', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    const sem = lancamento('LOJA SINTETICA CENTRO', -5000)
    const dep = dependencias()

    const r = await instalarBaseDisponivel(dep, { chaveInformada: copiaChave(e.chaveCifra) })
    expect(r).toMatchObject({ resultado: 'instalada', versao: 1, reavaliadas: 1, manualPreservada: 0, falhas: 0 })
    expect(dep.armazemChave.ler()).toMatchObject({ estado: 'presente' })
    expect(alvo(sem)).toBe('Casa/Manutenção')
    expect(classif(sem)).toMatchObject({ origem: 'regra', regra_categorizacao_id: null, regra_base_versao: 1 })
    expect(classif(sem)!.regra_base_id).not.toBeNull()

    const antes = { regras: contar('base_regra'), tax: contar('base_taxonomia'), hist: contar('base_conhecimento_historico') }
    expect(await instalarBaseDisponivel(dep)).toEqual({ resultado: 'atualizada', versao: 1 })
    expect(await instalarBaseDisponivel(dep, { chaveInformada: copiaChave(e.chaveCifra) })).toEqual({ resultado: 'atualizada', versao: 1 })
    expect({ regras: contar('base_regra'), tax: contar('base_taxonomia'), hist: contar('base_conhecimento_historico') }).toEqual(antes)
    expect(await obterEstadoBase(dep)).toMatchObject({ situacao: 'instalada', versaoAtiva: 1, podeReverter: true })
    expect((await listarTaxonomiaBase(opened.db, 'despesas')).length).toBeGreaterThan(0)
    expect((await listarTaxonomiaBase(opened.db, 'patrimonio'))).toEqual([{ categoria: 'Renda Variável', subcategoria: 'Ações' }])
  })

  it('pacote ativado e depois só a chave guardada: a ATUALIZAÇÃO seguinte instala sozinha, sem pedir código, e a versão anterior é preservada', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    const id = lancamento('LOJA SINTETICA CENTRO', -5000)
    const dep = dependencias()
    await instalarBaseDisponivel(dep, { chaveInformada: copiaChave(e.chaveCifra) })
    expect(alvo(id)).toBe('Casa/Manutenção')

    gravarPacote(e, 2, fontes([{ chave: 'loja sintetica', categoria: 'Lazer', subcategoria: 'Viagem' }]))
    expect((await obterEstadoBase(dep)).situacao).toBe('atualizacao-pendente')
    const r = await instalarBaseDisponivel(dep)
    expect(r).toMatchObject({ resultado: 'instalada', versao: 2, falhas: 0 })
    expect(alvo(id)).toBe('Lazer/Viagem')
    expect(classif(id)).toMatchObject({ regra_base_versao: 2 })
    expect(contar('base_conhecimento_versao')).toBe(2)
    expect((await listarHistoricoBase(opened.db)).map((h) => [h.acao, h.versaoAnterior, h.versaoNova])).toEqual([['instalar', null, 1], ['instalar', 1, 2]])
  })
})

describe('Pacote não confiável', () => {
  it('adulterado, sem chave pública confiável ou assinado por desconhecido: recusado, nada instalado', async () => {
    const e = emissao()
    const arquivo = gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    const dep = dependencias()
    const informada = e.chaveCifra

    const bytes = readFileSync(arquivo)
    const adulterado = Buffer.from(bytes)
    adulterado[adulterado.length - 10] = adulterado[adulterado.length - 10]! ^ 0x01
    writeFileSync(arquivo, adulterado)
    const r1 = await instalarBaseDisponivel(dep, { chaveInformada: informada })
    expect(r1).toEqual({ resultado: 'recusada', codigo: 'assinatura' })

    writeFileSync(arquivo, bytes)
    expect(await instalarBaseDisponivel(dependencias({ chavesPublicas: () => [] }), { chaveInformada: informada })).toEqual({ resultado: 'recusada', codigo: 'sem-chave-confiavel' })
    expect(await instalarBaseDisponivel(dependencias({ chavesPublicas: () => [gerarParAssinaturaBase().publica] }), { chaveInformada: informada })).toEqual({ resultado: 'recusada', codigo: 'chave-assinatura-desconhecida' })
    expect(contar('base_conhecimento_versao')).toBe(0)
    expect(dep.armazemChave.ler()).toEqual({ estado: 'ausente' })
  })
})

describe('Backup prévio', () => {
  it('copia o banco ANTES de instalar; falha no backup impede a instalação', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    const pastaBackup = path.join(tempDir, 'backups')
    const dep = dependencias({ copiarBanco: copiarBancoSqlite(opened.sqlite), diretorioBackups: pastaBackup })
    const r = await instalarBaseDisponivel(dep, { chaveInformada: e.chaveCifra })
    expect(r.resultado).toBe('instalada')
    const historico = opened.sqlite.prepare('SELECT backup_arquivo FROM base_conhecimento_historico').get() as { backup_arquivo: string }
    expect(historico.backup_arquivo).toMatch(/pre-base-v1-\d{14}\.db$/)
    expect(existsSync(historico.backup_arquivo)).toBe(true)

    const e2 = emissao()
    gravarPacote(e2, 2, fontes([]))
    const falha = dependencias({ copiarBanco: () => { throw new Error('disco cheio') }, diretorioBackups: pastaBackup })
    expect(await instalarBaseDisponivel(falha, { chaveInformada: e2.chaveCifra })).toEqual({ resultado: 'recusada', codigo: 'backup-falhou', fatos: { backupArquivo: null, backupCriadoEm: null, baseInstalada: false, chaveGravada: false, reclassificacao: 'nao-iniciada', execucaoId: null, etapasConcluidas: 0 } })
    expect((await obterBaseAtiva(opened.db))?.versao).toBe(1)
  })
})

describe('Reversão', () => {
  it('volta à versão anterior (nada apagado), reavalia, e o pacote revertido NÃO é reinstalado sozinho', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    const id = lancamento('LOJA SINTETICA CENTRO', -5000)
    const dep = dependencias()
    await instalarBaseDisponivel(dep, { chaveInformada: e.chaveCifra })
    gravarPacote(e, 2, fontes([{ chave: 'loja sintetica', categoria: 'Lazer', subcategoria: 'Viagem' }]))
    await instalarBaseDisponivel(dep)
    expect(alvo(id)).toBe('Lazer/Viagem')

    const r = await reverterBaseServico(dep)
    expect(r).toMatchObject({ resultado: 'revertida', de: 2, para: 1 })
    expect(alvo(id)).toBe('Casa/Manutenção')
    expect(contar('base_conhecimento_versao')).toBe(2)
    expect((await obterBaseAtiva(opened.db))?.versao).toBe(1)
    expect(await instalarBaseDisponivel(dep)).toEqual({ resultado: 'atualizada', versao: 1 }) // v2 continua no disco, mas não volta sozinha

    const r2 = await reverterBaseServico(dep)
    expect(r2).toMatchObject({ resultado: 'revertida', de: 1, para: null })
    expect(alvo(id)).toBeNull() // sem base, a classificação automática que só ela sustentava é retirada
    expect(await reverterBaseServico(dep)).toEqual({ resultado: 'recusada', codigo: 'sem-versao-ativa' })
  })
})

describe('Prioridade das decisões do usuário', () => {
  it('classificação MANUAL nunca é sobrescrita pela instalação, pela atualização nem pela reversão', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    const manual = lancamento('LOJA SINTETICA CENTRO', -5000)
    const origem = await obterOrigemClassificacao(opened.db, manual)
    await corrigirClassificacao(opened.db, manual, origem.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Viagem' } }, { origem: 'manual' })
    const automatica = lancamento('LOJA SINTETICA NORTE', -7000)
    const dep = dependencias()

    const r = await instalarBaseDisponivel(dep, { chaveInformada: e.chaveCifra })
    expect(r).toMatchObject({ resultado: 'instalada', manualPreservada: 1 })
    expect(alvo(manual)).toBe('Lazer/Viagem')
    expect(classif(manual)!.origem).toBe('manual')
    expect(alvo(automatica)).toBe('Casa/Manutenção')

    gravarPacote(e, 2, fontes([{ chave: 'loja sintetica', categoria: 'Receitas', subcategoria: 'Estornos', sentido: 'entrada' }]))
    await instalarBaseDisponivel(dep)
    await reverterBaseServico(dep)
    expect(alvo(manual)).toBe('Lazer/Viagem')
    expect(classif(manual)!.origem).toBe('manual')
  })
})

describe('O motor usa as regras do pacote (sentido, revisão, bloqueio)', () => {
  it('estorno × compra parcelada: a regra de entrada só vale na entrada, a de saída só na saída', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([
      { chave: 'loja sintetica 02/06', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' },
      { chave: 'loja sintetica', categoria: 'Receitas', subcategoria: 'Estornos', sentido: 'entrada' }
    ]))
    const compra = lancamento('LOJA SINTETICA', -5000)
    const estorno = lancamento('LOJA SINTETICA', 5000)
    await instalarBaseDisponivel(dependencias(), { chaveInformada: e.chaveCifra })
    expect(alvo(compra)).toBe('Casa/Manutenção')
    expect(alvo(estorno)).toBe('Receitas/Estornos')
  })

  it('"Analisar" do usuário no pacote bloqueia; regra comum do pacote classifica', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([
      { chave: 'obra sintetica', categoria: 'Casa', subcategoria: 'Manutenção' },
      { chave: 'obra sintetica', categoria: 'Fundos', subcategoria: 'Analisar' },
      { chave: 'loja comum', categoria: 'Lazer', subcategoria: 'Viagem' }
    ]))
    const obra = lancamento('OBRA SINTETICA LTDA', -9000)
    const comum = lancamento('LOJA COMUM CENTRO', -3000)
    await instalarBaseDisponivel(dependencias(), { chaveInformada: e.chaveCifra })
    expect(alvo(obra)).toBeNull()
    expect(alvo(comum)).toBe('Lazer/Viagem')
    const { emRevisao } = await listarRegrasBaseParaCorrespondencia(opened.db)
    expect(emRevisao.some((r) => r.chaveNormalizada === 'obra sintetica')).toBe(true)
  })

  it('o motor continua classificando uma transação nova pela versão ATIVA (sem reavaliação)', async () => {
    const e = emissao()
    gravarPacote(e, 1, fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }]))
    await instalarBaseDisponivel(dependencias(), { chaveInformada: e.chaveCifra })
    const nova = lancamento('LOJA SINTETICA SUL', -1200)
    await aplicarClassificacaoPorRegra(opened.db, nova)
    expect(alvo(nova)).toBe('Casa/Manutenção')
  })
})

describe('pós-E6 — confiança das chaves públicas vem só dos recursos do aplicativo', () => {
  const dataUsuario = () => path.join(tempDir, 'dados-usuario')
  const recursos = () => path.join(tempDir, 'recursos')
  const depFontes = () => ({ ...dependencias(), ...fontesDaBase(recursos(), dataUsuario()) })
  function gravarEm(dir: string, bytes: Uint8Array | null, chaves: Array<ReturnType<typeof gerarParAssinaturaBase>['publica']> | null) {
    mkdirSync(dir, { recursive: true })
    if (bytes) writeFileSync(path.join(dir, 'base-v1.aureonpack'), bytes)
    if (chaves) writeFileSync(path.join(dir, 'chaves-publicas.json'), serializarChavesPublicas(chaves))
  }
  const selar = (e: Emissao) =>
    selarPacoteBase({ conteudo: montarBaseConhecimento(fontes([{ chave: 'loja sintetica', categoria: 'Casa', subcategoria: 'Manutenção' }])).conteudo, versaoBase: 1, chaveCifra: e.chaveCifra, chaveAssinatura: e.par.privada })

  it('chave pública só na pasta do usuário é ignorada: pacote dela é recusado e nada é instalado nem guardado', async () => {
    const atacante = emissao()
    gravarEm(dataUsuario(), selar(atacante), [atacante.par.publica])
    const dep = depFontes()
    expect(await instalarBaseDisponivel(dep, { chaveInformada: atacante.chaveCifra })).toEqual({ resultado: 'recusada', codigo: 'sem-chave-confiavel' })
    expect(contar('base_conhecimento_versao')).toBe(0)
    expect(dep.armazemChave.ler()).toEqual({ estado: 'ausente' })
  })

  it('com chave confiável nos recursos, pacote de OUTRA chave (mesmo listada na pasta do usuário) é recusado', async () => {
    const legitimo = emissao()
    const atacante = emissao()
    gravarEm(recursos(), null, [legitimo.par.publica])
    gravarEm(dataUsuario(), selar(atacante), [atacante.par.publica])
    expect(await instalarBaseDisponivel(depFontes(), { chaveInformada: atacante.chaveCifra })).toEqual({ resultado: 'recusada', codigo: 'chave-assinatura-desconhecida' })
    expect(contar('base_conhecimento_versao')).toBe(0)
  })

  it('substituição: o mesmo id apontando, na pasta do usuário, para outra chave pública não substitui a dos recursos', async () => {
    const legitimo = emissao()
    const atacante = emissao()
    gravarEm(recursos(), null, [legitimo.par.publica])
    // pacote legítimo (atualização) na pasta do usuário, junto de um arquivo de chaves adulterado que reivindica o mesmo id com a chave do atacante
    gravarEm(dataUsuario(), selar(legitimo), [{ id: legitimo.par.publica.id, publica: atacante.par.publica.publica }])
    expect(await instalarBaseDisponivel(depFontes(), { chaveInformada: legitimo.chaveCifra })).toMatchObject({ resultado: 'instalada', versao: 1 })
  })

  it('controle positivo: pacote assinado por chave dos recursos instala, mesmo vindo da pasta do usuário', async () => {
    const legitimo = emissao()
    gravarEm(recursos(), null, [legitimo.par.publica])
    gravarEm(dataUsuario(), selar(legitimo), null)
    expect(await instalarBaseDisponivel(depFontes(), { chaveInformada: legitimo.chaveCifra })).toMatchObject({ resultado: 'instalada', versao: 1 })
  })
})
