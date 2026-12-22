import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { garantirRegrasDeCartaoDoPacote } from '../../app/application/regras-cartao.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { instalarVersaoBase, reverterBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { aplicarEfeitosDaInstalacaoDaBase } from '../../app/application/base-conhecimento-servico.js'
import { executarReavaliacaoClassificacoes } from '../../app/application/reavaliar-classificacoes.js'
import { hashConteudoBase, montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { REGRAS_CARTAO_SINTETICAS } from './regras-cartao-sinteticas.js'
import { instalarCredenciaisSinteticas } from './documentos-futuros.js'

/**
 * Ambiente descartável para os testes de classificação futura: banco novo, taxonomia/regras de cartão de abertura, uma base de conhecimento SINTÉTICA instalada
 * (regras com nomes inventados) e leitura das classificações gravadas. Nada vem do banco, da configuração ou da planilha do usuário.
 */
export interface LinhaLida {
  id: number
  origem: string
  texto: string
  centavos: number
  categoria: string | null
  subcategoria: string | null
  tipo: string | null
  origemClassificacao: string | null
  chave: string | null
  versao: number
}

export const destinoDe = (l: LinhaLida | undefined | null): string => (l && l.categoria ? `${l.categoria} / ${l.subcategoria}` : l?.tipo ? `(${l.tipo})` : 'PENDENTE')

export class AmbienteFuturo {
  readonly dir: string
  opened!: OpenedDatabase
  private seq = 0
  private anteriorLocalAppData: string | undefined
  private readonly arquivo: string

  constructor(nome = 'futuro') {
    this.dir = mkdtempSync(path.join(tmpdir(), `aureon-${nome}-`))
    this.arquivo = path.join(this.dir, 'aureon.db')
    this.anteriorLocalAppData = instalarCredenciaisSinteticas(this.dir)
  }

  /** Abre o banco como o aplicativo abre (migrations, taxonomia padrão, regras de cartão). Chamar de novo simula "fechar e reabrir". */
  async abrir(): Promise<this> {
    if (this.opened) await closeDatabase(this.opened)
    this.opened = openDatabase(this.arquivo)
    await garantirTaxonomiaPadrao(this.opened.db)
    await garantirRegrasDeCartaoDoPacote(this.opened.db, REGRAS_CARTAO_SINTETICAS)
    return this
  }

  async fechar(): Promise<void> {
    try {
      await closeDatabase(this.opened)
    } catch {
      /* já fechado */
    }
    if (this.anteriorLocalAppData === undefined) delete process.env['LOCALAPPDATA']
    else process.env['LOCALAPPDATA'] = this.anteriorLocalAppData
    try {
      if (existsSync(this.dir)) rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      /* handle do SQLite no Windows; pasta descartável */
    }
  }

  /** Instala uma versão da base sintética (taxonomia + extras como regras aprovadas, compras, mapeamento do emissor). */
  async instalarBase(plano: ReadonlyArray<{ categoria: string; subcategoria: string }>, extra: Partial<FontesBaseConhecimento['despesas']> = {}, versao = 1) {
    const { conteudo, resumo } = montarBaseConhecimento({
      despesas: { planoDeContas: [...plano], tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra },
      patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
    })
    const r = await instalarVersaoBase(this.opened.db, { versao, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
    // Como `instalarBaseDisponivel`: os efeitos da instalação (emissor, taxonomia patrimonial, personalizações) e a reavaliação das classificações automáticas (decisão manual e aprendida nunca são tocadas).
    if (r.resultado !== 'ja-ativa') {
      await aplicarEfeitosDaInstalacaoDaBase(this.opened.db, conteudo)
      await executarReavaliacaoClassificacoes(this.opened.db)
    }
    return r
  }

  /** Volta a base para a versão anterior e reavalia, como `reverterBaseServico`. */
  async reverterBase() {
    const r = await reverterBase(this.opened.db)
    await executarReavaliacaoClassificacoes(this.opened.db)
    return r
  }

  /** Importa um documento pelo mesmo caminho do aplicativo e devolve as linhas NOVAS (já classificadas pelo motor). */
  async importar(bytes: Uint8Array, nome: string): Promise<{ resultado: any; novas: LinhaLida[] }> {
    const antes = this.maxId()
    const resultado = await criarProcessadorComPromocaoAutomatica(this.opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })(bytes, `${++this.seq}-${nome}`)
    return { resultado, novas: this.linhas(antes) }
  }

  maxId(): number {
    return this.opened.sqlite.prepare('SELECT COALESCE(MAX(id), 0) FROM entidade_definitiva').pluck().get() as number
  }

  linhas(desdeId = 0): LinhaLida[] {
    return this.opened.sqlite
      .prepare(
        `SELECT ed.id, ip.tipo origem,
           COALESCE(json_extract(ed.payload_json,'$.descricao'), json_extract(ed.payload_json,'$.descricaoLancamento'), json_extract(ed.payload_json,'$.titulo')) texto,
           ed.valor_principal_centavos centavos, cf.categoria, cf.subcategoria, cf.tipo_economico tipo, cf.origem origemClassificacao, cf.regra_padrao_chave chave, COALESCE(cf.versao, 0) versao
         FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id LEFT JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id
         WHERE ed.tipo = 'transacao' AND ed.excluida_em IS NULL AND ed.id > ? ORDER BY ed.id`
      )
      .all(desdeId) as LinhaLida[]
  }

  linha(id: number): LinhaLida {
    return this.linhas(id - 1).find((l) => l.id === id)!
  }

  /** Correção humana (classificar/corrigir uma movimentação) pelo mesmo caminho da tela; `lembrar` é o padrão do aplicativo. */
  async corrigir(l: LinhaLida, categoria: string, subcategoria: string, opcoes: { soDestaVez?: boolean } = {}): Promise<any> {
    return corrigirClassificacaoIpc(this.opened.db, {
      entidadeDefinitivaId: l.id,
      versaoEsperada: this.linha(l.id).versao,
      categoria: { acao: 'definir', valor: categoria },
      subcategoria: { acao: 'definir', valor: subcategoria },
      ...(opcoes.soDestaVez ? { soDestaVez: true } : {})
    })
  }

  /** Toda classificação gravada (de qualquer origem) pertence à taxonomia efetiva — nunca um nome que deixou de existir. */
  async categoriasForaDaTaxonomia(): Promise<string[]> {
    const { taxonomiaListarIpc } = await import('../../app/application/taxonomia.js')
    const validas = new Set((await taxonomiaListarIpc(this.opened.db)).map((t: any) => `${t.categoria}\u0000${t.subcategoria}`))
    const usadas = this.opened.sqlite.prepare("SELECT DISTINCT cf.categoria c, cf.subcategoria s FROM classificacao_financeira cf JOIN entidade_definitiva ed ON ed.id = cf.entidade_definitiva_id WHERE ed.tipo = 'transacao' AND cf.categoria IS NOT NULL").all() as Array<{ c: string; s: string }>
    return usadas.filter((u) => !validas.has(`${u.c}\u0000${u.s}`)).map((u) => `${u.c} / ${u.s}`)
  }
}
