import type BetterSqlite3 from 'better-sqlite3'
import { randomBytes } from 'node:crypto'
import {
  ErroBackupCompleto, ErroRestauracao, EXTENSAO_BACKUP, calcularLembrete, criarBackupCompleto, descartarRestauracaoPreparada, lerUltimoBackup,
  prepararRestauracao, resumirDados, type CodigoErroBackupCompleto, type CodigoErroRestauracao, type RestauracaoPreparada
} from '../persistence/backup-completo.js'
import { aplicarRestauracao, type SegredosExternos } from '../persistence/restauracao-backup.js'
import type { CofreSegredos } from '../secrets/chave-identidade-conta.js'
import { TAMANHO_MINIMO_SENHA, type OpcoesContainer } from '../secrets/conteiner-backup.js'
import type {
  CriarBackupInput, ConfirmarRestauracaoInput, EstadoBackupIpc, PrepararRestauracaoInput, ResultadoConfirmarRestauracaoIpc, ResultadoCriarBackupIpc, ResultadoPrepararRestauracaoIpc
} from './ipc-contract.js'

/**
 * Orquestração de Backup e Restauração para a tela de Configurações. Sem Electron: diálogos, "app ocupado", fechar o banco e
 * reiniciar chegam por dependências (testável com diálogos falsos). A senha só existe durante a chamada; nada é logado.
 * A restauração só roda ociosa (`ocupado()`: importação ou OCR em andamento) e sempre exige a confirmação explícita do passo 2.
 */
export interface DependenciasBackup extends SegredosExternos {
  obterSqlite(): BetterSqlite3.Database
  diretorioDados: string
  cofre: CofreSegredos
  dialogos: { salvar(nomeSugerido: string): Promise<string | null>; abrir(): Promise<string | null> }
  ocupado(): boolean
  fecharBanco(): Promise<void>
  reiniciar(): void
  agora?: () => Date
  container?: OpcoesContainer
}

const MENSAGENS_CRIAR: Record<string, string> = {
  'senha-curta': `A senha precisa ter pelo menos ${TAMANHO_MINIMO_SENHA} caracteres.`,
  'senhas-diferentes': 'As duas senhas digitadas não são iguais.',
  ocupado: 'Há uma importação, leitura de documentos ou outra operação de backup em andamento. Aguarde terminar e tente novamente.',
  'chave-retencao': 'Não foi possível ler a chave que protege seus documentos neste computador. O backup NÃO foi criado.',
  'chave-conta': 'Não foi possível ler uma chave necessária à recuperação dos seus dados. O backup NÃO foi criado.',
  'segredos-locais': 'Não foi possível ler suas identidades cadastradas. O backup NÃO foi criado.',
  'documento-retido-invalido': 'Um documento guardado está corrompido neste computador. O backup NÃO foi criado.',
  'retencao-inconsistente': 'Os documentos guardados não correspondem ao banco de dados (talvez algo tenha sido importado durante o backup). O backup NÃO foi criado; tente novamente.',
  'destino-existe': 'Já existe um arquivo com esse nome. Escolha outro nome.',
  'destino-invalido': 'Escolha um local fora da pasta de dados do Aureon.',
  espaco: 'Não há espaço suficiente no local escolhido.',
  banco: 'Não foi possível copiar seus dados com segurança. O backup NÃO foi criado.',
  verificacao: 'O arquivo foi gravado, mas não passou na verificação. O backup NÃO foi criado.',
  armazenamento: 'Não foi possível gravar o backup no local escolhido.',
  erro: 'Não foi possível criar o backup.'
}

