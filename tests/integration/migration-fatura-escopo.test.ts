import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { runMigrations, runMigrationsParcialSomenteParaTestes } from '../../app/persistence/migrations.js'

/** Migrations aditivas 23–27: criam estruturas sem alterar linhas financeiras pré-existentes. */
let dir: string
let sqlite: Database.Database

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-migration-fatura-'))
  sqlite = new Database(path.join(dir, 'a.db'))
  sqlite.pragma('foreign_keys = ON')
})
afterEach(() => {
  sqlite.close()
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const tabelas = () => (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
const impressao = (nomes: string[]) => createHash('sha256').update(JSON.stringify(nomes.map((t) => [t, sqlite.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()]))).digest('hex')

describe('migrations 23 a 27 — estruturas aditivas', () => {
  it('22 → 31: cria apenas estruturas novas, preserva linhas pré-existentes e continua idempotente', () => {
    expect(runMigrationsParcialSomenteParaTestes(sqlite, 22)).toBe(22)
    sqlite.prepare('INSERT INTO documento_fisico (id, criado_em) VALUES (?, ?)').run('DOC1', '2026-01-01T00:00:00.000Z')
    const antesTabelas = tabelas()
    // `schema_migrations` ganha exatamente as linhas 23 e 24 (verificado abaixo); todas as demais tabelas pré-existentes ficam idênticas.
    const comparaveis = antesTabelas.filter((t) => t !== 'schema_migrations')
    const antes = impressao(comparaveis)
    const versoesAntes = (sqlite.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((v) => v.version)

    expect(runMigrations(sqlite)).toBe(73)
    expect(tabelas().filter((t) => !antesTabelas.includes(t)).sort()).toEqual(
      [
        'fatura_escopo',
        'fatura_escopo_historico',
        'fatura_vigencia_decisao',
        'fatura_vigencia_decisao_historico',
        'fluxo_correspondencia_candidata',
        'fluxo_decisao',
        'fluxo_decisao_historico',
        'pagamento_fatura_vinculo',
        'pagamento_fatura_vinculo_historico',
        'classificacao_lote',
        'classificacao_lote_item',
        'c6_fatura_competencia_decisao',
        'c6_fatura_competencia_decisao_membro',
        'c6_fatura_competencia_decisao_historico',
        'ocr_documento',
        'ocr_linha',
        'ocr_decisao',
        'ocr_decisao_historico',
        'ocr_promocao',
        'bem_manual',
        'bem_manual_historico',
        'regra_aprendida_classificacao_transacao',
        'regra_aprendida_classificacao_transacao_evidencia',
        'regra_aprendida_classificacao_transacao_historico',
        'regra_aprendida_classificacao_transacao_excecao',
        'documento_retido',
        'carteira_usuario',
        'ativo_declaracao_usuario',
        'fatura_ocr_correspondencia_decisao',
        'santander_revisao_decisao',
        'santander_revisao_decisao_historico',
        'santander_revisao_promocao',
        'renda_pendente_qualificacao_decisao',
        'btg_continuidade_chave',
        'continuidade_documental_chave',
        'identidade_conta_referencia_historico',
        'ocr_processamento_pendente',
        'rotacao_inventario_documental',
        'titularidade_vinculo',
        'titularidade_vinculo_historico',
        'identidade_variacao_decisao',
        'identidade_variacao_historico',
        'documento_exclusao',
        'documento_exclusao_historico',
        'categoria_alias',
        'categoria_alias_historico',
        'regra_terceiros',
        'regra_terceiros_evidencia',
        'regra_terceiros_historico',
        'pendencia_adiada',
        'base_ativacao_execucao', // migration 64
        'perfil_geracao', // migration 65
        'documento_recusado', // migration 66 (pós-auditori)
        'extrato_sobreposicao', // migration 67
        'extrato_sobreposicao_item', // migration 67
        'ativos_conflito_aceito', // migration 68
        'pagamento_natureza_decisao', // migration 69
        'itau_mes_informado', // migration 70
        'versao_documento_decisao', // migration 71
        'transferencia_entre_titulares_identificada', // migration 72
        'derivacao_pendente', // migration 73 (pós-homologação 2027, S2+S3)
        'base_conhecimento_versao',
        'base_conhecimento_ativa',
        'base_conhecimento_historico',
        'base_regra',
        'base_taxonomia',
        'base_mapeamento',
        'base_equivalencia',
        'titular_documental_variante',
        'transferencia_propria_prova',
        'transferencia_propria_presuncao',
        'transferencia_entre_titulares_prova',
        'base_compra',
        'base_aprendida',
        'extrato_santander_divergencia_saldo',
        'movimentacao_manual',
        'movimentacao_manual_historico',
        'santander_cartao_correcao',
        'regra_cartao',
        'regra_cartao_historico',
        'identificacao_automatica_ativos',
        'natureza_provada',
        'finalidade_nao_identificada',
        'identificacao_automatica_btg'
      ].sort()
    )
    expect(impressao(comparaveis)).toBe(antes) // nada pré-existente foi tocado
    expect((sqlite.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((v) => v.version)).toEqual([...versoesAntes, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73])
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM fatura_escopo').get()).toEqual({ n: 0 })
    expect(runMigrations(sqlite)).toBe(73) // idempotente
    expect(impressao(comparaveis)).toBe(antes)
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
    expect(sqlite.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })

  it('restrições: estado e evidência válidos, referência ISO, e estado avaliável exige identidade, referência e digests', () => {
    runMigrations(sqlite)
    sqlite.prepare('INSERT INTO documento_fisico (id, criado_em) VALUES (?, ?)').run('DOC1', '2026-01-01T00:00:00.000Z')
    const inserir = (over: Record<string, unknown>) => {
      const v = {
        documento_fisico_id: 'DOC1', instituicao: 'itau', contrato_versao: 1, estado: 'registrado', motivo_estado: null, identidade_evidencia: 'explicita',
        identidade_id: 'x', cartoes_json: '[]', periodo_evidencia: 'explicita', periodo_tipo: 'vencimento', periodo_referencia: '2026-03-10', periodo_parcial: null,
        emissao_declarada: null, itens_quantidade: 1, itens_total_centavos: 100, itens_digests_json: '[]', evidencia_json: null, versao: 1, criado_em: 't', atualizado_em: 't', ...over
      }
      const cols = Object.keys(v)
      sqlite.prepare(`INSERT INTO fatura_escopo (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(v))
    }
    expect(() => inserir({ estado: 'vigente' })).toThrow(/CHECK/) // nenhum estado "vigente" existe
    expect(() => inserir({ instituicao: 'santander' })).toThrow(/CHECK/)
    expect(() => inserir({ identidade_evidencia: 'inferida' })).toThrow(/CHECK/) // inferência não é evidência
    expect(() => inserir({ periodo_referencia: '10/03/2026' })).toThrow(/CHECK/)
    expect(() => inserir({ identidade_id: null })).toThrow(/CHECK/) // registrado sem identidade
    expect(() => inserir({ periodo_referencia: null })).toThrow(/CHECK/)
    expect(() => inserir({ itens_digests_json: null })).toThrow(/CHECK/)
    inserir({ estado: 'indeterminado', identidade_id: null, periodo_referencia: null, itens_digests_json: null }) // indeterminado não exige nada disso
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM fatura_escopo').get()).toEqual({ n: 1 })
    expect(() => inserir({ documento_fisico_id: 'DOC1' })).toThrow(/UNIQUE|PRIMARY/) // um escopo por documento
    expect(() => inserir({ documento_fisico_id: 'INEXISTENTE' })).toThrow(/FOREIGN/)
  })

  it('decisão de fatura: uma ativa por grupo, estados fechados, identidade de 64 hex, referência ISO e escolhido existente', () => {
    runMigrations(sqlite)
    sqlite.prepare('INSERT INTO documento_fisico (id, criado_em) VALUES (?, ?)').run('DOC1', '2026-01-01T00:00:00.000Z')
    const ID = 'a'.repeat(64)
    const inserir = (over: Record<string, unknown>) => {
      const v = { instituicao: 'itau', identidade_id: ID, periodo_referencia: '2026-03-10', documento_escolhido_id: 'DOC1', conjunto_json: '["DOC1"]', correcoes_reconhecidas_json: '{}', chave_solicitacao: 'k1', estado: 'ativa', motivo_estado: null, versao: 1, criado_em: 't', atualizado_em: 't', ...over }
      const cols = Object.keys(v)
      sqlite.prepare(`INSERT INTO fatura_vigencia_decisao (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(v))
    }
    expect(() => inserir({ instituicao: 'c6' })).toThrow(/CHECK/) // só Itaú tem identidade e referência comprovadas
    expect(() => inserir({ identidade_id: 'curta' })).toThrow(/CHECK/)
    expect(() => inserir({ periodo_referencia: '10/03/2026' })).toThrow(/CHECK/)
    expect(() => inserir({ estado: 'vigente' })).toThrow(/CHECK/)
    expect(() => inserir({ documento_escolhido_id: 'INEXISTENTE' })).toThrow(/FOREIGN/)
    inserir({})
    expect(() => inserir({ chave_solicitacao: 'k2' })).toThrow(/UNIQUE/) // no máximo UMA ativa por grupo
    inserir({ chave_solicitacao: 'k3', estado: 'invalidada' }) // o histórico convive com a ativa
    expect(() => inserir({ chave_solicitacao: 'k1', estado: 'revogada' })).toThrow(/UNIQUE/) // chave de solicitação única (idempotência)
  })
})
