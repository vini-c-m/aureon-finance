import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { criarProcessadorComPersistencia, FORMATO_EXIBICAO, type OpcoesPipeline } from './processar-documento.js'
import { identificarAtivosAutomaticamente } from './identificacao-automatica-ativos.js'
import { identificarTitularBtgPelaCapa } from './identificacao-automatica-btg.js'
import { promoverItensElegiveis } from './promover-pendentes.js'
import { reconhecerTransferenciasProprias } from './reconhecer-transferencias-proprias.js'
import { aplicarClassificacoesPatrimoniaisAprovadas } from './classificacoes-patrimoniais-aprovadas.js'
import { atualizarFinalidadeNaoIdentificada } from './reconhecer-finalidade-nao-identificada.js'
import { obterSnapshotVigente, promoverSnapshotVigente } from '../persistence/repositorio-resultado-realizado.js'
import type { ProcessarArquivoResult } from './ipc-contract.js'
import { informarProgresso } from './progresso-importacao.js'
const cederAoLaco = () => new Promise<void>((r) => setImmediate(r))

/**
 * Orquestração completa de upload (extraída de `app/main/index.ts` para ser
 * testável por integração, sem depender de Electron real — "teste de
 * handler não é teste do produto executável", mas a lógica de negócio em si
 * precisa de teste direto, não só E2E).
 *
 * Sequência: persistência da Proposta (`criarProcessadorComPersistencia`) →
 * promoção automática de itens elegíveis (revisada, `promover-pendentes.ts`)
 * → SE o documento for "Operações Finalizadas" (Resultado Realizado,
 * ícita do usuário): promoção
 * automática a snapshot VIGENTE, sem exigir uma segunda ação manual.
 *
 * `promoverSnapshotVigente` é sua PRÓPRIA transação atômica (confirma todos
 * os itens do documento + troca o ponteiro juntos) — nunca
 * depende de `promoverItensElegiveis` ter concluído antes (ela mesma
 * confirma idempotentemente dentro da sua transação). Falha em qualquer uma
 * das duas promoções é NÃO-FATAL para o upload em si (mesmo princípio já
 * aplicado por `promoverItensElegiveis`): o resultado reconhecido do
 * upload é sempre devolvido; o snapshot simplesmente não se torna vigente
 * agora, o vigente anterior (se houver) continua servindo normalmente —
 * nunca uma janela com o ponteiro apontando para dado incompleto, porque a
 * troca só acontece dentro da transação já provada atômica.
 *
 * Nuance arquitetural intencional (auditada, não um defeito): `promoverItensElegiveis` roda ANTES
 * de `promoverSnapshotVigente` e já confirma os `item_proposto` de Operações Finalizadas para
 * `entidade_definitiva` pela via genérica de promoção (format-agnóstica) — independente do
 * documento vir a se tornar vigente. Isso significa que, se a troca de ponteiro falhar depois, as
 * entidades desse documento continuam existindo no banco (consistente com "preservação histórica":
 * um snapshot que nunca virou vigente é tratado como qualquer snapshot não-vigente, nunca apagado).
 * A garantia que realmente importa nunca é violada: o PONTEIRO só reflete um documento cujas
 * entidades estão completamente confirmadas (`promoverSnapshotVigente` reconfirma idempotentemente
 * dentro da própria transação antes de trocar), e a consulta ancorada (`listarOperacoesSnapshotVigente`)
 * nunca expõe um documento que não seja o vigente — mesmo que suas entidades já existam.
 */
