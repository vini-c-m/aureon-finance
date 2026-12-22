import { useEffect, useState } from 'react'
import type {
  EstadoReferenciaClassificacaoIpc,
  MotivoComplementoInvalidoIpc,
  MotivoEntradaIgnoradaIpc,
  ResultadoAplicarComplementoIpc,
  SelecaoComplementoClassificacaoIpc
} from '../../../application/ipc-contract'

/**
 * Regras de classificação do usuário: escolher o arquivo de regras complementares pela interface, sem copiar nada para pastas internas.
 * O arquivo é conferido ANTES (nada é aplicado ao escolher), o usuário vê o que será usado e o que será ignorado, confirma, e só então as regras
 * entram. Depois, a reavaliação (logo abaixo, com conferência e confirmação) aplica ao que já foi importado. Decisões manuais nunca são alteradas.
 */
const MOTIVO_INVALIDO: Record<MotivoComplementoInvalidoIpc, string> = {
  'arquivo-ilegivel': 'Não foi possível ler este arquivo.',
  'grande-demais': 'Este arquivo é grande demais para ser um arquivo de regras.',
  'nao-e-configuracao': 'Este arquivo não é um arquivo de regras do Aureon.',
  'versao-nao-suportada': 'Este arquivo foi feito para outra versão do Aureon e não pode ser usado aqui.',
  'estrutura-invalida': 'O conteúdo deste arquivo está fora do formato esperado.',
  'sem-conteudo': 'Este arquivo não tem nenhuma regra utilizável.'
}
const MOTIVO_IGNORADA: Record<MotivoEntradaIgnoradaIpc, string> = {
  incompleta: 'incompletas',
  'palavra-curta': 'com palavra de busca curta demais (casariam com lançamentos que não têm relação)',
  repetida: 'repetidas'
}
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

