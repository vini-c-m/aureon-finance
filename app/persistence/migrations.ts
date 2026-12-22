import type BetterSqlite3 from 'better-sqlite3'
import { resolverPeriodoEntidade } from '../domain/periodo.js'
import { ErroSchemaIncompativel } from './erro-schema-incompativel.js'

interface Migration {
  version: number
  description: string
  up: (db: BetterSqlite3.Database) => void
}

/**
 * Migrations desta fundação. Nenhuma entidade financeira ainda
 * só o necessário para provar o mecanismo de migration, integridade e
 * checagem de chave estrangeira funcionando de verdade.
 */
const migrations: Migration[] = [
  {
    version: 1,
    description: 'app_meta — tabela de prova com FK para schema_migrations',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_meta (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          migration_version INTEGER NOT NULL REFERENCES schema_migrations(version),
          note TEXT NOT NULL
        );
      `)
    }
  },
  {
    version: 2,
    description:
      'Documento_fisico / documento_processamento / registro_extraido / item_proposto — fundação persistente F2-A',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS documento_fisico (
          id TEXT PRIMARY KEY,
          criado_em TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS documento_processamento (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          formato TEXT NOT NULL,
          capacidade TEXT NOT NULL,
          processamento_versao INTEGER NOT NULL,
          criado_em TEXT NOT NULL,
          UNIQUE (documento_fisico_id, formato, capacidade, processamento_versao)
        );

        CREATE TABLE IF NOT EXISTS registro_extraido (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          processamento_id INTEGER NOT NULL REFERENCES documento_processamento(id),
          tipo TEXT NOT NULL,
          ordem INTEGER NOT NULL,
          provenancia_json TEXT NOT NULL CHECK (json_valid(provenancia_json)),
          payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
          criado_em TEXT NOT NULL,
          UNIQUE (processamento_id, tipo, ordem)
        );

        CREATE TABLE IF NOT EXISTS item_proposto (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          registro_extraido_id INTEGER NOT NULL UNIQUE REFERENCES registro_extraido(id),
          tipo TEXT NOT NULL,
          payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
          criado_em TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_documento_processamento_doc ON documento_processamento(documento_fisico_id);
        CREATE INDEX IF NOT EXISTS idx_registro_extraido_processamento ON registro_extraido(processamento_id);
      `)
    }
  },
  {
    version: 3,
    description:
      'decisao_humana / decisao_item — persistência de decisão humana F2-B',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS decisao_humana (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tipo TEXT NOT NULL,
          chave_semantica TEXT,
          resposta_json TEXT NOT NULL CHECK (json_valid(resposta_json)),
          criado_em TEXT NOT NULL,
          UNIQUE (tipo, chave_semantica)
        );

        CREATE TABLE IF NOT EXISTS decisao_item (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          decisao_id INTEGER NOT NULL REFERENCES decisao_humana(id),
          item_proposto_id INTEGER NOT NULL REFERENCES item_proposto(id),
          criado_em TEXT NOT NULL,
          UNIQUE (decisao_id, item_proposto_id)
        );

        CREATE INDEX IF NOT EXISTS idx_decisao_item_decisao ON decisao_item(decisao_id);
        CREATE INDEX IF NOT EXISTS idx_decisao_item_item ON decisao_item(item_proposto_id);
      `)
    }
  },
  {
    version: 4,
    description:
      'entidade_definitiva — Transacao/PosicaoObservada/ReceitaInvestimento, promoção F2-C',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS entidade_definitiva (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          item_proposto_id INTEGER NOT NULL UNIQUE REFERENCES item_proposto(id),
          tipo TEXT NOT NULL CHECK (tipo IN ('transacao','posicao-observada','receita-investimento')),
          valor_principal_centavos INTEGER NOT NULL,
          payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
          confirmado_em TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_entidade_definitiva_tipo ON entidade_definitiva(tipo);
      `)
    }
  },
  {
    version: 5,
    description:
      'classificacao_financeira — camada separada de Categoria/Subcategoria/Tipo Econômico/Carteira',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS classificacao_financeira (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entidade_definitiva_id INTEGER NOT NULL UNIQUE REFERENCES entidade_definitiva(id),
          tipo_economico TEXT CHECK (
            tipo_economico IS NULL OR tipo_economico IN (
              'Despesa','Receita','PagamentoFatura','TransferenciaInterna',
              'AporteInvestimento','ResgateInvestimento','Estorno'
            )
          ),
          categoria TEXT,
          subcategoria TEXT,
          carteira TEXT,
          atualizado_em TEXT NOT NULL,
          CHECK (subcategoria IS NULL OR categoria IS NOT NULL)
        );
      `)
    }
  },
  {
    version: 6,
    description:
      'classificacao_financeira.versao + classificacao_historico — correção auditada',
    up: (db) => {
      db.exec(`
        ALTER TABLE classificacao_financeira ADD COLUMN versao INTEGER NOT NULL DEFAULT 1;

        CREATE TABLE IF NOT EXISTS classificacao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entidade_definitiva_id INTEGER NOT NULL REFERENCES entidade_definitiva(id),
          campo TEXT NOT NULL CHECK (campo IN ('tipoEconomico','categoria','subcategoria','carteira')),
          valor_anterior TEXT,
          valor_novo TEXT,
          alterado_em TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_classificacao_historico_entidade ON classificacao_historico(entidade_definitiva_id);
      `)
    }
  },
  {
    version: 7,
    description:
      'categoria_taxonomia / regra_categorizacao + origem em classificacao_financeira — referências seguras de classificação',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS categoria_taxonomia (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          criado_em TEXT NOT NULL,
          UNIQUE (categoria, subcategoria)
        );

        CREATE TABLE IF NOT EXISTS regra_categorizacao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          palavra_chave TEXT NOT NULL,
          chave_normalizada TEXT NOT NULL,
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','necessita_revisao')),
          motivo_revisao TEXT CHECK (
            motivo_revisao IS NULL OR motivo_revisao IN (
              'placeholder','categoria_fora_do_plano','subcategoria_fora_do_plano','keyword_conflitante'
            )
          ),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          UNIQUE (chave_normalizada, categoria, subcategoria)
        );

        CREATE INDEX IF NOT EXISTS idx_regra_categorizacao_chave ON regra_categorizacao(chave_normalizada);
        CREATE INDEX IF NOT EXISTS idx_regra_categorizacao_estado ON regra_categorizacao(estado);

        ALTER TABLE classificacao_financeira ADD COLUMN origem TEXT CHECK (origem IS NULL OR origem IN ('manual','regra'));
        ALTER TABLE classificacao_financeira ADD COLUMN regra_categorizacao_id INTEGER REFERENCES regra_categorizacao(id);
        ALTER TABLE classificacao_financeira ADD COLUMN regra_versao_aplicada INTEGER;
      `)
    }
  },
  {
    version: 8,
    description:
      'mapeamento_categoria_emissor + Tipo Econômico automático — pós-cobertura',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS mapeamento_categoria_emissor (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          categoria_emissor TEXT NOT NULL,
          chave_normalizada TEXT NOT NULL,
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','necessita_revisao')),
          motivo_revisao TEXT CHECK (
            motivo_revisao IS NULL OR motivo_revisao IN (
              'placeholder','categoria_fora_do_plano','subcategoria_fora_do_plano','keyword_conflitante'
            )
          ),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          UNIQUE (chave_normalizada, categoria, subcategoria)
        );

        CREATE INDEX IF NOT EXISTS idx_mapeamento_categoria_emissor_chave ON mapeamento_categoria_emissor(chave_normalizada);

        ALTER TABLE classificacao_financeira ADD COLUMN mapeamento_emissor_id INTEGER REFERENCES mapeamento_categoria_emissor(id);
        ALTER TABLE classificacao_financeira ADD COLUMN mapeamento_emissor_versao_aplicada INTEGER;
      `)
    }
  },
  {
    version: 9,
    description:
      'documento_fisico.nome_arquivo_original — metadado real para histórico de documentos (V1 UX premium)',
    up: (db) => {
      db.exec(`
        ALTER TABLE documento_fisico ADD COLUMN nome_arquivo_original TEXT;
      `)
    }
  },
  {
    version: 10,
    description:
      'motivo_revisao ganha "contraparte_divergente" (correção pós-demo — "mesma contraparte não implica mesma finalidade", ver app/domain/taxonomia.ts). SQLite não permite alterar CHECK de coluna existente — recria as duas tabelas afetadas preservando id/dados (FK de classificacao_financeira para regra_categorizacao/mapeamento_categoria_emissor continua íntegra).',
    up: (db) => {
      // `legacy_alter_table=ON` evita que o RENAME reescreva automaticamente a definição de FK de
      // classificacao_financeira (que referencia estas duas tabelas) para apontar para o nome
      // temporário "_v9" — sem isto, depois do DROP TABLE a FK ficaria pendurada num nome que não
      // existe mais, mesmo com a tabela final "mapeamento_categoria_emissor"/"regra_categorizacao"
      // recriada corretamente (comportamento documentado do SQLite desde 3.25).
      db.exec(`PRAGMA legacy_alter_table = ON;`)
      db.exec(`
        ALTER TABLE regra_categorizacao RENAME TO regra_categorizacao_v9;
        CREATE TABLE regra_categorizacao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          palavra_chave TEXT NOT NULL,
          chave_normalizada TEXT NOT NULL,
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','necessita_revisao')),
          motivo_revisao TEXT CHECK (
            motivo_revisao IS NULL OR motivo_revisao IN (
              'placeholder','categoria_fora_do_plano','subcategoria_fora_do_plano','keyword_conflitante','contraparte_divergente'
            )
          ),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          UNIQUE (chave_normalizada, categoria, subcategoria)
        );
        INSERT INTO regra_categorizacao (id, palavra_chave, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em)
          SELECT id, palavra_chave, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em
          FROM regra_categorizacao_v9;
        DROP TABLE regra_categorizacao_v9;
        CREATE INDEX IF NOT EXISTS idx_regra_categorizacao_chave ON regra_categorizacao(chave_normalizada);
        CREATE INDEX IF NOT EXISTS idx_regra_categorizacao_estado ON regra_categorizacao(estado);
        INSERT INTO sqlite_sequence (name, seq)
          SELECT 'regra_categorizacao', COALESCE((SELECT MAX(id) FROM regra_categorizacao), 0)
          WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'regra_categorizacao');
        UPDATE sqlite_sequence SET seq = COALESCE((SELECT MAX(id) FROM regra_categorizacao), 0) WHERE name = 'regra_categorizacao';

        ALTER TABLE mapeamento_categoria_emissor RENAME TO mapeamento_categoria_emissor_v9;
        CREATE TABLE mapeamento_categoria_emissor (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          categoria_emissor TEXT NOT NULL,
          chave_normalizada TEXT NOT NULL,
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','necessita_revisao')),
          motivo_revisao TEXT CHECK (
            motivo_revisao IS NULL OR motivo_revisao IN (
              'placeholder','categoria_fora_do_plano','subcategoria_fora_do_plano','keyword_conflitante','contraparte_divergente'
            )
          ),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          UNIQUE (chave_normalizada, categoria, subcategoria)
        );
        INSERT INTO mapeamento_categoria_emissor (id, categoria_emissor, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em)
          SELECT id, categoria_emissor, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em
          FROM mapeamento_categoria_emissor_v9;
        DROP TABLE mapeamento_categoria_emissor_v9;
        CREATE INDEX IF NOT EXISTS idx_mapeamento_categoria_emissor_chave ON mapeamento_categoria_emissor(chave_normalizada);
        INSERT INTO sqlite_sequence (name, seq)
          SELECT 'mapeamento_categoria_emissor', COALESCE((SELECT MAX(id) FROM mapeamento_categoria_emissor), 0)
          WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'mapeamento_categoria_emissor');
        UPDATE sqlite_sequence SET seq = COALESCE((SELECT MAX(id) FROM mapeamento_categoria_emissor), 0) WHERE name = 'mapeamento_categoria_emissor';
      `)
      db.exec(`PRAGMA legacy_alter_table = OFF;`)
    }
  },
  {
    version: 11,
    description:
      'entidade_definitiva.periodo_ano/periodo_mes — contexto de consulta mensal, Fase 1 "mês como contexto" (§5). Coluna nova, nunca substitui payload_json; backfill recomputa período de linhas existentes a partir da mesma evidência temporal que a promoção usaria hoje — nunca de confirmado_em.',
    up: (db) => {
      db.exec(`
        ALTER TABLE entidade_definitiva ADD COLUMN periodo_ano INTEGER;
        ALTER TABLE entidade_definitiva ADD COLUMN periodo_mes INTEGER;
        CREATE INDEX IF NOT EXISTS idx_entidade_definitiva_periodo ON entidade_definitiva(periodo_ano, periodo_mes);
      `)
      backfillPeriodoEntidadeDefinitiva(db)
    }
  },
  {
    version: 12,
    description:
      'categoria_taxonomia_patrimonial + mapeamento_categoria_ativo — Fase 4, taxonomia patrimonial. Domínio separado de categoria_taxonomia/mapeamento_categoria_emissor (Despesas): vocabulário patrimonial nunca compartilha tabela com o de Despesas.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS categoria_taxonomia_patrimonial (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          criado_em TEXT NOT NULL,
          UNIQUE (categoria, subcategoria)
        );

        CREATE TABLE IF NOT EXISTS mapeamento_categoria_ativo (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chave_observada TEXT NOT NULL,
          chave_normalizada TEXT NOT NULL,
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','necessita_revisao')),
          motivo_revisao TEXT CHECK (
            motivo_revisao IS NULL OR motivo_revisao IN (
              'placeholder','categoria_fora_do_plano','subcategoria_fora_do_plano','keyword_conflitante','contraparte_divergente'
            )
          ),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          UNIQUE (chave_normalizada, categoria, subcategoria)
        );

        CREATE INDEX IF NOT EXISTS idx_mapeamento_categoria_ativo_chave ON mapeamento_categoria_ativo(chave_normalizada);

        ALTER TABLE classificacao_financeira ADD COLUMN mapeamento_ativo_id INTEGER REFERENCES mapeamento_categoria_ativo(id);
        ALTER TABLE classificacao_financeira ADD COLUMN mapeamento_ativo_versao_aplicada INTEGER;
      `)
    }
  },
  {
    version: 13,
    description:
      'competencia_declarada + histórico — (decisão explícita do usuário: "o sistema deve perguntar/permitir escolher o mês ao importar" um documento sem competência interna confiável). Mesma disciplina de classificacao_financeira/classificacao_historico: uma linha "atual" por documento_fisico (concorrência otimista via versao) + histórico append-only. Nunca inferida do nome do arquivo — só decisão humana explícita, nunca escrita por detector/parser.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS competencia_declarada (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL UNIQUE REFERENCES documento_fisico(id),
          ano INTEGER NOT NULL,
          mes INTEGER NOT NULL CHECK (mes BETWEEN 1 AND 12),
          versao INTEGER NOT NULL DEFAULT 1,
          atualizado_em TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS competencia_declarada_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          ano_anterior INTEGER,
          mes_anterior INTEGER,
          ano_novo INTEGER NOT NULL,
          mes_novo INTEGER NOT NULL CHECK (mes_novo BETWEEN 1 AND 12),
          alterado_em TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_competencia_declarada_historico_doc ON competencia_declarada_historico(documento_fisico_id);
      `)
    }
  },
  {
    version: 14,
    description:
      'entidade_definitiva.tipo ganha "resultado-realizado" + resultado_realizado_snapshot_vigente — (Operações Finalizadas: cada export é um snapshot completo e independente; só um pode estar vigente para leitura, snapshots anteriores permanecem preservados para auditoria). SQLite não permite alterar CHECK de coluna existente — recria entidade_definitiva preservando id/dados (mesma técnica da migration v10), FK de classificacao_financeira/classificacao_historico para entidade_definitiva continua íntegra.',
    up: (db) => {
      db.exec(`PRAGMA legacy_alter_table = ON;`)
      db.exec(`
        ALTER TABLE entidade_definitiva RENAME TO entidade_definitiva_v13;
        CREATE TABLE entidade_definitiva (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          item_proposto_id INTEGER NOT NULL UNIQUE REFERENCES item_proposto(id),
          tipo TEXT NOT NULL CHECK (tipo IN ('transacao','posicao-observada','receita-investimento','resultado-realizado')),
          valor_principal_centavos INTEGER NOT NULL,
          payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
          confirmado_em TEXT NOT NULL,
          periodo_ano INTEGER,
          periodo_mes INTEGER
        );
        INSERT INTO entidade_definitiva (id, item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes)
          SELECT id, item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes
          FROM entidade_definitiva_v13;
        DROP TABLE entidade_definitiva_v13;
        CREATE INDEX IF NOT EXISTS idx_entidade_definitiva_tipo ON entidade_definitiva(tipo);
        CREATE INDEX IF NOT EXISTS idx_entidade_definitiva_periodo ON entidade_definitiva(periodo_ano, periodo_mes);
        INSERT INTO sqlite_sequence (name, seq)
          SELECT 'entidade_definitiva', COALESCE((SELECT MAX(id) FROM entidade_definitiva), 0)
          WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'entidade_definitiva');
        UPDATE sqlite_sequence SET seq = COALESCE((SELECT MAX(id) FROM entidade_definitiva), 0) WHERE name = 'entidade_definitiva';
      `)
      db.exec(`PRAGMA legacy_alter_table = OFF;`)

      db.exec(`
        CREATE TABLE IF NOT EXISTS resultado_realizado_snapshot_vigente (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          versao INTEGER NOT NULL DEFAULT 1,
          atualizado_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    version: 15,
    description:
      'regra_aprendida_classificacao_patrimonial + histórico — persistência da classificação patrimonial manual com aprendizado. Persistência PRÓPRIA, nunca reaproveita mapeamento_categoria_ativo (esse continua exclusivo da BDI/regra automática). Identidade forte (código B3) e nome livre (chave normalizada + origemTipo obrigatório) — ver app/domain/identidade-ativo.ts. `origem_tipo` usa a string vazia como sentinela SÓ para identidade forte (nunca escopa por origemTipo nesse caso, conforme contrato aprovado); identidade nome livre sempre grava o origemTipo real, nunca vazio — o CHECK abaixo torna essa distinção estrutural, não convencional. UNIQUE(tipo_identidade, chave_normalizada, origem_tipo) impede estruturalmente que "XP + nome X" e "BTG Fundos + nome X" colidam na mesma linha. FK composta para categoria_taxonomia_patrimonial(categoria, subcategoria) impede estruturalmente categoria/subcategoria fora da taxonomia já existente — nunca cria categoria nova silenciosamente. Nunca DELETE físico: desativação de regra é um UPDATE de `estado` para \'desativada\', preservado por `regra_aprendida_classificacao_patrimonial_historico` (append-only, mesma disciplina de classificacao_historico/competencia_declarada_historico).',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS regra_aprendida_classificacao_patrimonial (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tipo_identidade TEXT NOT NULL CHECK (tipo_identidade IN ('forte','nome_livre')),
          chave_normalizada TEXT NOT NULL,
          origem_tipo TEXT NOT NULL,
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','desativada')),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          CHECK (
            (tipo_identidade = 'forte' AND origem_tipo = '') OR
            (tipo_identidade = 'nome_livre' AND origem_tipo <> '')
          ),
          UNIQUE (tipo_identidade, chave_normalizada, origem_tipo),
          FOREIGN KEY (categoria, subcategoria) REFERENCES categoria_taxonomia_patrimonial(categoria, subcategoria)
        );

        CREATE TABLE IF NOT EXISTS regra_aprendida_classificacao_patrimonial_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          regra_id INTEGER NOT NULL REFERENCES regra_aprendida_classificacao_patrimonial(id),
          categoria_anterior TEXT,
          subcategoria_anterior TEXT,
          estado_anterior TEXT,
          categoria_novo TEXT NOT NULL,
          subcategoria_novo TEXT NOT NULL,
          estado_novo TEXT NOT NULL,
          alterado_em TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_regra_aprendida_patrimonial_historico_regra ON regra_aprendida_classificacao_patrimonial_historico(regra_id);
      `)
    }
  },
  {
    version: 16,
    description:
      'classificacao_financeira.regra_aprendida_patrimonial_id/versao_aplicada + regra_aprendida_classificacao_patrimonial_historico.origem_entidade_definitiva_id — conecta a correção manual patrimonial ao aprendizado persistido. As duas primeiras colunas seguem o MESMO mecanismo já usado por mapeamento_ativo_id/mapeamento_ativo_versao_aplicada — permitem distinguir `origem=\'manual\'` direto na ocorrência (colunas NULL) de `origem=\'manual\'` reaplicado automaticamente a partir de uma regra aprendida (colunas preenchidas), sem introduzir um terceiro valor de `origem` (contrato aprovado: as duas sub-origens continuam `\'manual\'`). A terceira coluna responde "esta regra foi aprendida a partir de qual correção humana?" — auditado explicitamente: nem classificacao_historico nem a tabela de regra aprendida (Fatia 2) respondiam isso; menor alteração sustentável, só no histórico (append-only), nunca acopla a tabela de estado atual a uma ocorrência específica.',
    up: (db) => {
      db.exec(`
        ALTER TABLE classificacao_financeira ADD COLUMN regra_aprendida_patrimonial_id INTEGER REFERENCES regra_aprendida_classificacao_patrimonial(id);
        ALTER TABLE classificacao_financeira ADD COLUMN regra_aprendida_patrimonial_versao_aplicada INTEGER;
        ALTER TABLE regra_aprendida_classificacao_patrimonial_historico ADD COLUMN origem_entidade_definitiva_id INTEGER REFERENCES entidade_definitiva(id);
      `)
    }
  },
  {
    version: 17,
    description:
      'extrato_conta_escopo + extrato_conta_escopo_historico — vigência por documento inteiro dos extratos da Conta Corrente BTG, Modelo A. Conta só como HMAC; nada de dado pessoal em claro.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS extrato_conta_escopo (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          conta_id TEXT NOT NULL,
          periodo_inicio TEXT NOT NULL,
          periodo_fim TEXT NOT NULL,
          emitido_em TEXT NOT NULL,
          saldo_abertura_centavos INTEGER NOT NULL,
          saldo_fechamento_centavos INTEGER NOT NULL,
          dias_json TEXT NOT NULL CHECK (json_valid(dias_json)),
          estado TEXT NOT NULL CHECK (estado IN ('vigente','substituido','conflito','rejeitado')),
          motivo_estado TEXT,
          substituido_por TEXT REFERENCES documento_fisico(id),
          alertas_json TEXT NOT NULL CHECK (json_valid(alertas_json)),
          evidencia_json TEXT CHECK (evidencia_json IS NULL OR json_valid(evidencia_json)),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          CHECK (periodo_inicio <= periodo_fim)
        );

        CREATE UNIQUE INDEX IF NOT EXISTS uq_extrato_conta_vigente_intervalo
          ON extrato_conta_escopo(conta_id, periodo_inicio, periodo_fim) WHERE estado = 'vigente';
        CREATE INDEX IF NOT EXISTS idx_extrato_conta_escopo_conta ON extrato_conta_escopo(conta_id, estado);

        CREATE TABLE IF NOT EXISTS extrato_conta_escopo_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          estado_anterior TEXT,
          estado_novo TEXT NOT NULL,
          motivo TEXT,
          relacionado_documento_id TEXT REFERENCES documento_fisico(id),
          alterado_em TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_extrato_conta_escopo_historico_doc ON extrato_conta_escopo_historico(documento_fisico_id);
      `)
    }
  },
  {
    version: 18,
    description:
      'identidade_conta_referencia — verificação (KCV) da chave de identidade de conta: impede que perda/substituição da chave faça uma conta conhecida reaparecer como nova. Guarda só um valor de verificação derivado da chave, nunca a chave.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS identidade_conta_referencia (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          kcv TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ok','bloqueado')),
          motivo TEXT,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    version: 19,
    description:
      'extrato_santander_escopo — escopo (conta por HMAC, competência do banner, cobertura INFERIDA) de cada extrato Santander, ligado ao documento e gravado na mesma transação da importação. Tabela própria, separada de extrato_conta_escopo (BTG): não entra em nenhuma cobertura/leitura BTG. Estado único `registrado`: nenhuma vigência, substituição ou quarentena é decidida aqui (fatias futuras). Nunca agência/conta em claro.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS extrato_santander_escopo (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          conta_id TEXT NOT NULL CHECK (length(conta_id) = 64),
          competencia_ano INTEGER NOT NULL,
          competencia_mes INTEGER NOT NULL CHECK (competencia_mes BETWEEN 1 AND 12),
          estado TEXT NOT NULL CHECK (estado IN ('registrado')),
          cobertura_certeza TEXT NOT NULL CHECK (cobertura_certeza IN ('inferida')),
          inicio_mes TEXT NOT NULL,
          fim_mes TEXT NOT NULL,
          indicio_fim_do_mes TEXT NOT NULL CHECK (indicio_fim_do_mes IN ('tabela-alcanca-ultimo-dia-de-semana','tabela-termina-antes-do-ultimo-dia-de-semana','sem-tabela')),
          dias_saldos_json TEXT NOT NULL CHECK (json_valid(dias_saldos_json)),
          lancamentos_quantidade INTEGER NOT NULL CHECK (lancamentos_quantidade >= 0),
          lancamentos_primeira_data TEXT,
          lancamentos_ultima_data TEXT,
          contrato_versao INTEGER NOT NULL,
          criado_em TEXT NOT NULL,
          CHECK (inicio_mes <= fim_mes)
        );

        CREATE INDEX IF NOT EXISTS idx_extrato_santander_escopo_conta_mes
          ON extrato_santander_escopo(conta_id, competencia_ano, competencia_mes);
      `)
    }
  },
  {
    version: 20,
    description:
      'extrato_santander_escopo — estados de vigência (registrado | vigente | substituido | equivalente | contido | conflito), resumo por dia (HMAC do conteúdo, nunca texto), evidência de conflito, versão otimista e histórico append-only; no máximo UM vigente por conta+mês. Reconstrói a tabela da migration 19 preservando as linhas (todas seguem `registrado`, sem resumo por dia: não avaliáveis até serem regravadas). Nenhuma leitura financeira usa esta tabela.',
    up: (db) => {
      db.exec(`
        CREATE TABLE extrato_santander_escopo_nova (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          conta_id TEXT NOT NULL CHECK (length(conta_id) = 64),
          competencia_ano INTEGER NOT NULL,
          competencia_mes INTEGER NOT NULL CHECK (competencia_mes BETWEEN 1 AND 12),
          estado TEXT NOT NULL CHECK (estado IN ('registrado','vigente','substituido','equivalente','contido','conflito')),
          cobertura_certeza TEXT NOT NULL CHECK (cobertura_certeza IN ('inferida')),
          inicio_mes TEXT NOT NULL,
          fim_mes TEXT NOT NULL,
          indicio_fim_do_mes TEXT NOT NULL CHECK (indicio_fim_do_mes IN ('tabela-alcanca-ultimo-dia-de-semana','tabela-termina-antes-do-ultimo-dia-de-semana','sem-tabela')),
          dias_saldos_json TEXT NOT NULL CHECK (json_valid(dias_saldos_json)),
          lancamentos_quantidade INTEGER NOT NULL CHECK (lancamentos_quantidade >= 0),
          lancamentos_primeira_data TEXT,
          lancamentos_ultima_data TEXT,
          contrato_versao INTEGER NOT NULL,
          resumo_dias_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(resumo_dias_json)),
          resumo_dias_disponivel INTEGER NOT NULL DEFAULT 0 CHECK (resumo_dias_disponivel IN (0, 1)),
          motivo_estado TEXT,
          relacionado_documento_id TEXT REFERENCES documento_fisico(id),
          evidencia_json TEXT CHECK (evidencia_json IS NULL OR json_valid(evidencia_json)),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          CHECK (inicio_mes <= fim_mes)
        );

        INSERT INTO extrato_santander_escopo_nova (
          documento_fisico_id, conta_id, competencia_ano, competencia_mes, estado, cobertura_certeza, inicio_mes, fim_mes,
          indicio_fim_do_mes, dias_saldos_json, lancamentos_quantidade, lancamentos_primeira_data, lancamentos_ultima_data,
          contrato_versao, criado_em, atualizado_em
        )
        SELECT documento_fisico_id, conta_id, competencia_ano, competencia_mes, estado, cobertura_certeza, inicio_mes, fim_mes,
          indicio_fim_do_mes, dias_saldos_json, lancamentos_quantidade, lancamentos_primeira_data, lancamentos_ultima_data,
          contrato_versao, criado_em, criado_em
        FROM extrato_santander_escopo;

        DROP TABLE extrato_santander_escopo;
        ALTER TABLE extrato_santander_escopo_nova RENAME TO extrato_santander_escopo;

        CREATE INDEX IF NOT EXISTS idx_extrato_santander_escopo_conta_mes
          ON extrato_santander_escopo(conta_id, competencia_ano, competencia_mes);
        CREATE UNIQUE INDEX IF NOT EXISTS uq_extrato_santander_vigente_conta_mes
          ON extrato_santander_escopo(conta_id, competencia_ano, competencia_mes) WHERE estado = 'vigente';

        CREATE TABLE IF NOT EXISTS extrato_santander_escopo_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          estado_anterior TEXT,
          estado_novo TEXT NOT NULL,
          motivo TEXT,
          relacionado_documento_id TEXT REFERENCES documento_fisico(id),
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_extrato_santander_escopo_historico_doc
          ON extrato_santander_escopo_historico(documento_fisico_id);
      `)
    }
  },
  {
    version: 21,
    description:
      'vigencia_santander_decisao + histórico — resolução HUMANA da vigência Santander: a decisão cobre um CONJUNTO EXATO de documentos de uma conta+mês; documento novo no grupo a invalida (registro e histórico permanecem); no máximo uma decisão ativa por conta+mês+tipo; chave de solicitação única (idempotência). Nada é apagado nem copiado; classificações não são tocadas. Só cria tabelas novas.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS vigencia_santander_decisao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          conta_id TEXT NOT NULL CHECK (length(conta_id) = 64),
          competencia_ano INTEGER NOT NULL,
          competencia_mes INTEGER NOT NULL CHECK (competencia_mes BETWEEN 1 AND 12),
          tipo TEXT NOT NULL CHECK (tipo IN ('escolher-documento','reconhecer-correcoes-inativas')),
          documento_escolhido_id TEXT REFERENCES documento_fisico(id),
          conjunto_json TEXT NOT NULL CHECK (json_valid(conjunto_json)),
          correcoes_reconhecidas_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(correcoes_reconhecidas_json)),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','revogada','invalidada','substituida')),
          motivo_estado TEXT,
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS uq_vigencia_santander_decisao_ativa
          ON vigencia_santander_decisao(conta_id, competencia_ano, competencia_mes, tipo) WHERE estado = 'ativa';
        CREATE INDEX IF NOT EXISTS idx_vigencia_santander_decisao_grupo
          ON vigencia_santander_decisao(conta_id, competencia_ano, competencia_mes);

        CREATE TABLE IF NOT EXISTS vigencia_santander_decisao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          decisao_id INTEGER NOT NULL REFERENCES vigencia_santander_decisao(id),
          estado_anterior TEXT,
          estado_novo TEXT NOT NULL,
          motivo TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_vigencia_santander_decisao_historico
          ON vigencia_santander_decisao_historico(decisao_id);
      `)
    }
  },
  {
    version: 22,
    description:
      'receita_manual + histórico + decisão de coincidência: fato de origem MANUAL (valor em centavos, data efetiva de recebimento, categoria; Salário é só uma categoria), edição/cancelamento sem apagar, histórico por campo; decisão humana sobre coincidência EXATA (data+valor) com crédito documental referencia o candidato específico (nunca copia o crédito), no máximo uma decisão ativa por receita+candidato e um candidato vinculado a no máximo uma receita ativa; reversível com histórico. Só cria tabelas novas; não toca transações, classificações nem rendas.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS receita_manual (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          descricao TEXT NOT NULL CHECK (length(trim(descricao)) > 0),
          valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
          data_recebimento TEXT NOT NULL CHECK (data_recebimento GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
          categoria TEXT NOT NULL CHECK (length(trim(categoria)) > 0),
          subcategoria TEXT,
          origem TEXT NOT NULL DEFAULT 'manual' CHECK (origem = 'manual'),
          estado TEXT NOT NULL CHECK (estado IN ('ativa','cancelada')),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          versao INTEGER NOT NULL DEFAULT 1,
          motivo_cancelamento TEXT,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          cancelado_em TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_receita_manual_data ON receita_manual(data_recebimento);

        CREATE TABLE IF NOT EXISTS receita_manual_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          receita_id INTEGER NOT NULL REFERENCES receita_manual(id),
          campo TEXT NOT NULL,
          valor_anterior TEXT,
          valor_novo TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_receita_manual_historico ON receita_manual_historico(receita_id);

        CREATE TABLE IF NOT EXISTS receita_manual_decisao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          receita_id INTEGER NOT NULL REFERENCES receita_manual(id),
          candidato_ref TEXT NOT NULL,
          candidato_tipo TEXT NOT NULL CHECK (candidato_tipo IN ('transacao','renda-btg')),
          candidato_documento_id TEXT REFERENCES documento_fisico(id),
          tipo TEXT NOT NULL CHECK (tipo IN ('vincular','distinto')),
          estado TEXT NOT NULL CHECK (estado IN ('ativa','revogada','invalidada','substituida')),
          motivo_estado TEXT,
          chave_solicitacao TEXT NOT NULL UNIQUE,
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_receita_manual_decisao_ativa
          ON receita_manual_decisao(receita_id, candidato_ref) WHERE estado = 'ativa';
        CREATE UNIQUE INDEX IF NOT EXISTS uq_receita_manual_candidato_vinculado
          ON receita_manual_decisao(candidato_ref) WHERE estado = 'ativa' AND tipo = 'vincular';
        CREATE INDEX IF NOT EXISTS idx_receita_manual_decisao_receita ON receita_manual_decisao(receita_id);

        CREATE TABLE IF NOT EXISTS receita_manual_decisao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          decisao_id INTEGER NOT NULL REFERENCES receita_manual_decisao(id),
          estado_anterior TEXT,
          estado_novo TEXT NOT NULL,
          motivo TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_receita_manual_decisao_historico ON receita_manual_decisao_historico(decisao_id);
      `)
    }
  },
  {
    version: 23,
    description:
      'fatura_escopo + histórico — escopo e vigência das faturas de cartão C6 e Itaú: um escopo por documento com identidade e referência declarada (HMAC/ISO, nunca cartão em claro), evidência por campo, resumo do conteúdo (quantidade, total, digests HMAC) e estado do grupo (registrado | unico | equivalente | conteudo-distinto | conflito | indeterminado | bloqueado — NENHUM vencedor); histórico append-only das avaliações. Só cria tabelas novas: não toca transações, classificações nem a competência das compras; nenhuma leitura financeira usa estas tabelas.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS fatura_escopo (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          instituicao TEXT NOT NULL CHECK (instituicao IN ('c6','itau')),
          contrato_versao INTEGER NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('registrado','unico','equivalente','conteudo-distinto','conflito','indeterminado','bloqueado')),
          motivo_estado TEXT,
          identidade_evidencia TEXT NOT NULL CHECK (identidade_evidencia IN ('explicita','parcial','ambigua','ausente')),
          identidade_id TEXT,
          cartoes_json TEXT NOT NULL,
          portadores_json TEXT NOT NULL DEFAULT '[]',
          periodo_evidencia TEXT NOT NULL CHECK (periodo_evidencia IN ('explicita','parcial','ambigua','ausente')),
          periodo_tipo TEXT CHECK (periodo_tipo IS NULL OR periodo_tipo = 'vencimento'),
          periodo_referencia TEXT CHECK (periodo_referencia IS NULL OR periodo_referencia GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
          periodo_parcial TEXT,
          emissao_declarada TEXT,
          itens_quantidade INTEGER NOT NULL,
          itens_total_centavos INTEGER NOT NULL,
          itens_digests_json TEXT,
          evidencia_json TEXT,
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          CHECK (estado NOT IN ('registrado','unico','equivalente','conteudo-distinto','conflito')
                 OR (identidade_id IS NOT NULL AND periodo_referencia IS NOT NULL AND itens_digests_json IS NOT NULL))
        );
        CREATE INDEX IF NOT EXISTS idx_fatura_escopo_grupo ON fatura_escopo(instituicao, identidade_id, periodo_referencia);

        CREATE TABLE IF NOT EXISTS fatura_escopo_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          estado_anterior TEXT,
          estado_novo TEXT NOT NULL,
          motivo TEXT,
          evidencia_json TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_fatura_escopo_historico_doc ON fatura_escopo_historico(documento_fisico_id);
      `)
    }
  },
  {
    version: 24,
    description:
      'fatura_vigencia_decisao + histórico — resolução HUMANA de faturas Itaú (seção 9): a escolha de UM documento cobre um CONJUNTO EXATO de documentos da mesma identidade e referência declarada; documento novo no grupo a invalida (registro e histórico permanecem); no máximo uma decisão ativa por grupo; chave de solicitação única (idempotência). Nada é apagado nem copiado; classificações e transações não são tocadas; nenhuma leitura financeira usa estas tabelas. Só cria tabelas novas.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS fatura_vigencia_decisao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          instituicao TEXT NOT NULL CHECK (instituicao = 'itau'),
          identidade_id TEXT NOT NULL CHECK (length(identidade_id) = 64),
          periodo_referencia TEXT NOT NULL CHECK (periodo_referencia GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
          documento_escolhido_id TEXT NOT NULL REFERENCES documento_fisico(id),
          conjunto_json TEXT NOT NULL CHECK (json_valid(conjunto_json)),
          correcoes_reconhecidas_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(correcoes_reconhecidas_json)),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','revogada','invalidada','substituida')),
          motivo_estado TEXT,
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_fatura_vigencia_decisao_ativa
          ON fatura_vigencia_decisao(instituicao, identidade_id, periodo_referencia) WHERE estado = 'ativa';
        CREATE INDEX IF NOT EXISTS idx_fatura_vigencia_decisao_grupo
          ON fatura_vigencia_decisao(instituicao, identidade_id, periodo_referencia);

        CREATE TABLE IF NOT EXISTS fatura_vigencia_decisao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          decisao_id INTEGER NOT NULL REFERENCES fatura_vigencia_decisao(id),
          estado_anterior TEXT,
          estado_novo TEXT NOT NULL,
          motivo TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_fatura_vigencia_decisao_historico ON fatura_vigencia_decisao_historico(decisao_id);
      `)
    }
  },
  {
    version: 25,
    description:
      'c6_fatura_competencia_decisao + membro + histórico — resolução HUMANA da fatura C6 (mês/ano do documento e equivalência entre reemissões), pós-Stage2/3. Diferente do Itaú: a fatura C6 nunca prova identidade nem período por evidência estrutural (final de cartão é parcial, nome de aba não tem ano) — por isso não há grupo automático a resolver; o humano declara EXPLICITAMENTE o conjunto exato de documentos que representam a mesma fatura, QUAL DELES é o escolhido (evita dupla contagem entre reemissões: só o escolhido contribui às compras confirmadas) e o mês/ano dela. Uma nova decisão que referencia um documento já coberto por uma decisão ATIVA invalida a antiga (documento novo revela que a decisão anterior estava incompleta). Revogação é sempre uma ação humana explícita, distinta de invalidação. Histórico append-only, versão incremental, chave de solicitação única (idempotência). Nunca deriva de final de cartão, nome de aba, valor ou k/n. Só cria tabelas novas: não toca transações, classificações nem a competência das compras diretamente (isso é papel da camada de leitura).',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS c6_fatura_competencia_decisao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ano INTEGER NOT NULL CHECK (ano BETWEEN 2000 AND 2100),
          mes INTEGER NOT NULL CHECK (mes BETWEEN 1 AND 12),
          documentos_json TEXT NOT NULL CHECK (json_valid(documentos_json)),
          documento_escolhido_id TEXT NOT NULL REFERENCES documento_fisico(id),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','revogada','invalidada')),
          motivo_estado TEXT,
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_c6_fatura_competencia_decisao_estado ON c6_fatura_competencia_decisao(estado);

        CREATE TABLE IF NOT EXISTS c6_fatura_competencia_decisao_membro (
          decisao_id INTEGER NOT NULL REFERENCES c6_fatura_competencia_decisao(id),
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          escolhido INTEGER NOT NULL CHECK (escolhido IN (0, 1)),
          PRIMARY KEY (decisao_id, documento_fisico_id)
        );
        CREATE INDEX IF NOT EXISTS idx_c6_fatura_competencia_decisao_membro_doc ON c6_fatura_competencia_decisao_membro(documento_fisico_id);

        CREATE TABLE IF NOT EXISTS c6_fatura_competencia_decisao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          decisao_id INTEGER NOT NULL REFERENCES c6_fatura_competencia_decisao(id),
          estado_anterior TEXT,
          estado_novo TEXT NOT NULL,
          motivo TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_c6_fatura_competencia_decisao_historico ON c6_fatura_competencia_decisao_historico(decisao_id);
      `)
    }
  },
  {
    version: 26,
    description:
      'fatura_escopo.secoes_nao_extraidas_json — reconciliação Itaú: coluna aditiva, nunca reescreve a migration 23. Guarda QUAIS seções da fatura (\'internacional\'/\'produtosServicos\', reconhecidas estruturalmente mas fora do escopo extraído) este documento REALMENTE contém — nunca valor/contagem, só evidência estrutural, para a UI declarar cobertura sem reabrir o PDF nem confundir subtotal extraído com total da fatura. Documentos LEGADOS (escopo registrado ANTES desta migration, com `contrato_versao` 1) recebem \'[]\' só pelo DEFAULT da coluna — indistinguível, por essa coluna sozinha, de "documento comprovadamente sem essas seções"; `VERSAO_CONTRATO_ESCOPO_FATURA` foi elevada de 1 para 2 no mesmo commit desta migration exatamente para permitir a camada de leitura diferenciar: `contrato_versao >= 2` é evidência real (inclusive `[]` real); `contrato_versao < 2` é cobertura NÃO DETERMINADA, nunca "sem seções ocultas" silencioso.',
    up: (db) => {
      // Guarda de existência (nunca `IF NOT EXISTS` — SQLite não aceita essa sintaxe em ADD COLUMN):
      // um banco cuja `schema_migrations` foi restaurada/reconstruída para uma versão anterior a esta
      // enquanto o esquema físico já tinha a coluna (ex.: fixture de teste que reverte só a tabela de
      // versões, ou uma restauração de backup parcial) nunca pode travar a abertura do banco com
      // "duplicate column name" — a migration deve ser tolerante a rodar de novo sobre um esquema já
      // migrado, igual às `CREATE TABLE IF NOT EXISTS` das migrations vizinhas (23-25).
      const colunas = db.prepare('PRAGMA table_info(fatura_escopo)').all() as { name: string }[]
      if (!colunas.some((c) => c.name === 'secoes_nao_extraidas_json')) {
        db.exec(`
          ALTER TABLE fatura_escopo ADD COLUMN secoes_nao_extraidas_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(secoes_nao_extraidas_json));
        `)
      }
    }
  },
  {
    version: 27,
    description: 'OCR assistido Itaú raster: evidência mínima, decisão humana auditável e vínculo de promoção atômica',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ocr_documento (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          processamento_versao INTEGER NOT NULL,
          paginas INTEGER NOT NULL CHECK (paginas > 0),
          linhas_documentais INTEGER NOT NULL CHECK (linhas_documentais >= 0),
          lancamentos_atuais INTEGER NOT NULL CHECK (lancamentos_atuais >= 0),
          classificacao_a INTEGER NOT NULL CHECK (classificacao_a >= 0),
          classificacao_b INTEGER NOT NULL CHECK (classificacao_b >= 0),
          classificacao_c INTEGER NOT NULL CHECK (classificacao_c >= 0),
          vencimento TEXT,
          total_impresso_centavos INTEGER,
          estado TEXT NOT NULL CHECK (estado IN ('aguardando-revisao','parcialmente-revisado','revisado','promovido-parcialmente','completo-reconciliado','completo-divergente','cancelado','falha')),
          reconciliacao TEXT NOT NULL CHECK (reconciliacao IN ('pendente','comprovada','divergente','indisponivel')),
          erro_codigo TEXT,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ocr_linha (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES ocr_documento(documento_fisico_id),
          chave TEXT NOT NULL,
          ordem INTEGER NOT NULL,
          pagina INTEGER NOT NULL CHECK (pagina > 0),
          secao TEXT NOT NULL CHECK (secao IN ('lancamentos-atuais','produtos-servicos','parcelas-futuras')),
          bbox_json TEXT NOT NULL CHECK (json_valid(bbox_json)),
          sugestao_json TEXT NOT NULL CHECK (json_valid(sugestao_json)),
          evidencias_json TEXT NOT NULL CHECK (json_valid(evidencias_json)),
          classificacao TEXT NOT NULL CHECK (classificacao IN ('A','B','C')),
          motivo_retencao TEXT,
          recorte_png BLOB NOT NULL,
          criado_em TEXT NOT NULL,
          UNIQUE (documento_fisico_id, chave),
          UNIQUE (documento_fisico_id, ordem)
        );

        CREATE TABLE IF NOT EXISTS ocr_decisao (
          linha_id INTEGER PRIMARY KEY REFERENCES ocr_linha(id),
          tipo TEXT NOT NULL CHECK (tipo IN ('confirmada','rejeitada')),
          campos_humanos_json TEXT CHECK (campos_humanos_json IS NULL OR json_valid(campos_humanos_json)),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          versao INTEGER NOT NULL,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ocr_decisao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          linha_id INTEGER NOT NULL REFERENCES ocr_linha(id),
          tipo_anterior TEXT,
          tipo_novo TEXT NOT NULL,
          campos_humanos_json TEXT CHECK (campos_humanos_json IS NULL OR json_valid(campos_humanos_json)),
          alterado_em TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ocr_promocao (
          linha_id INTEGER PRIMARY KEY REFERENCES ocr_linha(id),
          item_proposto_id INTEGER NOT NULL UNIQUE REFERENCES item_proposto(id),
          entidade_definitiva_id INTEGER NOT NULL UNIQUE REFERENCES entidade_definitiva(id),
          promovido_em TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_ocr_linha_documento ON ocr_linha(documento_fisico_id, ordem);
        CREATE INDEX IF NOT EXISTS idx_ocr_decisao_historico_linha ON ocr_decisao_historico(linha_id);
      `)
    }
  },
  {
    version: 28,
    description: 'Bem manual (patrimônio declarado sem documento): fonte separada, origem sempre manual, histórico por campo, remoção sem apagar',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS bem_manual (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          descricao TEXT NOT NULL CHECK (length(trim(descricao)) > 0),
          tipo TEXT NOT NULL CHECK (length(trim(tipo)) > 0),
          valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
          data_referencia TEXT NOT NULL CHECK (data_referencia GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
          origem TEXT NOT NULL DEFAULT 'manual' CHECK (origem = 'manual'),
          estado TEXT NOT NULL CHECK (estado IN ('ativo','removido')),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          versao INTEGER NOT NULL DEFAULT 1,
          motivo_remocao TEXT,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          removido_em TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_bem_manual_estado ON bem_manual(estado, data_referencia);

        CREATE TABLE IF NOT EXISTS bem_manual_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          bem_id INTEGER NOT NULL REFERENCES bem_manual(id),
          campo TEXT NOT NULL,
          valor_anterior TEXT,
          valor_novo TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bem_manual_historico ON bem_manual_historico(bem_id);
      `)
    }
  },
  {
    version: 29,
    description:
      'Regra aprendida de classificação de TRANSAÇÃO (Despesas/Receitas), S2 do aprendizado futuro conservador: regra por identidade (origem + sentido + modo + chave), estados candidata/ativa/suspensa/desativada, contador de correções, evidências por entidade_definitiva (append-only, vigente/superada), histórico append-only, exceções "Só desta vez" e proveniência em classificacao_financeira. Persistência PRÓPRIA, separada da regra aprendida patrimonial. Nunca DELETE: esquecer = status desativada. Sem FK para taxonomia (a de Despesas é virtual — S0a): a validação é na escrita (domínio).',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS regra_aprendida_classificacao_transacao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          origem_tipo TEXT NOT NULL CHECK (length(trim(origem_tipo)) > 0),
          sentido TEXT NOT NULL CHECK (sentido IN ('entrada','saida')),
          modo_chave TEXT NOT NULL CHECK (modo_chave IN ('exata','modelo')),
          chave_normalizada TEXT NOT NULL CHECK (length(trim(chave_normalizada)) > 0),
          nivel TEXT NOT NULL CHECK (nivel IN ('N1','N2','N3')),
          transferencia INTEGER NOT NULL CHECK (transferencia IN (0,1)),
          status TEXT NOT NULL CHECK (status IN ('candidata','ativa','suspensa','desativada')),
          motivo_suspensao TEXT CHECK (motivo_suspensao IN ('divergencia','segunda-correcao')),
          correcoes INTEGER NOT NULL DEFAULT 0 CHECK (correcoes >= 0),
          categoria TEXT NOT NULL CHECK (length(trim(categoria)) > 0),
          subcategoria TEXT NOT NULL CHECK (length(trim(subcategoria)) > 0),
          tipo_economico TEXT CHECK (tipo_economico IN ('Despesa','Receita')),
          alvos_anteriores_json TEXT NOT NULL DEFAULT '[]',
          versao INTEGER NOT NULL DEFAULT 1 CHECK (versao >= 1),
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          UNIQUE (origem_tipo, sentido, modo_chave, chave_normalizada),
          CHECK ((status = 'suspensa') = (motivo_suspensao IS NOT NULL)),
          CHECK ((modo_chave = 'modelo') = (nivel = 'N3')),
          CHECK (tipo_economico IS NULL OR ((tipo_economico = 'Despesa') = (sentido = 'saida')))
        );
        CREATE INDEX IF NOT EXISTS idx_regra_aprendida_transacao_status ON regra_aprendida_classificacao_transacao(status);

        CREATE TABLE IF NOT EXISTS regra_aprendida_classificacao_transacao_evidencia (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          regra_id INTEGER NOT NULL REFERENCES regra_aprendida_classificacao_transacao(id),
          entidade_definitiva_id INTEGER NOT NULL REFERENCES entidade_definitiva(id),
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          tipo_economico TEXT CHECK (tipo_economico IN ('Despesa','Receita')),
          variaveis_json TEXT NOT NULL DEFAULT '[]',
          vigente INTEGER NOT NULL DEFAULT 1 CHECK (vigente IN (0,1)),
          registrado_em TEXT NOT NULL,
          superada_em TEXT,
          CHECK ((vigente = 1) = (superada_em IS NULL))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_regra_aprendida_transacao_evidencia_vigente ON regra_aprendida_classificacao_transacao_evidencia(regra_id, entidade_definitiva_id) WHERE vigente = 1;
        CREATE INDEX IF NOT EXISTS idx_regra_aprendida_transacao_evidencia_regra ON regra_aprendida_classificacao_transacao_evidencia(regra_id);

        CREATE TABLE IF NOT EXISTS regra_aprendida_classificacao_transacao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          regra_id INTEGER NOT NULL REFERENCES regra_aprendida_classificacao_transacao(id),
          efeito TEXT NOT NULL,
          status_anterior TEXT,
          status_novo TEXT NOT NULL,
          categoria_anterior TEXT,
          subcategoria_anterior TEXT,
          tipo_economico_anterior TEXT,
          categoria_novo TEXT NOT NULL,
          subcategoria_novo TEXT NOT NULL,
          tipo_economico_novo TEXT,
          correcoes_anterior INTEGER,
          correcoes_novo INTEGER NOT NULL,
          origem_entidade_definitiva_id INTEGER REFERENCES entidade_definitiva(id),
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_regra_aprendida_transacao_historico_regra ON regra_aprendida_classificacao_transacao_historico(regra_id);

        CREATE TABLE IF NOT EXISTS regra_aprendida_classificacao_transacao_excecao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entidade_definitiva_id INTEGER NOT NULL UNIQUE REFERENCES entidade_definitiva(id),
          regra_id INTEGER REFERENCES regra_aprendida_classificacao_transacao(id),
          criado_em TEXT NOT NULL
        );

      `)
      // Guarda de existência (mesmo padrão da migration 26): um banco cuja `schema_migrations` foi rebobinada enquanto o esquema físico
      // já tinha as colunas nunca pode travar a abertura com "duplicate column name" — a migration tolera rodar de novo.
      const colunas = new Set((db.prepare('PRAGMA table_info(classificacao_financeira)').all() as { name: string }[]).map((c) => c.name))
      if (!colunas.has('regra_aprendida_transacao_id')) {
        db.exec('ALTER TABLE classificacao_financeira ADD COLUMN regra_aprendida_transacao_id INTEGER REFERENCES regra_aprendida_classificacao_transacao(id)')
      }
      if (!colunas.has('regra_aprendida_transacao_versao_aplicada')) {
        db.exec('ALTER TABLE classificacao_financeira ADD COLUMN regra_aprendida_transacao_versao_aplicada INTEGER')
      }
    }
  },
  {
    version: 30,
    description:
      'Retenção documental cifrada: metadados da cópia privada dos bytes originais de documentos financeiros reconhecidos. O conteúdo fica cifrado em arquivo ao lado do banco; aqui só id (sha256), tamanhos e versão da cifra. Estrutura nova, sem tocar nada existente.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS documento_retido (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          tamanho_original INTEGER NOT NULL CHECK (tamanho_original > 0),
          tamanho_cifrado INTEGER NOT NULL CHECK (tamanho_cifrado > tamanho_original),
          versao_cifra INTEGER NOT NULL CHECK (versao_cifra >= 1),
          retido_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    version: 31,
    description:
      'origem (referencia | usuario) em categoria_taxonomia e categoria_taxonomia_patrimonial — categorias e subcategorias criadas pelo usuário (requisito do usuário). As linhas já existentes são todas "referencia" (importadas); a reconciliação de regras continua lendo só a referência.',
    up: (db) => {
      const colunas = (tabela: string) => new Set((db.prepare(`PRAGMA table_info(${tabela})`).all() as Array<{ name: string }>).map((c) => c.name))
      for (const tabela of ['categoria_taxonomia', 'categoria_taxonomia_patrimonial']) {
        if (!colunas(tabela).has('origem')) {
          db.exec(`ALTER TABLE ${tabela} ADD COLUMN origem TEXT NOT NULL DEFAULT 'referencia' CHECK (origem IN ('referencia','usuario'))`)
        }
      }
    }
  },
  {
    version: 32,
    description:
      'carteiras cadastradas pelo usuário (agrupador manual, distinto de Titular) e declaração manual por ativo: carteira e percentual de participação (item 3). Fatos de origem declarada, nunca documental.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS carteira_usuario (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chave TEXT NOT NULL UNIQUE,
          nome TEXT NOT NULL,
          nome_chave TEXT NOT NULL UNIQUE,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ativo_declaracao_usuario (
          chave_ativo TEXT PRIMARY KEY,
          carteira_id INTEGER REFERENCES carteira_usuario(id),
          participacao_pontos_base INTEGER CHECK (participacao_pontos_base IS NULL OR (participacao_pontos_base >= 0 AND participacao_pontos_base <= 10000)),
          atualizado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ativo_declaracao_carteira ON ativo_declaracao_usuario(carteira_id);
      `)
    }
  },
  {
    version: 33,
    description:
      'fatura_ocr_correspondencia_decisao — decisão HUMANA sobre um par de faturas Itaú do mesmo vencimento quando a equivalência entre a leitura OCR e o outro documento NÃO é provada (seção 12, correção P0 de dupla contabilização). A decisão vale só para a impressão exata do par (conteúdo confirmado dos dois lados); qualquer mudança a invalida. Registro nunca é apagado (estados ativa | substituida | revogada | invalidada). Só cria tabela nova; não toca transações, classificações nem documentos.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS fatura_ocr_correspondencia_decisao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_ocr_id TEXT NOT NULL REFERENCES documento_fisico(id),
          documento_par_id TEXT NOT NULL REFERENCES documento_fisico(id),
          impressao TEXT NOT NULL,
          escolha TEXT NOT NULL CHECK (escolha IN ('contar-ocr','contar-par','contar-ambos')),
          correcoes_reconhecidas INTEGER NOT NULL DEFAULT 0 CHECK (correcoes_reconhecidas >= 0),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','substituida','revogada','invalidada')),
          motivo_estado TEXT,
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          CHECK (documento_ocr_id <> documento_par_id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_fatura_ocr_correspondencia_ativa
          ON fatura_ocr_correspondencia_decisao(documento_ocr_id, documento_par_id) WHERE estado = 'ativa';
      `)
    }
  },
  {
    version: 34,
    description:
      'Revisão assistida de fatura Santander retida: decisão HUMANA por linha (confirmar/corrigir data, valor e cartão, ou rejeitar) com histórico, e o registro da incorporação do documento. A decisão fica numa camada própria sobre o registro extraído, que continua imutável; só a incorporação cria itens propostos. Só cria tabelas novas; não toca registros, itens, transações nem documentos existentes.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS santander_revisao_decisao (
          registro_extraido_id INTEGER PRIMARY KEY REFERENCES registro_extraido(id),
          tipo TEXT NOT NULL CHECK (tipo IN ('confirmada','rejeitada')),
          campos_json TEXT CHECK (campos_json IS NULL OR json_valid(campos_json)),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          versao INTEGER NOT NULL CHECK (versao >= 1),
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS santander_revisao_decisao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          registro_extraido_id INTEGER NOT NULL REFERENCES registro_extraido(id),
          tipo_anterior TEXT,
          tipo_novo TEXT NOT NULL,
          campos_json TEXT CHECK (campos_json IS NULL OR json_valid(campos_json)),
          alterado_em TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS santander_revisao_promocao (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          resultado TEXT NOT NULL CHECK (resultado IN ('incorporada','equivalente-existente')),
          itens_criados INTEGER NOT NULL CHECK (itens_criados >= 0),
          equivalente_registro_id INTEGER REFERENCES registro_extraido(id),
          conferencia_json TEXT NOT NULL CHECK (json_valid(conferencia_json)),
          promovido_em TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_santander_revisao_historico_registro ON santander_revisao_decisao_historico(registro_extraido_id);
      `)
    }
  },
  {
    version: 35,
    description:
      'Correspondências CANDIDATAS entre a evidência de fluxos da Conta Corrente BTG e o extrato Santander / outra conta BTG (opção C). Só referências às evidências, critérios observados e nível de confiança; nunca copia texto de documento, nunca classifica e nunca apaga (uma candidata não sustentada fica inativa). Só cria tabela nova; não toca registros, itens, transações nem documentos existentes.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS fluxo_correspondencia_candidata (
          id TEXT PRIMARY KEY,
          tipo TEXT NOT NULL CHECK (tipo IN ('btg-santander','btg-btg')),
          referencia_btg TEXT NOT NULL,
          referencia_contraparte TEXT NOT NULL,
          confianca TEXT NOT NULL CHECK (confianca IN ('media','baixa')),
          criterios_json TEXT NOT NULL CHECK (json_valid(criterios_json)),
          ativa INTEGER NOT NULL CHECK (ativa IN (0,1)),
          motivo_inativa TEXT,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          CHECK (referencia_btg <> referencia_contraparte)
        );
        CREATE INDEX IF NOT EXISTS idx_fluxo_candidata_btg ON fluxo_correspondencia_candidata(referencia_btg);
        CREATE INDEX IF NOT EXISTS idx_fluxo_candidata_contraparte ON fluxo_correspondencia_candidata(referencia_contraparte);
      `)
    }
  },
  {
    version: 36,
    description:
      'Decisão HUMANA sobre a natureza de um fluxo de fronteira da Conta Corrente BTG, vinculada a um ESCOPO de cálculo (conjunto de contas técnicas). Uma linha por fluxo e escopo; reversível (estado ativa | revogada) com histórico append-only e idempotência por chave de solicitação. Nunca altera a evidência documental nem cria lançamento. Só cria tabelas novas.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS fluxo_decisao (
          fluxo_referencia TEXT NOT NULL,
          escopo_chave TEXT NOT NULL,
          escopo_contas_json TEXT NOT NULL CHECK (json_valid(escopo_contas_json)),
          natureza TEXT NOT NULL CHECK (natureza IN ('aporte-externo','retirada-externa','transferencia-interna','transferencia-entre-titulares','nao-identificado')),
          estado TEXT NOT NULL CHECK (estado IN ('ativa','revogada')),
          versao INTEGER NOT NULL CHECK (versao >= 1),
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          PRIMARY KEY (fluxo_referencia, escopo_chave)
        );

        CREATE TABLE IF NOT EXISTS fluxo_decisao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          fluxo_referencia TEXT NOT NULL,
          escopo_chave TEXT NOT NULL,
          natureza_anterior TEXT,
          estado_anterior TEXT,
          natureza_nova TEXT NOT NULL,
          estado_novo TEXT NOT NULL CHECK (estado_novo IN ('ativa','revogada')),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_fluxo_decisao_historico_fluxo ON fluxo_decisao_historico(fluxo_referencia, escopo_chave);
      `)
    }
  },
  {
    version: 37,
    description:
      'Conciliação HUMANA entre um pagamento de cartão (transação do extrato já tipada como PagamentoFatura) e a fatura importada que ele paga, ou a declaração explícita de que a fatura não foi importada. Uma linha por pagamento; revogável, com histórico append-only e chave de solicitação única. Nunca é gerada automaticamente, nunca altera nem cria lançamento e não muda totais: só registra a decisão e deixa a cobertura auditável.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pagamento_fatura_vinculo (
          entidade_definitiva_id INTEGER PRIMARY KEY,
          decisao TEXT NOT NULL CHECK (decisao IN ('vinculada','fatura-nao-importada')),
          fatura_documento_id TEXT,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','revogada')),
          versao INTEGER NOT NULL CHECK (versao >= 1),
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          CHECK ((decisao = 'vinculada' AND fatura_documento_id IS NOT NULL) OR (decisao = 'fatura-nao-importada' AND fatura_documento_id IS NULL))
        );

        CREATE TABLE IF NOT EXISTS pagamento_fatura_vinculo_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entidade_definitiva_id INTEGER NOT NULL,
          decisao_anterior TEXT,
          fatura_anterior TEXT,
          estado_anterior TEXT,
          decisao_nova TEXT NOT NULL,
          fatura_nova TEXT,
          estado_novo TEXT NOT NULL CHECK (estado_novo IN ('ativa','revogada')),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pagamento_fatura_vinculo_fatura ON pagamento_fatura_vinculo(fatura_documento_id);
        CREATE INDEX IF NOT EXISTS idx_pagamento_fatura_vinculo_hist_pag ON pagamento_fatura_vinculo_historico(entidade_definitiva_id);
      `)
    }
  },
  {
    version: 38,
    description:
      'Revisão em LOTE da classificação (Pacote 2B): uma decisão humana única aplicada a um grupo de movimentos comprovadamente equivalentes (mesma origem, mesmo sentido, mesmo texto normalizado), com prévia e confirmação. Cada lote guarda o snapshot de cada item antes da escrita para reversão auditável (nunca sobrescreve movimento alterado depois). Chave de solicitação única (idempotência). Não cria regra aprendida e não altera lançamentos.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS classificacao_lote (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chave_solicitacao TEXT NOT NULL UNIQUE,
          rotulo TEXT NOT NULL,
          origem_tipo TEXT NOT NULL,
          sentido TEXT NOT NULL,
          alvo_json TEXT NOT NULL,
          quantidade INTEGER NOT NULL CHECK (quantidade >= 1),
          estado TEXT NOT NULL CHECK (estado IN ('aplicado','revertido')),
          criado_em TEXT NOT NULL,
          revertido_em TEXT,
          chave_reversao TEXT UNIQUE
        );

        CREATE TABLE IF NOT EXISTS classificacao_lote_item (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lote_id INTEGER NOT NULL REFERENCES classificacao_lote(id),
          entidade_definitiva_id INTEGER NOT NULL,
          versao_antes INTEGER NOT NULL,
          versao_depois INTEGER NOT NULL,
          snapshot_antes_json TEXT,
          revertido INTEGER NOT NULL DEFAULT 0 CHECK (revertido IN (0,1)),
          motivo_nao_revertido TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_classificacao_lote_item_lote ON classificacao_lote_item(lote_id);
        CREATE INDEX IF NOT EXISTS idx_classificacao_lote_item_entidade ON classificacao_lote_item(entidade_definitiva_id);
      `)
    }
  },
  {
    version: 39,
    description:
      'renda_pendente_qualificacao_decisao — F13 (G1a, decisão do usuário 2026-10-16): decisão HUMANA, com evidência obrigatória, que qualifica uma linha "JUROS S/ CAPITAL S/ {ativo}" (sem À VISTA/ALUGUEL) da Conta Corrente BTG como à-vista ou aluguel. Nunca inferida por nome de ativo ou repetição de valor; a linha permanece fora de registros/totais de proventos até esta decisão existir. Registro nunca é apagado (estados ativa|revogada) — revogar permite redecidir sem perder o histórico. Só cria tabela nova.',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS renda_pendente_qualificacao_decisao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          aba TEXT NOT NULL,
          linha INTEGER NOT NULL,
          decisao TEXT NOT NULL CHECK (decisao IN ('a-vista','aluguel')),
          evidencia TEXT NOT NULL CHECK (length(trim(evidencia)) > 0),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','revogada')),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_renda_pendente_qualificacao_ativa
          ON renda_pendente_qualificacao_decisao(documento_fisico_id, aba, linha) WHERE estado = 'ativa';
        CREATE INDEX IF NOT EXISTS idx_renda_pendente_qualificacao_documento ON renda_pendente_qualificacao_decisao(documento_fisico_id);
      `)
    }
  },
  {
    version: 40,
    description: 'rotação única auditada de identidade e prova documental de continuidade BTG',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS identidade_conta_referencia_historico (
          id INTEGER PRIMARY KEY CHECK(id=1), referencia_anterior_json TEXT NOT NULL,
          kcv_novo TEXT NOT NULL, contas_btg_anteriores_json TEXT NOT NULL,
          motivo TEXT NOT NULL CHECK(motivo='perda-confirmada'), estado TEXT NOT NULL CHECK(estado='substituida'),
          criado_em TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS btg_continuidade_chave (
          conta_historica_id TEXT PRIMARY KEY, conta_nova_id TEXT NOT NULL UNIQUE,
          documento_prova_id TEXT NOT NULL REFERENCES documento_fisico(id),
          rotacao_id INTEGER NOT NULL REFERENCES identidade_conta_referencia_historico(id),
          criterio TEXT NOT NULL CHECK(criterio='mesmos-bytes-e-escopo-conferido'),
          hmac_antigo_reautenticado INTEGER NOT NULL CHECK(hmac_antigo_reautenticado=0),
          criado_em TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS identidade_historico_sem_update BEFORE UPDATE ON identidade_conta_referencia_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS identidade_historico_sem_delete BEFORE DELETE ON identidade_conta_referencia_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS btg_continuidade_sem_update BEFORE UPDATE ON btg_continuidade_chave BEGIN SELECT RAISE(ABORT,'prova-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS btg_continuidade_sem_delete BEFORE DELETE ON btg_continuidade_chave BEGIN SELECT RAISE(ABORT,'prova-imutavel'); END;
      `)
    }
  },
  {
    version: 41,
    description: 'inventário e provas documentais separadas dos HMACs históricos',
    up: db => db.exec(`
      CREATE TABLE IF NOT EXISTS rotacao_inventario_documental (
        id INTEGER PRIMARY KEY CHECK(id=1) REFERENCES identidade_conta_referencia_historico(id),
        documentos_json TEXT NOT NULL, assinatura TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS continuidade_documental_chave (
        documento_prova_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
        dominio TEXT NOT NULL CHECK(dominio IN ('santander','fatura')),
        identidade_historica TEXT NOT NULL, identidade_nova TEXT NOT NULL,
        escopo_atual_json TEXT NOT NULL, assinatura TEXT NOT NULL,
        hmac_antigo_reautenticado INTEGER NOT NULL CHECK(hmac_antigo_reautenticado=0)
      );
      CREATE TRIGGER IF NOT EXISTS inventario_rotacao_sem_update BEFORE UPDATE ON rotacao_inventario_documental BEGIN SELECT RAISE(ABORT,'inventario-imutavel'); END;
      CREATE TRIGGER IF NOT EXISTS inventario_rotacao_sem_delete BEFORE DELETE ON rotacao_inventario_documental BEGIN SELECT RAISE(ABORT,'inventario-imutavel'); END;
      CREATE TRIGGER IF NOT EXISTS continuidade_documental_sem_update BEFORE UPDATE ON continuidade_documental_chave BEGIN SELECT RAISE(ABORT,'prova-imutavel'); END;
      CREATE TRIGGER IF NOT EXISTS continuidade_documental_sem_delete BEFORE DELETE ON continuidade_documental_chave BEGIN SELECT RAISE(ABORT,'prova-imutavel'); END;
    `)
  },
  {
    version: 42,
    description: 'vínculo humano e auditável de titularidade para fontes sem titular comprovado',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS titularidade_vinculo (
          escopo TEXT NOT NULL CHECK(escopo IN ('documento','conta-btg')),
          chave TEXT NOT NULL,
          titular TEXT NOT NULL CHECK(length(trim(titular)) BETWEEN 2 AND 120),
          ativa INTEGER NOT NULL CHECK(ativa IN (0,1)),
          versao INTEGER NOT NULL,
          atualizado_em TEXT NOT NULL,
          PRIMARY KEY (escopo, chave)
        );
        CREATE TABLE IF NOT EXISTS titularidade_vinculo_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          escopo TEXT NOT NULL,
          chave TEXT NOT NULL,
          acao TEXT NOT NULL CHECK(acao IN ('vincular','corrigir','remover')),
          titular_anterior TEXT,
          titular_novo TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS titularidade_historico_sem_update BEFORE UPDATE ON titularidade_vinculo_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS titularidade_historico_sem_delete BEFORE DELETE ON titularidade_vinculo_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS titularidade_vinculo_sem_delete BEFORE DELETE ON titularidade_vinculo BEGIN SELECT RAISE(ABORT,'vinculo-so-desativavel'); END;
      `)
    }
  },
  {
    version: 43,
    description: 'marcador persistente de OCR em andamento/interrompido para recuperação após reinício',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ocr_processamento_pendente (
          documento_fisico_id TEXT PRIMARY KEY CHECK(length(documento_fisico_id)=64),
          nome_arquivo_original TEXT,
          estado TEXT NOT NULL CHECK(estado IN ('em-andamento','interrompido','falhou')),
          codigo_falha TEXT,
          tem_copia INTEGER NOT NULL CHECK(tem_copia IN (0,1)),
          tentativas INTEGER NOT NULL,
          iniciado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    version: 44,
    description: 'proveniência da regra PADRÃO do produto em classificacao_financeira: distingue regra padrão, regra importada, aprendida e manual sem tocar as colunas existentes',
    up: (db) => {
      // Guarda de existência (mesmo padrão das migrations 26/29): rodar de novo sobre um esquema que já tem as colunas nunca trava a abertura.
      const colunas = new Set((db.prepare('PRAGMA table_info(classificacao_financeira)').all() as { name: string }[]).map((c) => c.name))
      if (!colunas.has('regra_padrao_chave')) db.exec('ALTER TABLE classificacao_financeira ADD COLUMN regra_padrao_chave TEXT')
      if (!colunas.has('regra_padrao_versao')) db.exec('ALTER TABLE classificacao_financeira ADD COLUMN regra_padrao_versao INTEGER')
    }
  },
  {
    version: 45,
    description: 'decisão humana sobre variações de identidade própria: confirmada vale como identidade; rejeitada não é sugerida de novo sem nova evidência; histórico append-only',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS identidade_variacao_decisao (
          nome_normalizado TEXT PRIMARY KEY CHECK(length(trim(nome_normalizado)) BETWEEN 3 AND 120),
          identidade_relacionada TEXT NOT NULL CHECK(length(trim(identidade_relacionada)) BETWEEN 3 AND 120),
          decisao TEXT NOT NULL CHECK(decisao IN ('confirmada','rejeitada')),
          ocorrencias_na_decisao INTEGER NOT NULL CHECK(ocorrencias_na_decisao >= 0),
          decidido_em TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS identidade_variacao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          nome_normalizado TEXT NOT NULL,
          acao TEXT NOT NULL CHECK(acao IN ('confirmar','rejeitar','desfazer')),
          decisao_anterior TEXT CHECK(decisao_anterior IS NULL OR decisao_anterior IN ('confirmada','rejeitada')),
          alterado_em TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS identidade_variacao_historico_sem_update BEFORE UPDATE ON identidade_variacao_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS identidade_variacao_historico_sem_delete BEFORE DELETE ON identidade_variacao_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
      `)
    }
  },
  {
    version: 46,
    description: 'exclusão LÓGICA de documento: marca entidades e processamentos do documento como excluídos (nada é apagado; toda leitura financeira passa a ignorá-los), libera a chave do processamento para uma reimportação limpa e registra a exclusão com prévia e histórico append-only',
    up: (db) => {
      const col = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name))
      if (!col('entidade_definitiva').has('excluida_em')) db.exec('ALTER TABLE entidade_definitiva ADD COLUMN excluida_em TEXT')
      if (!col('documento_processamento').has('excluido_em')) db.exec('ALTER TABLE documento_processamento ADD COLUMN excluido_em TEXT')
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_entidade_definitiva_excluida ON entidade_definitiva(excluida_em);
        CREATE TABLE IF NOT EXISTS documento_exclusao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          modo TEXT NOT NULL CHECK (modo IN ('reimportar','definitiva')),
          estado TEXT NOT NULL CHECK (estado IN ('ativa','revertida')),
          previa_json TEXT NOT NULL CHECK (json_valid(previa_json)),
          processamentos_json TEXT NOT NULL CHECK (json_valid(processamentos_json)),
          copia_removida INTEGER NOT NULL DEFAULT 0 CHECK (copia_removida IN (0,1)),
          chave_solicitacao TEXT NOT NULL UNIQUE,
          criado_em TEXT NOT NULL,
          revertido_em TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_documento_exclusao_ativa ON documento_exclusao(documento_fisico_id) WHERE estado = 'ativa';
        CREATE TABLE IF NOT EXISTS documento_exclusao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          exclusao_id INTEGER NOT NULL REFERENCES documento_exclusao(id),
          acao TEXT NOT NULL CHECK (acao IN ('excluir','reverter','invalidar-decisao','revogar-vinculo','desativar-regra','arquivar-estado')),
          detalhe_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detalhe_json)),
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_documento_exclusao_historico ON documento_exclusao_historico(exclusao_id);
        CREATE TRIGGER IF NOT EXISTS documento_exclusao_historico_sem_update BEFORE UPDATE ON documento_exclusao_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS documento_exclusao_historico_sem_delete BEFORE DELETE ON documento_exclusao_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
      `)
    }
  },
  {
    version: 47,
    description: 'alias persistente de categoria: renomear/reorganizar categorias de Despesas, inclusive as já usadas ou da referência, sem o nome antigo ressuscitar na reimportação; histórico append-only',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS categoria_alias (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          dominio TEXT NOT NULL CHECK (dominio IN ('despesas')),
          categoria_antiga TEXT NOT NULL CHECK (length(trim(categoria_antiga)) > 0),
          subcategoria_antiga TEXT NOT NULL CHECK (length(trim(subcategoria_antiga)) > 0),
          categoria_nova TEXT NOT NULL CHECK (length(trim(categoria_nova)) > 0),
          subcategoria_nova TEXT NOT NULL CHECK (length(trim(subcategoria_nova)) > 0),
          estado TEXT NOT NULL CHECK (estado IN ('ativa','desfeita')),
          criado_em TEXT NOT NULL,
          desfeito_em TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_categoria_alias_ativa ON categoria_alias(dominio, categoria_antiga, subcategoria_antiga) WHERE estado = 'ativa';
        CREATE TABLE IF NOT EXISTS categoria_alias_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alias_id INTEGER NOT NULL REFERENCES categoria_alias(id),
          acao TEXT NOT NULL CHECK (acao IN ('renomear','desfazer')),
          detalhe_json TEXT NOT NULL CHECK (json_valid(detalhe_json)),
          alterado_em TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS categoria_alias_historico_sem_update BEFORE UPDATE ON categoria_alias_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS categoria_alias_historico_sem_delete BEFORE DELETE ON categoria_alias_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
      `)
    }
  },
  {
    version: 48,
    description: 'compras de TERCEIROS: tratamento/terceiro na classificação (o tipo lógico CompraTerceiros guarda tipo_economico = Despesa + tratamento, sem mexer nos CHECKs), regra aprendida própria (evidência e histórico append-only), histórico de classificação aceita o campo terceiro, e adiamento persistente de pendências (Revisar depois)',
    up: (db) => {
      const col = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name))
      const existentes = col('classificacao_financeira')
      if (!existentes.has('tratamento')) db.exec("ALTER TABLE classificacao_financeira ADD COLUMN tratamento TEXT CHECK (tratamento IS NULL OR tratamento = 'terceiros')")
      if (!existentes.has('terceiro')) db.exec('ALTER TABLE classificacao_financeira ADD COLUMN terceiro TEXT')
      if (!existentes.has('regra_terceiros_id')) db.exec('ALTER TABLE classificacao_financeira ADD COLUMN regra_terceiros_id INTEGER')
      if (!existentes.has('regra_terceiros_versao')) db.exec('ALTER TABLE classificacao_financeira ADD COLUMN regra_terceiros_versao INTEGER')
      db.exec(`
        CREATE TABLE IF NOT EXISTS regra_terceiros (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chave TEXT NOT NULL UNIQUE CHECK (length(trim(chave)) > 0),
          origem_tipo TEXT NOT NULL CHECK (length(trim(origem_tipo)) > 0),
          descricao_exibicao TEXT NOT NULL,
          terceiro TEXT NOT NULL CHECK (length(trim(terceiro)) BETWEEN 1 AND 60),
          categoria TEXT,
          subcategoria TEXT,
          parcelada INTEGER NOT NULL CHECK (parcelada IN (0,1)),
          status TEXT NOT NULL CHECK (status IN ('ativa','candidata','suspensa','desativada')),
          motivo_suspensao TEXT,
          versao INTEGER NOT NULL DEFAULT 1 CHECK (versao >= 1),
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL,
          CHECK ((categoria IS NULL) = (subcategoria IS NULL))
        );
        CREATE TABLE IF NOT EXISTS regra_terceiros_evidencia (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          regra_id INTEGER NOT NULL REFERENCES regra_terceiros(id),
          entidade_definitiva_id INTEGER NOT NULL REFERENCES entidade_definitiva(id),
          vigente INTEGER NOT NULL DEFAULT 1 CHECK (vigente IN (0,1)),
          registrada_em TEXT NOT NULL,
          superada_em TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_regra_terceiros_evidencia_regra ON regra_terceiros_evidencia(regra_id);
        CREATE TABLE IF NOT EXISTS regra_terceiros_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          regra_id INTEGER NOT NULL REFERENCES regra_terceiros(id),
          efeito TEXT NOT NULL,
          status_anterior TEXT,
          status_novo TEXT NOT NULL,
          terceiro_anterior TEXT,
          terceiro_novo TEXT NOT NULL,
          origem_entidade_definitiva_id INTEGER REFERENCES entidade_definitiva(id),
          alterado_em TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS regra_terceiros_historico_sem_update BEFORE UPDATE ON regra_terceiros_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS regra_terceiros_historico_sem_delete BEFORE DELETE ON regra_terceiros_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TABLE IF NOT EXISTS pendencia_adiada (
          tipo TEXT NOT NULL CHECK (tipo IN ('lote','santander-revisao','jcp')),
          ref TEXT NOT NULL CHECK (length(ref) BETWEEN 1 AND 120),
          adiada_em TEXT NOT NULL,
          vezes INTEGER NOT NULL DEFAULT 1 CHECK (vezes >= 1),
          PRIMARY KEY (tipo, ref)
        );
      `)
      // O histórico de classificação aceita o campo `terceiro`: o CHECK de `campo` não pode ser alterado, então a tabela (simples, sem filhos) é reconstruída.
      const sqlHist = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'classificacao_historico'").get() as { sql: string } | undefined)?.sql ?? ''
      if (!sqlHist.includes("'terceiro'")) {
        db.exec(`
          CREATE TABLE classificacao_historico_nova (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entidade_definitiva_id INTEGER NOT NULL REFERENCES entidade_definitiva(id),
            campo TEXT NOT NULL CHECK (campo IN ('tipoEconomico','categoria','subcategoria','carteira','terceiro')),
            valor_anterior TEXT,
            valor_novo TEXT,
            alterado_em TEXT NOT NULL
          );
          INSERT INTO classificacao_historico_nova (id, entidade_definitiva_id, campo, valor_anterior, valor_novo, alterado_em)
            SELECT id, entidade_definitiva_id, campo, valor_anterior, valor_novo, alterado_em FROM classificacao_historico;
          DROP TABLE classificacao_historico;
          ALTER TABLE classificacao_historico_nova RENAME TO classificacao_historico;
          CREATE INDEX IF NOT EXISTS idx_classificacao_historico_entidade ON classificacao_historico(entidade_definitiva_id);
        `)
      }
      // A trilha da exclusão de fatura passa a registrar também a desativação de regras de compras de terceiros (o CHECK de `acao` não se altera: reconstrução).
      const sqlEx = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'documento_exclusao_historico'").get() as { sql: string } | undefined)?.sql ?? ''
      if (sqlEx !== '' && !sqlEx.includes('desativar-regra-terceiros')) {
        db.exec(`
          CREATE TABLE documento_exclusao_historico_nova (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            exclusao_id INTEGER NOT NULL REFERENCES documento_exclusao(id),
            acao TEXT NOT NULL CHECK (acao IN ('excluir','reverter','invalidar-decisao','revogar-vinculo','desativar-regra','desativar-regra-terceiros','arquivar-estado')),
            detalhe_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detalhe_json)),
            alterado_em TEXT NOT NULL
          );
          INSERT INTO documento_exclusao_historico_nova (id, exclusao_id, acao, detalhe_json, alterado_em) SELECT id, exclusao_id, acao, detalhe_json, alterado_em FROM documento_exclusao_historico;
          DROP TABLE documento_exclusao_historico;
          ALTER TABLE documento_exclusao_historico_nova RENAME TO documento_exclusao_historico;
          CREATE INDEX IF NOT EXISTS idx_documento_exclusao_historico ON documento_exclusao_historico(exclusao_id);
          CREATE TRIGGER IF NOT EXISTS documento_exclusao_historico_sem_update BEFORE UPDATE ON documento_exclusao_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
          CREATE TRIGGER IF NOT EXISTS documento_exclusao_historico_sem_delete BEFORE DELETE ON documento_exclusao_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        `)
      }
    }
  },
  {
    version: 49,
    description: 'base de conhecimento inicial: versões instaladas do pacote privado em tabelas próprias (regras com sentido, taxonomia, mapeamentos, equivalências, conflitos), ponteiro para a versão ativa, histórico append-only e proveniência da regra da base em classificacao_financeira — nada existente é alterado ou apagado; reverter é mover o ponteiro',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS base_conhecimento_versao (
          versao INTEGER PRIMARY KEY CHECK (versao >= 1),
          hash_conteudo TEXT NOT NULL CHECK (length(hash_conteudo) = 64),
          esquema INTEGER NOT NULL CHECK (esquema >= 1),
          instalada_em TEXT NOT NULL,
          conflitos_json TEXT NOT NULL CHECK (json_valid(conflitos_json)),
          resumo_json TEXT NOT NULL CHECK (json_valid(resumo_json))
        );
        CREATE TABLE IF NOT EXISTS base_conhecimento_ativa (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          versao INTEGER REFERENCES base_conhecimento_versao(versao),
          alterada_em TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS base_conhecimento_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          acao TEXT NOT NULL CHECK (acao IN ('instalar','reverter')),
          versao_anterior INTEGER,
          versao_nova INTEGER,
          hash_conteudo TEXT,
          backup_arquivo TEXT,
          alterado_em TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS base_conhecimento_historico_sem_update BEFORE UPDATE ON base_conhecimento_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TRIGGER IF NOT EXISTS base_conhecimento_historico_sem_delete BEFORE DELETE ON base_conhecimento_historico BEGIN SELECT RAISE(ABORT,'historico-imutavel'); END;
        CREATE TABLE IF NOT EXISTS base_regra (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          versao INTEGER NOT NULL REFERENCES base_conhecimento_versao(versao),
          chave TEXT NOT NULL CHECK (length(trim(chave)) > 0),
          sentido TEXT CHECK (sentido IS NULL OR sentido IN ('entrada','saida')),
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','necessita_revisao')),
          motivos_json TEXT NOT NULL CHECK (json_valid(motivos_json)),
          alertas_json TEXT NOT NULL CHECK (json_valid(alertas_json))
        );
        CREATE INDEX IF NOT EXISTS idx_base_regra_versao ON base_regra(versao);
        CREATE TABLE IF NOT EXISTS base_taxonomia (
          versao INTEGER NOT NULL REFERENCES base_conhecimento_versao(versao),
          dominio TEXT NOT NULL CHECK (dominio IN ('despesas','patrimonio')),
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_base_taxonomia_versao ON base_taxonomia(versao, dominio);
        CREATE TABLE IF NOT EXISTS base_mapeamento (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          versao INTEGER NOT NULL REFERENCES base_conhecimento_versao(versao),
          dominio TEXT NOT NULL CHECK (dominio IN ('emissor','ativo','estrutural')),
          chave TEXT NOT NULL CHECK (length(trim(chave)) > 0),
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','necessita_revisao')),
          motivos_json TEXT NOT NULL CHECK (json_valid(motivos_json))
        );
        CREATE INDEX IF NOT EXISTS idx_base_mapeamento_versao ON base_mapeamento(versao, dominio);
        CREATE TABLE IF NOT EXISTS base_equivalencia (
          versao INTEGER NOT NULL REFERENCES base_conhecimento_versao(versao),
          dominio TEXT NOT NULL CHECK (dominio IN ('despesas','patrimonio')),
          de_categoria TEXT NOT NULL,
          de_subcategoria TEXT NOT NULL,
          para_categoria TEXT NOT NULL,
          para_subcategoria TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_base_equivalencia_versao ON base_equivalencia(versao);
      `)
      const colunas = new Set((db.prepare('PRAGMA table_info(classificacao_financeira)').all() as { name: string }[]).map((c) => c.name))
      if (!colunas.has('regra_base_id')) db.exec('ALTER TABLE classificacao_financeira ADD COLUMN regra_base_id INTEGER')
      if (!colunas.has('regra_base_versao')) db.exec('ALTER TABLE classificacao_financeira ADD COLUMN regra_base_versao INTEGER')
    }
  },
  {
    version: 50,
    description: 'prova documental de transferência entre contas do mesmo titular: fingerprints (HMAC com a chave da instalação) do nome do titular da Capa BTG e as provas calculadas por lançamento — o nome nunca é gravado; substitui o cadastro de identidade',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS titular_documental_variante (
          conta_id TEXT NOT NULL CHECK (length(conta_id) = 64),
          variante_hmac TEXT NOT NULL CHECK (length(variante_hmac) = 64),
          completa INTEGER NOT NULL CHECK (completa IN (0,1)),
          PRIMARY KEY (conta_id, variante_hmac)
        );
        CREATE INDEX IF NOT EXISTS idx_titular_documental_variante_hmac ON titular_documental_variante(variante_hmac);
        CREATE TABLE IF NOT EXISTS transferencia_propria_prova (
          entidade_definitiva_id INTEGER PRIMARY KEY REFERENCES entidade_definitiva(id),
          prova TEXT NOT NULL CHECK (prova IN ('btg','extratos')),
          titular_conta_id TEXT NOT NULL CHECK (length(titular_conta_id) = 64),
          par_referencia TEXT NOT NULL CHECK (length(par_referencia) > 0),
          calculada_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Transferência PRESUMIDA entre contas do mesmo titular (sem a outra perna). Aditiva: tabela nova, vazia; nada existente é alterado.
    version: 51,
    description: 'transferência PRESUMIDA entre contas do mesmo titular: identidade do titular sem a outra perna; só o fingerprint do titular, tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS transferencia_propria_presuncao (
          entidade_definitiva_id INTEGER PRIMARY KEY REFERENCES entidade_definitiva(id),
          titular_conta_id TEXT NOT NULL CHECK (length(titular_conta_id) = 64),
          calculada_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Extrato Santander cujo saldo diário impresso não fecha com as movimentações lidas: importa assim mesmo e guarda a divergência (informativa). Aditiva, vazia.
    version: 52,
    description: 'divergência de saldo diário do extrato Santander: dia, saldo esperado, impresso e diferença, só informativa; tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS extrato_santander_divergencia_saldo (
          documento_fisico_id TEXT NOT NULL,
          data TEXT NOT NULL,
          esperado_centavos INTEGER NOT NULL,
          impresso_centavos INTEGER NOT NULL,
          diferenca_centavos INTEGER NOT NULL,
          PRIMARY KEY (documento_fisico_id, data)
        );
      `)
    }
  },
  {
    // Movimentação manual (origem 'manual' por CHECK, nunca indistinguível do documental). Aditiva: duas tabelas novas e vazias; nada existente é alterado.
    version: 53,
    description: 'movimentação manual: fato de origem manual, rastreável, cancelamento lógico com motivo e histórico; coincidência com extrato (T1) e decisão "são diferentes"; tabelas aditivas e vazias',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS movimentacao_manual (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chave_solicitacao TEXT NOT NULL UNIQUE,
          origem TEXT NOT NULL DEFAULT 'manual' CHECK (origem = 'manual'),
          data TEXT NOT NULL,
          descricao TEXT NOT NULL,
          valor_centavos INTEGER NOT NULL CHECK (valor_centavos <> 0),
          instituicao TEXT,
          documento_origem_id TEXT,
          entidade_definitiva_id INTEGER REFERENCES entidade_definitiva(id),
          estado TEXT NOT NULL CHECK (estado IN ('ativa', 'cancelada')),
          cancelamento_motivo TEXT,
          substitui_id INTEGER REFERENCES movimentacao_manual(id),
          coincidencia_entidade_id INTEGER REFERENCES entidade_definitiva(id),
          coincidencia_decisao TEXT CHECK (coincidencia_decisao IS NULL OR coincidencia_decisao = 'sao-diferentes'),
          versao INTEGER NOT NULL DEFAULT 1,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_movimentacao_manual_data ON movimentacao_manual(data);

        CREATE TABLE IF NOT EXISTS movimentacao_manual_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          movimentacao_id INTEGER NOT NULL REFERENCES movimentacao_manual(id),
          evento TEXT NOT NULL,
          detalhe TEXT,
          registrado_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Correção auditada ESTREITA do cartão de lançamentos de fatura Santander já gravados com a atribuição por coluna (a ordem de leitura é a atribuição quando o
    // VALOR TOTAL do cartão a prova). Aditiva e vazia: só registra o que a manutenção corrigir; nenhum dado existente é alterado por esta migration.
    version: 54,
    description: 'correção auditada do cartão/titular de lançamento de fatura Santander (prova pelo VALOR TOTAL do cartão): antes, depois, evidência e data; tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS santander_cartao_correcao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          registro_extraido_id INTEGER NOT NULL REFERENCES registro_extraido(id),
          item_proposto_id INTEGER NOT NULL REFERENCES item_proposto(id),
          entidade_definitiva_id INTEGER REFERENCES entidade_definitiva(id),
          cartao_antes TEXT,
          titular_antes TEXT,
          cartao_depois TEXT NOT NULL,
          titular_depois TEXT,
          evidencia TEXT NOT NULL CHECK (evidencia IN ('valor-total-do-cartao')),
          corrigido_em TEXT NOT NULL,
          UNIQUE (item_proposto_id, cartao_depois)
        );
        CREATE INDEX IF NOT EXISTS idx_santander_cartao_correcao_documento ON santander_cartao_correcao(documento_fisico_id);
      `)
    }
  },
  {
    // Regra de CARTÃO da fatura Santander (decisão do usuário): tratamento econômico das compras do cartão, separado da identificação documental do portador.
    // Versionada (concorrência otimista) e com histórico append-only; a decisão entra uma vez e nunca sobrescreve alteração posterior. Aditiva e vazia.
    version: 55,
    description: 'regra_cartao / regra_cartao_historico: tratamento econômico por cartão da fatura Santander (consumo ou aporte em investimento), atribuição econômica, versão e histórico; tabelas aditivas e vazias',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS regra_cartao (
          cartao TEXT PRIMARY KEY CHECK (length(cartao) = 4 AND cartao NOT GLOB '*[^0-9]*'),
          tratamento TEXT NOT NULL CHECK (tratamento IN ('consumo','aporte-cotas-gouveias')),
          atribuicao_economica TEXT NOT NULL CHECK (atribuicao_economica IN ('titular-principal')),
          portador_distinto INTEGER NOT NULL DEFAULT 0 CHECK (portador_distinto IN (0,1)),
          ativa INTEGER NOT NULL DEFAULT 1 CHECK (ativa IN (0,1)),
          versao INTEGER NOT NULL CHECK (versao >= 1),
          observacao TEXT,
          criada_em TEXT NOT NULL,
          atualizada_em TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS regra_cartao_historico (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          cartao TEXT NOT NULL REFERENCES regra_cartao(cartao),
          versao INTEGER NOT NULL,
          evento TEXT NOT NULL CHECK (evento IN ('registrada','alterada')),
          tratamento_anterior TEXT,
          tratamento_novo TEXT NOT NULL,
          atribuicao_anterior TEXT,
          atribuicao_nova TEXT NOT NULL,
          ativa_anterior INTEGER,
          ativa_nova INTEGER NOT NULL,
          motivo TEXT NOT NULL,
          alterado_em TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_regra_cartao_historico_cartao ON regra_cartao_historico(cartao);
      `)
    }
  },
  {
    // Identificação AUTOMÁTICA de titular e mês das planilhas "Ativos" (nome do arquivo + posição XP que comprova titular e ano). Só registra o que o Aureon identificou sozinho
    // (evidência, ano/mês, data); a declaração em si usa as tabelas de sempre. Aditiva e vazia.
    version: 56,
    description: 'identificacao_automatica_ativos: planilha Ativos cujo titular e mês o Aureon identificou sozinho (evidência XP, ano/mês, versão da regra); tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS identificacao_automatica_ativos (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          titular TEXT NOT NULL,
          ano INTEGER NOT NULL CHECK (ano BETWEEN 2000 AND 2100),
          mes INTEGER NOT NULL CHECK (mes BETWEEN 1 AND 12),
          xp_documento_id TEXT REFERENCES documento_fisico(id),
          regra_versao INTEGER NOT NULL CHECK (regra_versao >= 1),
          identificado_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Natureza PROVADA por pareamento documental exato: devolução de PIX × envio, PIX recusado × estornado (C6) e o crédito "Pag Fatura" da fatura C6.
    // Guarda só a natureza, a regra, a versão da regra e a outra perna; nenhum nome nem valor. Aditiva e vazia.
    version: 57,
    description: 'natureza_provada: Estorno/PagamentoFatura provado por pareamento documental exato (regra, versão e outra perna); tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS natureza_provada (
          entidade_definitiva_id INTEGER PRIMARY KEY REFERENCES entidade_definitiva(id),
          natureza TEXT NOT NULL CHECK (natureza IN ('Estorno', 'PagamentoFatura')),
          regra TEXT NOT NULL CHECK (regra IN ('estorno-pix-devolvido', 'estorno-pix-recusado', 'pagamento-fatura-c6-rotulo')),
          par_entidade_id INTEGER REFERENCES entidade_definitiva(id),
          regra_versao INTEGER NOT NULL CHECK (regra_versao >= 1),
          calculada_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Estado independente "Finalidade não identificada" (PIX/TED sem finalidade, abaixo do limiar de materialidade): não é categoria nem natureza econômica. Guarda só a direção, o valor
    // absoluto, a origem do estado, a versão da política e a data; a entidade financeira original nunca é tocada. Derivado e recalculado por inteiro. Aditiva e vazia.
    version: 58,
    description: 'finalidade_nao_identificada: PIX/TED sem finalidade abaixo da materialidade (direção, valor, origem, versão da política); tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS finalidade_nao_identificada (
          entidade_definitiva_id INTEGER PRIMARY KEY REFERENCES entidade_definitiva(id),
          direcao TEXT NOT NULL CHECK (direcao IN ('entrada', 'saida')),
          valor_centavos INTEGER NOT NULL CHECK (valor_centavos >= 0),
          origem TEXT NOT NULL CHECK (origem IN ('politica-materialidade')),
          politica_versao INTEGER NOT NULL CHECK (politica_versao >= 1),
          criada_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Titular de conta BTG identificado AUTOMATICAMENTE pela Capa do extrato: o rótulo do titular no XP é o início, por palavras inteiras, do nome da Capa.
    // Guarda só a conta (HMAC opaco), o rótulo gravado, o documento da conta, o XP de evidência, a versão da regra e a data; o nome da Capa nunca é gravado. Aditiva e vazia.
    version: 59,
    description: 'identificacao_automatica_btg: conta BTG cujo titular o Aureon identificou pela Capa do extrato (conta HMAC, rótulo XP, evidência, versão da regra); tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS identificacao_automatica_btg (
          conta_id TEXT PRIMARY KEY,
          titular TEXT NOT NULL,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          xp_documento_id TEXT REFERENCES documento_fisico(id),
          regra_versao INTEGER NOT NULL CHECK (regra_versao >= 1),
          identificado_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Transferência entre titulares DISTINTOS comprovada por documentos: o fluxo BTG, a conta, a conta BTG do outro lado (quando é BTG) e a referência do par. Sem nome nem valor. Aditiva e vazia.
    version: 60,
    description: 'transferencia_entre_titulares_prova: fluxo BTG com a outra perna provada em documento de outro titular (conta, contraparte BTG ou extrato, referência do par); tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS transferencia_entre_titulares_prova (
          fluxo_referencia TEXT PRIMARY KEY CHECK (length(fluxo_referencia) > 0),
          conta_id TEXT NOT NULL CHECK (length(conta_id) = 64),
          conta_contraparte_id TEXT CHECK (conta_contraparte_id IS NULL OR length(conta_contraparte_id) = 64),
          prova TEXT NOT NULL CHECK (prova IN ('btg-btg','btg-extrato')),
          par_referencia TEXT NOT NULL CHECK (length(par_referencia) > 0),
          calculada_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Base de conhecimento v8: decisões de COMPRA (só a impressão opaca, sem valor/data/banco em claro) e regras aprendidas exportadas. Guardadas por versão como
    // as demais tabelas `base_*`; aditivas e vazias até um pacote que as traga ser instalado.
    version: 61,
    description: 'base_compra (decisão de compra por impressão: linha/mes/plano) e base_aprendida (regra aprendida exportada) por versão da base de conhecimento; aditivas e vazias',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS base_compra (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          versao INTEGER NOT NULL REFERENCES base_conhecimento_versao(versao),
          impressao TEXT NOT NULL CHECK (length(impressao) = 32),
          tipo TEXT NOT NULL CHECK (tipo IN ('linha','mes','plano')),
          origem TEXT NOT NULL CHECK (origem IN ('aprovada','historico')),
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          estado TEXT NOT NULL CHECK (estado IN ('ativa','conflito')),
          multiplicidade INTEGER NOT NULL CHECK (multiplicidade >= 1)
        );
        CREATE INDEX IF NOT EXISTS idx_base_compra_versao ON base_compra(versao, impressao);
        CREATE TABLE IF NOT EXISTS base_aprendida (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          versao INTEGER NOT NULL REFERENCES base_conhecimento_versao(versao),
          origem_tipo TEXT NOT NULL CHECK (length(origem_tipo) > 0),
          sentido TEXT NOT NULL CHECK (sentido IN ('entrada','saida')),
          modo TEXT NOT NULL CHECK (modo IN ('exata','modelo')),
          chave TEXT NOT NULL CHECK (length(trim(chave)) > 0),
          categoria TEXT NOT NULL,
          subcategoria TEXT NOT NULL,
          tipo_economico TEXT CHECK (tipo_economico IS NULL OR tipo_economico IN ('Despesa','Receita'))
        );
        CREATE INDEX IF NOT EXISTS idx_base_aprendida_identidade ON base_aprendida(versao, origem_tipo, sentido, modo, chave);
      `)
    }
  },
  {
    // Nova regra de natureza provada — o crédito de uma fatura Itaú que a PRÓPRIA fatura vincula a uma compra (mesma data e estabelecimento, par único) é Estorno. A regra entra no CHECK da
    // tabela, que só pode ser ampliado recriando-a (as linhas existentes são copiadas, nada é perdido); a tabela é derivada e recalculada por inteiro na próxima rodada.
    version: 62,
    description: "natureza_provada: aceita a regra 'estorno-compra-mesma-fatura-itau' (recriada com as linhas copiadas); aditiva",
    up: (db) => {
      db.exec(`
        CREATE TABLE natureza_provada_nova (
          entidade_definitiva_id INTEGER PRIMARY KEY REFERENCES entidade_definitiva(id),
          natureza TEXT NOT NULL CHECK (natureza IN ('Estorno', 'PagamentoFatura')),
          regra TEXT NOT NULL CHECK (regra IN ('estorno-pix-devolvido', 'estorno-pix-recusado', 'pagamento-fatura-c6-rotulo', 'estorno-compra-mesma-fatura-itau')),
          par_entidade_id INTEGER REFERENCES entidade_definitiva(id),
          regra_versao INTEGER NOT NULL CHECK (regra_versao >= 1),
          calculada_em TEXT NOT NULL
        );
        INSERT INTO natureza_provada_nova (entidade_definitiva_id, natureza, regra, par_entidade_id, regra_versao, calculada_em)
          SELECT entidade_definitiva_id, natureza, regra, par_entidade_id, regra_versao, calculada_em FROM natureza_provada;
        DROP TABLE natureza_provada;
        ALTER TABLE natureza_provada_nova RENAME TO natureza_provada;
      `)
    }
  },
  {
    // O crédito de uma fatura Santander que a PRÓPRIA fatura vincula a uma compra (mesma data e estabelecimento, par único) é Estorno — a regra do Itaú estendida ao
    // Santander. Mesmo mecanismo da 62: o CHECK só pode ser ampliado recriando a tabela (linhas copiadas; a tabela é derivada e recalculada por inteiro na próxima rodada).
    version: 63,
    description: "natureza_provada: aceita a regra 'estorno-compra-mesma-fatura-santander' (recriada com as linhas copiadas); aditiva",
    up: (db) => {
      db.exec(`
        CREATE TABLE natureza_provada_nova (
          entidade_definitiva_id INTEGER PRIMARY KEY REFERENCES entidade_definitiva(id),
          natureza TEXT NOT NULL CHECK (natureza IN ('Estorno', 'PagamentoFatura')),
          regra TEXT NOT NULL CHECK (regra IN ('estorno-pix-devolvido', 'estorno-pix-recusado', 'pagamento-fatura-c6-rotulo', 'estorno-compra-mesma-fatura-itau', 'estorno-compra-mesma-fatura-santander')),
          par_entidade_id INTEGER REFERENCES entidade_definitiva(id),
          regra_versao INTEGER NOT NULL CHECK (regra_versao >= 1),
          calculada_em TEXT NOT NULL
        );
        INSERT INTO natureza_provada_nova (entidade_definitiva_id, natureza, regra, par_entidade_id, regra_versao, calculada_em)
          SELECT entidade_definitiva_id, natureza, regra, par_entidade_id, regra_versao, calculada_em FROM natureza_provada;
        DROP TABLE natureza_provada;
        ALTER TABLE natureza_provada_nova RENAME TO natureza_provada;
      `)
    }
  },
  {
    //  (B2, arquitetura da ativação §4.3): registro de EXECUÇÃO da ativação da base — criado na MESMA transação da instalação, com etapas
    // idempotentes (`etapa_concluida`) para retomar a reclassificação depois de uma queda — e o vínculo de cada alteração do histórico de classificação
    // à execução que a causou. ADITIVA: tabela nova + coluna anulável (nenhuma linha existente é alterada).
    version: 64,
    description: 'base_ativacao_execucao + classificacao_historico.execucao_base_id (reclassificação retomável e auditável da ativação); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS base_ativacao_execucao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          versao INTEGER NOT NULL CHECK (versao >= 1),
          hash_conteudo TEXT NOT NULL,
          backup_arquivo TEXT,
          iniciada_em TEXT NOT NULL,
          concluida_em TEXT,
          etapa_concluida TEXT NOT NULL CHECK (etapa_concluida IN ('instalada','efeitos','cartoes','despesas','patrimonio')),
          estado TEXT NOT NULL CHECK (estado IN ('em-andamento','retomada','concluida')),
          chave_gravada INTEGER NOT NULL DEFAULT 0 CHECK (chave_gravada IN (0,1)),
          regras_cartao INTEGER NOT NULL DEFAULT 0 CHECK (regras_cartao >= 0),
          efeitos_json TEXT CHECK (efeitos_json IS NULL OR json_valid(efeitos_json)),
          reavaliadas INTEGER NOT NULL DEFAULT 0,
          preservadas INTEGER NOT NULL DEFAULT 0,
          posicoes INTEGER NOT NULL DEFAULT 0,
          falhas INTEGER NOT NULL DEFAULT 0,
          retomadas INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_base_ativacao_execucao_estado ON base_ativacao_execucao(estado);
      `)
      const colunas = (db.prepare('PRAGMA table_info(classificacao_historico)').all() as Array<{ name: string }>).map((c) => c.name)
      if (!colunas.includes('execucao_base_id')) db.exec('ALTER TABLE classificacao_historico ADD COLUMN execucao_base_id INTEGER REFERENCES base_ativacao_execucao(id)')
    }
  },
  {
    //  (base v9 embarcada e perfil limpo): marca de GERAÇÃO do perfil, gravada pela própria migration. Em produção um banco de geração
    // anterior nunca chega aqui — é guardado em `anterior-…` ANTES de abrir/migrar (`inicio-perfil.ts`) — então a tabela só existe em bancos criados
    // pela arquitetura nova. Sua presença é a prova, lida antes de abrir, de que o perfil é da geração atual e NUNCA deve ser reiniciado. Aditiva.
    version: 65,
    description: 'perfil_geracao (marca do perfil criado pela arquitetura da base v9 embarcada; impede reinício automático futuro); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS perfil_geracao (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          geracao INTEGER NOT NULL CHECK (geracao >= 2),
          criado_em TEXT NOT NULL
        );
        INSERT OR IGNORE INTO perfil_geracao (id, geracao, criado_em) VALUES (1, 2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      `)
    }
  },
  {
    // Correção pós-auditori: a recusa de um documento deixa de viver só na memória da sessão. Uma linha por tentativa ABERTA de um mesmo
    // conteúdo (identidade = sha256 dos bytes, a mesma do documento físico); importar o mesmo conteúdo depois, ou a pessoa dispensar o aviso, RESOLVE a linha
    // sem apagá-la (histórico auditável). Nada aqui é fato financeiro. Sem senha, sem conteúdo do documento: só nome do arquivo, motivo e datas. Aditiva.
    version: 66,
    description: 'documento_recusado (recusas de importação persistidas até resolução; histórico preservado); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS documento_recusado (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL CHECK (length(documento_fisico_id) = 64),
          nome_arquivo TEXT,
          motivo TEXT NOT NULL CHECK (motivo IN ('senha', 'formato_invalido', 'nao_reconhecido')),
          mensagem TEXT NOT NULL,
          tentativas INTEGER NOT NULL DEFAULT 1 CHECK (tentativas >= 1),
          primeira_tentativa_em TEXT NOT NULL,
          ultima_tentativa_em TEXT NOT NULL,
          resolvido_em TEXT,
          resolucao TEXT CHECK (resolucao IS NULL OR resolucao IN ('importado', 'dispensado')),
          CHECK ((resolvido_em IS NULL) = (resolucao IS NULL))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_documento_recusado_aberto ON documento_recusado(documento_fisico_id) WHERE resolvido_em IS NULL;
      `)
    }
  },
  {
    // Extrato com dia divergente na sobreposição não é mais somado. O que não casou fica guardado aqui, fora dos totais, até a pessoa decidir
    // (incluir as linhas ou manter o que já está). O registro extraído continua sendo a evidência; nada existente é alterado. Aditiva.
    version: 67,
    description: 'extrato_sobreposicao + extrato_sobreposicao_item (linhas retidas de extrato sobreposto até decisão humana); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS extrato_sobreposicao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          documento_fisico_id TEXT NOT NULL REFERENCES documento_fisico(id),
          processamento_id INTEGER NOT NULL REFERENCES documento_processamento(id),
          tipo_proposta TEXT NOT NULL,
          motivo TEXT NOT NULL CHECK (motivo IN ('dia-divergente', 'sem-dia-compativel')),
          data_inicio TEXT NOT NULL,
          data_fim TEXT NOT NULL,
          dias_divergentes_json TEXT NOT NULL CHECK (json_valid(dias_divergentes_json)),
          linhas_retidas INTEGER NOT NULL CHECK (linhas_retidas >= 0),
          criado_em TEXT NOT NULL,
          resolvido_em TEXT,
          resolucao TEXT CHECK (resolucao IS NULL OR resolucao IN ('incluir', 'manter', 'substituida')),
          CHECK ((resolvido_em IS NULL) = (resolucao IS NULL)),
          UNIQUE (processamento_id, tipo_proposta)
        );
        CREATE INDEX IF NOT EXISTS idx_extrato_sobreposicao_aberta ON extrato_sobreposicao(resolvido_em);
        CREATE INDEX IF NOT EXISTS idx_extrato_sobreposicao_documento ON extrato_sobreposicao(documento_fisico_id, tipo_proposta);
        CREATE TABLE IF NOT EXISTS extrato_sobreposicao_item (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sobreposicao_id INTEGER NOT NULL REFERENCES extrato_sobreposicao(id),
          registro_extraido_id INTEGER NOT NULL UNIQUE REFERENCES registro_extraido(id),
          tipo_proposta TEXT NOT NULL,
          payload_json TEXT NOT NULL CHECK (json_valid(payload_json))
        );
        CREATE INDEX IF NOT EXISTS idx_extrato_sobreposicao_item ON extrato_sobreposicao_item(sobreposicao_id);
      `)
    }
  },
  {
    // A pessoa viu a divergência entre o que informou na carteira Ativos e a posição XP e decidiu manter. Vale só para estes valores. Aditiva.
    version: 68,
    description: 'ativos_conflito_aceito (divergência Ativos × XP mantida pela pessoa, para os valores vistos); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ativos_conflito_aceito (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          ano_informado INTEGER,
          mes_informado INTEGER,
          titular_informado TEXT,
          ano_evidencia INTEGER NOT NULL,
          mes_evidencia INTEGER NOT NULL,
          titular_evidencia TEXT NOT NULL,
          aceito_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Natureza de um boleto sem evidência do emissor, decidida pela pessoa. A classificação gravada nunca é reescrita: a decisão é lida por cima dela e desfazer
    // devolve exatamente o estado anterior. Cada decisão fica como uma linha (histórico). Aditiva.
    version: 69,
    description: 'pagamento_natureza_decisao (natureza de boleto decidida pela pessoa, reversível e auditável); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pagamento_natureza_decisao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          pagamento_id INTEGER NOT NULL REFERENCES entidade_definitiva(id),
          credito_id INTEGER REFERENCES entidade_definitiva(id),
          natureza TEXT NOT NULL CHECK (natureza IN ('cartao', 'despesa', 'repasse')),
          estado TEXT NOT NULL CHECK (estado IN ('ativa', 'desfeita')),
          decidido_em TEXT NOT NULL,
          desfeito_em TEXT,
          CHECK ((estado = 'desfeita') = (desfeito_em IS NOT NULL)),
          CHECK ((natureza = 'repasse') = (credito_id IS NOT NULL))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_pagamento_natureza_ativa ON pagamento_natureza_decisao(pagamento_id) WHERE estado = 'ativa';
        CREATE UNIQUE INDEX IF NOT EXISTS ux_pagamento_natureza_credito_ativo ON pagamento_natureza_decisao(credito_id) WHERE estado = 'ativa' AND credito_id IS NOT NULL;
      `)
    }
  },
  {
    // Mês informado pela pessoa para uma fatura Itaú cujo próprio documento não prova o vencimento. Aditiva.
    version: 70,
    description: 'itau_mes_informado (mês de fatura Itaú sem vencimento, informado pela pessoa); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS itau_mes_informado (
          documento_fisico_id TEXT PRIMARY KEY REFERENCES documento_fisico(id),
          ano INTEGER NOT NULL CHECK (ano BETWEEN 2000 AND 2100),
          mes INTEGER NOT NULL CHECK (mes BETWEEN 1 AND 12),
          informado_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Qual versão de um documento repetido vale. Nada é apagado; revogar devolve a pergunta. Aditiva.
    version: 71,
    description: 'versao_documento_decisao (escolha reversível entre versões repetidas de um documento); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS versao_documento_decisao (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tipo TEXT NOT NULL CHECK (tipo IN ('xp', 'ativos', 'btg', 'itau')),
          chave TEXT NOT NULL,
          conjunto_json TEXT NOT NULL CHECK (json_valid(conjunto_json)),
          documento_escolhido_id TEXT NOT NULL REFERENCES documento_fisico(id),
          estado TEXT NOT NULL CHECK (estado IN ('ativa', 'revogada')),
          decidida_em TEXT NOT NULL,
          revogada_em TEXT,
          CHECK ((estado = 'revogada') = (revogada_em IS NOT NULL))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_versao_documento_ativa ON versao_documento_decisao(tipo, chave) WHERE estado = 'ativa';
      `)
    }
  },
  {
    // Transferência entre contas de titulares DISTINTOS do Aureon identificada pela contraparte (nome do titular de outra conta importada), sem exigir a outra perna.
    // Conjunto DERIVADO, recalculado a cada rodada como as presunções; só o fingerprint da conta da contraparte, nunca nome nem valor. Aditiva e vazia.
    version: 72,
    description: 'transferencia_entre_titulares_identificada: lançamento de extrato cuja contraparte é titular de outra conta importada; só a conta opaca, tabela aditiva e vazia',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS transferencia_entre_titulares_identificada (
          entidade_definitiva_id INTEGER PRIMARY KEY REFERENCES entidade_definitiva(id),
          titular_contraparte_conta_id TEXT NOT NULL CHECK (length(titular_contraparte_conta_id) = 64),
          calculada_em TEXT NOT NULL
        );
      `)
    }
  },
  {
    // Pós-homologação 2027 (S2+S3): marcador de DERIVAÇÃO em andamento. Gravado antes da primeira escrita de uma operação que muda o que os totais enxergam
    // (decisão de vigência, escolha de versão, exclusão, fase derivada da importação) e apagado ao concluir o recálculo. Se o aplicativo cair no meio, o marcador
    // sobrevive e o boot refaz o recálculo antes de qualquer tela. Sem valor, nome nem documento: só origem, etapa e tentativas. Aditiva e vazia.
    version: 73,
    description: 'derivacao_pendente (marcador de recálculo derivado em andamento; retomada no boot); aditiva',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS derivacao_pendente (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          origem TEXT NOT NULL,
          iniciada_em TEXT NOT NULL,
          etapa TEXT NOT NULL DEFAULT 'iniciada',
          tentativas INTEGER NOT NULL DEFAULT 0
        );
      `)
    }
  }
]