const MENSAGENS_RESTAURAR: Record<string, string> = {
  ocupado: 'Há uma importação ou leitura de documentos em andamento. Aguarde terminar e tente novamente.',
  'arquivo-ausente': 'Não foi possível abrir o arquivo escolhido.',
  'senha-incorreta': 'Senha incorreta.',
  'arquivo-invalido': 'Este arquivo não é um backup válido do Aureon, ou está corrompido ou incompleto. Seus dados atuais não foram alterados.',
  'versao-nova': 'Este backup foi criado por uma versão mais nova do Aureon. Atualize o aplicativo. Seus dados atuais não foram alterados.',
  'banco-invalido': 'O backup está corrompido. Seus dados atuais não foram alterados.',
  'documento-invalido': 'O backup está corrompido. Seus dados atuais não foram alterados.',
  'chaves-ausentes': 'O backup está incompleto. Seus dados atuais não foram alterados.',
  'backup-incompleto': 'O backup está incompleto: os documentos guardados não correspondem ao banco de dados. Seus dados atuais não foram alterados.',
  espaco: 'Não há espaço suficiente neste computador para restaurar esse backup.',
  armazenamento: 'Não foi possível restaurar. Seus dados anteriores foram preservados.',
  erro: 'Não foi possível restaurar.'
}

const dataParaNome = (d: Date) => d.toISOString().slice(0, 10)