export function ReferenciaClassificacao({ onAplicou }: { onAplicou?: () => void }) {
  const [estado, setEstado] = useState<EstadoReferenciaClassificacaoIpc | null>(null)
  const [selecao, setSelecao] = useState<SelecaoComplementoClassificacaoIpc | null>(null)
  const [resultado, setResultado] = useState<ResultadoAplicarComplementoIpc | null>(null)
  const [confirmou, setConfirmou] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [falha, setFalha] = useState<string | null>(null)

  async function carregarEstado() {
    try {
      setEstado(await window.aureon.referenciaClassificacao.estado())
    } catch {
      setEstado(null)
    }
  }
  useEffect(() => {
    void carregarEstado()
  }, [])

  async function escolher() {
    setOcupado(true)
    setFalha(null)
    setResultado(null)
    setConfirmou(false)
    try {
      const s = await window.aureon.referenciaClassificacao.selecionar()
      if (s.resultado === 'indisponivel') {
        setSelecao(null)
        await carregarEstado()
        return
      }
      setSelecao(s.resultado === 'cancelado' ? null : s)
    } catch {
      setFalha('Não foi possível abrir o arquivo agora. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  async function aplicar() {
    if (selecao?.resultado !== 'valido' || !confirmou) return
    setOcupado(true)
    setFalha(null)
    try {
      const r = await window.aureon.referenciaClassificacao.aplicar({ confirmar: true })
      setResultado(r)
      if (r.resultado === 'aplicado') {
        setSelecao(null)
        setConfirmou(false)
        await carregarEstado()
        onAplicou?.()
      }
    } catch {
      setFalha('Não foi possível aplicar as regras. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }

  const carregada = estado !== null && estado.regrasAtivas + estado.regrasEmRevisao > 0
  // Aplicativo distribuído: as regras aprovadas já vêm com o Aureon; não há importação de arquivo externo (o processo principal também recusa).
  if (estado !== null && !estado.importacaoDisponivel) {
    return (
      <section className="config-bloco" data-testid="referencia-classificacao">
        <h3>Regras de classificação</h3>
        <p className="estado-vazio__texto" data-testid="referencia-aprovadas">
          As regras dizem ao Aureon em qual categoria cada lançamento entra (por exemplo, uma conta de condomínio em Moradia). As regras aprovadas já fazem
          parte do Aureon. Para ajustar, organize as suas categorias aqui em Configurações ou corrija a categoria de um lançamento: o Aureon aprende com a
          sua correção.
        </p>
      </section>
    )
  }
  return (
    <section className="config-bloco" data-testid="referencia-classificacao" data-navegacao-rapida-bloqueada={selecao !== null || confirmou || ocupado}>
      <h3>Regras de classificação</h3>
      <p className="estado-vazio__texto">
        As regras dizem ao Aureon em qual categoria cada lançamento entra (por exemplo, uma conta de condomínio em Moradia). Ferramenta de manutenção
        (somente desenvolvimento): acrescentar um arquivo de regras complementares.
      </p>

      {estado !== null && (
        <p className={carregada ? 'alerta alerta--ok' : 'alerta'} role="status" data-testid="referencia-estado">
          {carregada
            ? `Referência carregada: ${plural(estado.regrasAtivas, 'regra ativa', 'regras ativas')}${estado.regrasEmRevisao > 0 ? ` e ${plural(estado.regrasEmRevisao, 'regra aguardando a sua revisão', 'regras aguardando a sua revisão')}` : ''}.`
            : 'Nenhuma referência carregada ainda. Sem ela o Aureon classifica só o que é seguro por natureza (como impostos); o restante fica para você.'}
          {estado.complementoGuardado !== null && ` Arquivo de regras complementares guardado neste computador (${plural(estado.complementoGuardado.regras, 'regra', 'regras')}).`}
        </p>
      )}

      <button type="button" className="botao-secundario" disabled={ocupado || estado === null} onClick={() => void escolher()} data-testid="referencia-escolher">
        Escolher arquivo de regras
      </button>

      {falha !== null && (
        <p className="alerta alerta--erro" role="alert" data-testid="referencia-falha">
          {falha}
        </p>
      )}

      {selecao?.resultado === 'invalido' && (
        <p className="alerta alerta--erro" role="alert" data-testid="referencia-invalido">
          {MOTIVO_INVALIDO[selecao.motivo]} Nenhuma regra foi alterada e as regras que você já tinha continuam valendo.
        </p>
      )}

      {selecao?.resultado === 'valido' && (
        <div data-testid="referencia-conferencia">
          <ul>
            <li data-testid="referencia-conferencia-regras">Regras que serão usadas: {selecao.resumo.regras}</li>
            <li data-testid="referencia-conferencia-categorias">Categorias novas previstas: {selecao.resumo.extensoesTaxonomia}</li>
            <li data-testid="referencia-conferencia-mapeamentos">Correspondências com a categoria do cartão: {selecao.resumo.mapeamentos}</li>
            <li data-testid="referencia-conferencia-ignoradas">Ignoradas por segurança: {selecao.resumo.ignoradas}</li>
          </ul>
          {selecao.resumo.motivosIgnoradas.length > 0 && (
            <p className="estado-vazio__texto" data-testid="referencia-conferencia-motivos">
              Foram ignoradas {selecao.resumo.motivosIgnoradas.map((m) => `${m.quantidade} ${MOTIVO_IGNORADA[m.motivo]}`).join('; ')}.
            </p>
          )}
          <p className="estado-vazio__texto">
            Nada foi aplicado ainda. As regras que não combinarem com as suas categorias ficam separadas para a sua revisão e não classificam nada sozinhas.
          </p>
          <label>
            <input type="checkbox" checked={confirmou} onChange={(e) => setConfirmou(e.target.checked)} data-testid="referencia-confirmacao" /> Entendi e quero
            usar estas regras.
          </label>
          <button type="button" className="botao-primario" disabled={!confirmou || ocupado} onClick={() => void aplicar()} data-testid="referencia-aplicar">
            Usar estas regras
          </button>
        </div>
      )}

      {resultado?.resultado === 'aplicado' && (
        <div data-testid="referencia-resultado">
          <p className="alerta alerta--ok" role="status">
            Regras carregadas: {plural(resultado.regrasNovas, 'nova', 'novas')}, {plural(resultado.regrasAtualizadas, 'atualizada', 'atualizadas')},{' '}
            {resultado.regrasJaExistentes} já {resultado.regrasJaExistentes === 1 ? 'existia' : 'existiam'} (nada duplicado).
          </p>
          <ul>
            <li data-testid="referencia-resultado-revisao">Aguardando a sua revisão (não aplicadas): {resultado.regrasEmRevisao}</li>
            <li data-testid="referencia-resultado-reavaliar">Lançamentos já importados que podem ser reavaliados agora: {resultado.podemSerReavaliados}</li>
          </ul>
          <p className="estado-vazio__texto">
            {resultado.podemSerReavaliados > 0
              ? 'Para aplicar as regras ao que você já importou, use "Reavaliar classificações já importadas" logo abaixo: você confere o que muda antes de confirmar.'
              : 'Nenhum lançamento já importado muda com estas regras.'}
          </p>
          {!resultado.arquivoGuardado && (
            <p className="alerta alerta--erro" role="alert" data-testid="referencia-nao-guardou">
              As regras foram carregadas, mas não foi possível guardar o arquivo neste computador.
            </p>
          )}
        </div>
      )}
      {resultado?.resultado === 'recusada' && (
        <p className="alerta alerta--erro" role="alert" data-testid="referencia-recusada">
          {resultado.motivo === 'importacao-em-andamento'
            ? 'Há uma importação em andamento. Aguarde terminar e tente de novo. Nada foi alterado.'
            : resultado.motivo === 'indisponivel'
              ? 'Este aplicativo não importa arquivos de regras. Nada foi alterado.'
              : 'Escolha o arquivo de regras de novo. Nada foi alterado.'}
        </p>
      )}
    </section>
  )
}