/**
 * Recomputa `periodo_ano`/`periodo_mes` de toda linha de `entidade_definitiva`
 * a partir do `payload_json` (via `resolverPeriodoEntidade`), usando o
 * `item_proposto.tipo` de origem — mesma resolução que `confirmarItem`
 * (`repositorio-promocao.ts`) já faz para linhas novas. Idempotente:
 * recalcula sempre a partir da evidência, nunca acumula estado. Exportada
 * para ser testável diretamente (compatibilidade com dados existentes),
 * além de ser chamada pela migration 11 acima.
 */
export function backfillPeriodoEntidadeDefinitiva(db: BetterSqlite3.Database): number {
  const linhas = db
    .prepare(
      `SELECT ed.id as id, ip.tipo as tipo, ed.payload_json as payload_json
       FROM entidade_definitiva ed
       INNER JOIN item_proposto ip ON ip.id = ed.item_proposto_id`
    )
    .all() as { id: number; tipo: string; payload_json: string }[]

  const atualizar = db.prepare('UPDATE entidade_definitiva SET periodo_ano = ?, periodo_mes = ? WHERE id = ?')
  let atualizados = 0
  for (const linha of linhas) {
    const payload = JSON.parse(linha.payload_json) as Record<string, unknown>
    const periodo = resolverPeriodoEntidade(linha.tipo, payload)
    atualizar.run(periodo?.ano ?? null, periodo?.mes ?? null, linha.id)
    atualizados += 1
  }
  return atualizados
}