export function criarServicoBackup(deps: DependenciasBackup) {
  let emOperacao = false
  /** Enquanto > 0 o processo principal recusa novas importações (consistência entre snapshot, documentos retidos e chaves). */
  let bloqueiosDeImportacao = 0
  let preparada: { token: string; dados: RestauracaoPreparada } | null = null
  const agora = () => deps.agora?.() ?? new Date()

  function descartarPreparada(): void {
    if (preparada) descartarRestauracaoPreparada(preparada.dados, deps.diretorioDados)
    preparada = null
  }

  return {
    /** Verdadeiro durante a cópia do backup e durante a troca de dados da restauração (não durante a escolha do arquivo). */
    importacaoBloqueada(): boolean {
      return bloqueiosDeImportacao > 0
    },

    /** Verdadeiro enquanto o backup ou a restauração estão em qualquer fase (inclusive escolhendo o arquivo): a atualização de fundo não começa. */
    operacaoEmAndamento(): boolean {
      return emOperacao || bloqueiosDeImportacao > 0
    },

    estado(): EstadoBackupIpc {
      const resumo = resumirDados(deps.obterSqlite())
      const ultimo = lerUltimoBackup(deps.diretorioDados)
      return { ultimoBackupEm: ultimo, lembrete: calcularLembrete(ultimo, resumo.documentos > 0 || resumo.lancamentos > 0, agora()), ocupado: deps.ocupado() }
    },

    async criar(input: CriarBackupInput): Promise<ResultadoCriarBackupIpc> {
      const falha = (codigo: string): ResultadoCriarBackupIpc => ({ ok: false, codigo: codigo as Extract<ResultadoCriarBackupIpc, { ok: false }>['codigo'], mensagem: MENSAGENS_CRIAR[codigo] ?? MENSAGENS_CRIAR['erro']! })
      if (typeof input?.senha !== 'string' || typeof input?.confirmacao !== 'string') return falha('erro')
      if ([...input.senha.normalize('NFKC')].length < TAMANHO_MINIMO_SENHA) return falha('senha-curta')
      if (input.senha !== input.confirmacao) return falha('senhas-diferentes')
      if (emOperacao || deps.ocupado()) return falha('ocupado') // importação, OCR ou retenção em curso: o backup nem começa
      emOperacao = true
      let bloqueou = false
      try {
        const destino = await deps.dialogos.salvar(`Aureon-backup-${dataParaNome(agora())}${EXTENSAO_BACKUP}`)
        if (!destino) return { ok: false, codigo: 'cancelado', mensagem: '' }
        // A partir daqui nenhuma importação pode começar; confere de novo, pois algo pode ter iniciado enquanto o usuário escolhia o arquivo.
        bloqueiosDeImportacao += 1
        bloqueou = true
        if (deps.ocupado()) return falha('ocupado')
        const r = await criarBackupCompleto({
          sqlite: deps.obterSqlite(), diretorioDados: deps.diretorioDados, destino, senha: input.senha, cofre: deps.cofre,
          caminhoIdentidadesProprias: deps.caminhoIdentidadesProprias, caminhoContrapartes: deps.caminhoContrapartes, agora: deps.agora, container: deps.container
        })
        return { ok: true, arquivo: r.caminho, tamanhoBytes: r.tamanhoBytes, criadoEm: r.criadoEm, documentos: r.resumo.documentos, documentosRetidos: r.resumo.documentosRetidos }
      } catch (e) {
        return falha(e instanceof ErroBackupCompleto ? (e.codigo as CodigoErroBackupCompleto) : 'erro')
      } finally {
        if (bloqueou) bloqueiosDeImportacao -= 1
        emOperacao = false
      }
    },

    async prepararRestauracao(input: PrepararRestauracaoInput): Promise<ResultadoPrepararRestauracaoIpc> {
      const falha = (codigo: string): ResultadoPrepararRestauracaoIpc => ({ ok: false, codigo: codigo as Extract<ResultadoPrepararRestauracaoIpc, { ok: false }>['codigo'], mensagem: MENSAGENS_RESTAURAR[codigo] ?? MENSAGENS_RESTAURAR['erro']! })
      if (typeof input?.senha !== 'string' || input.senha === '') return falha('senha-incorreta')
      if (deps.ocupado() || emOperacao) return falha('ocupado')
      emOperacao = true
      try {
        descartarPreparada()
        const arquivo = await deps.dialogos.abrir()
        if (!arquivo) return { ok: false, codigo: 'cancelado', mensagem: '' }
        const dados = await prepararRestauracao({ arquivo, senha: input.senha, diretorioDados: deps.diretorioDados })
        const token = randomBytes(16).toString('hex')
        preparada = { token, dados }
        const m = dados.manifesto
        return { ok: true, token, backup: { criadoEm: m.criadoEm, ...m.resumo }, atual: resumirDados(deps.obterSqlite()) }
      } catch (e) {
        return falha(e instanceof ErroRestauracao ? (e.codigo as CodigoErroRestauracao) : 'erro')
      } finally {
        emOperacao = false
      }
    },

    async confirmarRestauracao(input: ConfirmarRestauracaoInput): Promise<ResultadoConfirmarRestauracaoIpc> {
      const falha = (codigo: string): ResultadoConfirmarRestauracaoIpc => ({ ok: false, codigo: codigo as Extract<ResultadoConfirmarRestauracaoIpc, { ok: false }>['codigo'], mensagem: MENSAGENS_RESTAURAR[codigo] ?? MENSAGENS_RESTAURAR['erro']! })
      if (!preparada || typeof input?.token !== 'string' || input.token !== preparada.token) return falha('erro')
      if (deps.ocupado() || emOperacao) return falha('ocupado')
      emOperacao = true
      const atual = preparada
      let bancoFechado = false
      bloqueiosDeImportacao += 1
      try {
        await deps.fecharBanco()
        bancoFechado = true
        await aplicarRestauracao({
          preparada: atual.dados, diretorioDados: deps.diretorioDados, cofre: deps.cofre,
          caminhoIdentidadesProprias: deps.caminhoIdentidadesProprias, caminhoContrapartes: deps.caminhoContrapartes, agora: deps.agora
        })
        preparada = null
        deps.reiniciar()
        return { ok: true }
      } catch (e) {
        // O estado anterior foi revertido. Com o banco fechado o app precisa reiniciar para voltar a funcionar.
        if (bancoFechado) deps.reiniciar()
        return falha(e instanceof ErroRestauracao ? (e.codigo as CodigoErroRestauracao) : 'erro')
      } finally {
        bloqueiosDeImportacao -= 1
        emOperacao = false
      }
    },

    cancelarRestauracao(): void {
      descartarPreparada()
    }
  }
}

export type ServicoBackup = ReturnType<typeof criarServicoBackup>