export function criarProcessadorComPromocaoAutomatica(db: Kysely<Database>, opcoes: OpcoesPipeline = {}) {
  const processarComPersistencia = criarProcessadorComPersistencia(db, opcoes)

  async function processarEPromoverAutomaticamente(bytes: Uint8Array, nomeArquivoOriginal?: string): Promise<ProcessarArquivoResult> {
    let resultado = await processarComPersistencia(bytes, nomeArquivoOriginal)

    // Referências não contêm fatos a promover. Além de ser
    // desnecessário, executar a promoção global aqui poderia confirmar itens
    // financeiros antigos por efeito colateral do upload desta planilha.
    if (
      resultado.reconhecido &&
      (resultado.modelo === 'referencia-despesas' || resultado.modelo === 'referencia-investimentos')
    ) return resultado

    informarProgresso('interpretacao')
    await cederAoLaco() // A janela atende o que estiver na fila entre as etapas (sempre fora de transação)
    // S3 (pós-homologação 2027): da promoção ao recálculo da finalidade, nenhuma leitura que publique valores enxerga o estado intermediário (barreira de derivação).
    const faseDerivada = async (): Promise<void> => {
    try {
      await promoverItensElegiveis(db)
    } catch (erroPromocao) {
      console.error('[aureon] falha ao promover itens elegíveis automaticamente:', erroPromocao)
      // A falha não pode parecer sucesso: o documento está gravado, mas não entrou nos totais (a UI mostra "importado parcialmente").
      if (resultado.reconhecido) resultado = { ...resultado, promocaoFalhou: true }
    }

    await cederAoLaco()
    // Titular e mês das planilhas "Ativos" quando o conteúdo XP os comprova (nome do arquivo = hipótese, XP = prova). Falha aqui nunca derruba a importação.
    try {
      await identificarAtivosAutomaticamente(db)
    } catch (erroIdentificacao) {
      console.error('[aureon] falha ao identificar titular e mês dos Ativos:', erroIdentificacao instanceof Error ? erroIdentificacao.name : 'erro')
    }

    await cederAoLaco()
    // Classificações patrimoniais já aprovadas por uma pessoa (configuração local): só ativos ainda sem classificação, pelo mesmo caminho da classificação manual com aprendizado.
    // Sem configuração não há nada a aplicar; falha aqui nunca derruba a importação — o ativo só continua na fila.
    try {
      const aprovadas = opcoes.carregarComplementoReferencia?.().classificacoesPatrimoniaisAprovadas ?? []
      if (aprovadas.length > 0) await aplicarClassificacoesPatrimoniaisAprovadas(db, aprovadas)
    } catch (erroAprovadas) {
      console.error('[aureon] falha ao aplicar as classificações patrimoniais aprovadas:', erroAprovadas instanceof Error ? erroAprovadas.name : 'erro')
    }

    await cederAoLaco()
    // Titular de cada conta BTG pela Capa do extrato (rótulo do XP = início do nome da Capa). Precisa da chave da instalação (fingerprints HMAC).
    if (opcoes.chaveIdentidadeConta) {
      try {
        await identificarTitularBtgPelaCapa(db, opcoes.chaveIdentidadeConta)
      } catch (erroTitularBtg) {
        console.error('[aureon] falha ao identificar o titular das contas BTG pela Capa:', erroTitularBtg instanceof Error ? erroTitularBtg.name : 'erro')
      }
    }

    await cederAoLaco()
    // Depois da promoção, reconhece transferências entre contas do mesmo titular por prova documental (sem cadastro de identidade).
    // Sem a chave da instalação não há prova possível; falha aqui nunca derruba a importação — o lançamento só fica sem prova (pendente).
    if (opcoes.chaveIdentidadeConta) {
      try {
        await reconhecerTransferenciasProprias(db, opcoes.chaveIdentidadeConta, opcoes.regimeDeLeitura ? await opcoes.regimeDeLeitura() : {})
      } catch (erroProva) {
        console.error('[aureon] falha ao reconhecer transferências próprias por prova documental:', erroProva instanceof Error ? erroProva.name : 'erro')
      }
    }

    await cederAoLaco()
    // A prova de transferência própria pode ter reclassificado lançamentos depois da promoção: o estado de finalidade é recalculado por último.
    await atualizarFinalidadeNaoIdentificada(db)

    await cederAoLaco()
    if (
      resultado.reconhecido &&
      resultado.modelo === 'multi-capacidade' &&
      resultado.formato === FORMATO_EXIBICAO['operacoes-finalizadas'] &&
      resultado.documentoFisicoId
    ) {
      try {
        const vigenteAtual = await obterSnapshotVigente(db)
        await promoverSnapshotVigente(db, resultado.documentoFisicoId, vigenteAtual?.versao ?? 0)
      } catch (erroSnapshotVigente) {
        console.error('[aureon] falha ao promover snapshot de Operações Finalizadas a vigente automaticamente:', erroSnapshotVigente)
        resultado = { ...resultado, promocaoFalhou: true }
      }
    }
    }
    if (opcoes.dentroDaDerivacao) await opcoes.dentroDaDerivacao('importacao', faseDerivada)
    else await faseDerivada()

    return resultado
  }

  // Um único banco SQLite síncrono atende a janela. Vários IPCs simultâneos
  // faziam parsing, persistência e promoção global competirem no mesmo main
  // process. A fila mantém um arquivo por vez; cada transação existente
  // continua sendo a unidade atômica e uma falha não envenena os seguintes.
  let fila: Promise<void> = Promise.resolve()
  return function enfileirarProcessamento(bytes: Uint8Array, nomeArquivoOriginal?: string): Promise<ProcessarArquivoResult> {
    const tarefa = fila.then(() => processarEPromoverAutomaticamente(bytes, nomeArquivoOriginal))
    fila = tarefa.then(
      () => undefined,
      () => undefined
    )
    return tarefa
  }
}