interface VersionRow {
  version: number
}

/** Maior versão de migration conhecida por este código (alvo do app). */
export const VERSAO_ATUAL_MIGRATIONS = Math.max(...migrations.map((m) => m.version))

/** Aplica TODAS as migrations pendentes, em ordem, dentro de transações. Idempotente. Único ponto de entrada de produção: sem limite de versão. */
export function runMigrations(sqlite: BetterSqlite3.Database): number {
  return aplicarMigrations(sqlite)
}

/**
 * Migração PARCIAL, só para montar bancos "antigos" (ex.: v14) em fixtures de teste. Recusa rodar fora de um processo de
 * teste (vitest ou AUREON_TEST_MODE): uma chamada de produção não consegue deixar o banco parcialmente migrado.
 */
export function runMigrationsParcialSomenteParaTestes(sqlite: BetterSqlite3.Database, ate: number): number {
  if (process.env['VITEST'] === undefined && process.env['AUREON_TEST_MODE'] !== 'true') {
    throw new Error('migração parcial só é permitida em processo de teste')
  }
  return aplicarMigrations(sqlite, ate)
}

const VERSOES_CONHECIDAS = new Set(migrations.map((m) => m.version))

/**
 * Compatibilidade do banco com ESTE código, SOMENTE LEITURA (nenhuma escrita, nem `CREATE TABLE`): lança `ErroSchemaIncompativel` quando o histórico de migrations
 * traz versão futura (> alvo) ou desconhecida (inclusive a que não é inteiro), quando o banco não pode ser lido (erro de leitura NUNCA vale como "banco vazio") ou quando
 * há tabelas mas não o histórico do Aureon. Banco sem nenhuma tabela é um banco novo e passa. Devolve a maior versão aplicada (0 = nova).
 */
export function verificarCompatibilidadeSchema(sqlite: BetterSqlite3.Database): number {
  let tabelas: string[]
  try {
    tabelas = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((t) => t.name)
  } catch {
    throw new ErroSchemaIncompativel('banco-ilegivel')
  }
  if (!tabelas.includes('schema_migrations')) {
    if (tabelas.length === 0) return 0
    throw new ErroSchemaIncompativel('banco-nao-aureon')
  }
  let versoes: unknown[]
  try {
    versoes = (sqlite.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: unknown }>).map((r) => r.version)
  } catch {
    throw new ErroSchemaIncompativel('banco-ilegivel')
  }
  let maxima = 0
  for (const v of versoes) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new ErroSchemaIncompativel('versao-desconhecida')
    if (v > VERSAO_ATUAL_MIGRATIONS) throw new ErroSchemaIncompativel('versao-futura')
    if (!VERSOES_CONHECIDAS.has(v)) throw new ErroSchemaIncompativel('versao-desconhecida')
    maxima = Math.max(maxima, v)
  }
  return maxima
}

function aplicarMigrations(sqlite: BetterSqlite3.Database, ate?: number): number {
  // Defesa em profundidade: o aplicador nunca escreve num banco de versão futura/desconhecida, mesmo que o chamador não tenha inspecionado antes.
  verificarCompatibilidadeSchema(sqlite)
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `)

  const appliedRows = sqlite.prepare('SELECT version FROM schema_migrations').all() as VersionRow[]
  const applied = new Set(appliedRows.map((row) => row.version))
  const insertVersion = sqlite.prepare(
    'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)'
  )

  const ordered = [...migrations].filter((m) => ate === undefined || m.version <= ate).sort((a, b) => a.version - b.version)
  // PRAGMA foreign_keys só pode ser alterada FORA de uma transação — migration v10 recria tabelas
  // referenciadas por FK (regra_categorizacao/mapeamento_categoria_emissor), então desligamos aqui,
  // ao redor de todo o laço (nunca dentro de `sqlite.transaction`), e religamos depois. Nenhuma
  // migration depende de enforcement de FK ocorrendo no meio da própria aplicação.
  const foreignKeysLigadasAntes = (sqlite.pragma('foreign_keys', { simple: true }) as number) === 1
  if (foreignKeysLigadasAntes) sqlite.pragma('foreign_keys = OFF')
  try {
    for (const migration of ordered) {
      if (applied.has(migration.version)) continue
      const applyOne = sqlite.transaction(() => {
        migration.up(sqlite)
        insertVersion.run(migration.version, new Date().toISOString())
      })
      applyOne()
    }
  } finally {
    if (foreignKeysLigadasAntes) sqlite.pragma('foreign_keys = ON')
  }

  const maxRow = sqlite.prepare('SELECT MAX(version) as v FROM schema_migrations').get() as {
    v: number | null
  }
  return maxRow.v ?? 0
}
