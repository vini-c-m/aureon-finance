import { useState } from 'react'
import type { DocumentoRecusadoIpc, DocumentosRecusadosIpc, MotivoRecusaDocumentoIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition } from '../experiences'
import { situacaoSenhaRecusada, type SituacaoSenhaRecusada } from '../../../application/situacao-senha-recusada'
import { useCredenciaisDosDocumentos } from '../adicionar-documentos/credenciais-estado'
import { tipoDosSlots } from '../adicionar-documentos/PedirSenhaNoCard'

/**
 * Documentos recusados (correção pós-auditori). A recusa fica registrada até o MESMO arquivo ser importado (o aviso some sozinho) ou a pessoa
 * dispensar. Cada motivo tem a sua orientação: senha (cadastrar em Configurações e reenviar), formato inválido (conferir o arquivo e reenviar) e documento não
 * reconhecido (o Aureon não lê este tipo). Dispensar não apaga nada: a recusa fica no histórico.
 *
 * A recusa por senha não presume nada. O rótulo e a orientação vêm de `situacaoSenhaRecusada` (fatos da última tentativa × credenciais ATUAIS do
 * mesmo tipo de documento); na dúvida, texto neutro. A mesma lista (mesmos registros) aparece em Pendências e em Documentos.
 */
export const ROTULO_MOTIVO_RECUSA: Record<MotivoRecusaDocumentoIpc, string> = {
  senha: 'Arquivo protegido por senha',
  formato_invalido: 'Arquivo não pôde ser lido',
  nao_reconhecido: 'Documento não reconhecido'
}

const ORIENTACAO_MOTIVO_RECUSA: Record<Exclude<MotivoRecusaDocumentoIpc, 'senha'>, string> = {
  formato_invalido: 'O tipo de documento é conhecido, mas este arquivo não pôde ser lido ou conferido. Confira se o arquivo está completo (baixe de novo do banco, se preciso) e envie outra vez.',
  nao_reconhecido: 'O Aureon não reconhece este tipo de documento. Confira se é o arquivo certo; se for, ele ainda não é suportado.'
}

const CREDENCIAIS = 'Configurações › Credenciais de documentos protegidos'
/** Só vale para o arquivo ainda disponível na sessão; a frase diz a condição em vez de presumi-la. */
const TENTA_SOZINHO = ' Se o arquivo foi enviado desde que o aplicativo foi aberto, salvar a senha já faz o Aureon tentar de novo sozinho.'

const ROTULO_SITUACAO_SENHA: Record<SituacaoSenhaRecusada, string> = {
  'nenhuma-cadastrada': 'Nenhuma senha cadastrada para este tipo de documento',
  'cadastrada-nao-testada': 'Senha cadastrada, ainda não testada neste arquivo',
  'cadastrada-nao-abriu': 'A senha cadastrada não abriu este arquivo',
  ilegivel: 'A senha guardada não pôde ser lida neste computador',
  indeterminada: ROTULO_MOTIVO_RECUSA.senha
}

function orientacaoDaSenha(situacao: SituacaoSenhaRecusada, d: DocumentoRecusadoIpc): string {
  const tipo = tipoDosSlots(d.senha?.slots)
  switch (situacao) {
    case 'nenhuma-cadastrada':
      return `Este arquivo é protegido por senha e não há senha cadastrada para ${tipo}.${d.senha?.digitada ? ' A senha digitada na última tentativa não o abriu.' : ''} Envie o mesmo arquivo de novo para informar a senha no card, ou cadastre-a antes em ${CREDENCIAIS}.${TENTA_SOZINHO}`
    case 'cadastrada-nao-testada':
      return `Há uma senha cadastrada para ${tipo} que ainda não foi testada neste arquivo; só ao abrir se sabe se ela serve. Envie o mesmo arquivo de novo.`
    case 'cadastrada-nao-abriu':
      return `Na última tentativa, a senha cadastrada para ${tipo} não abriu este arquivo.${d.senha?.digitada ? ' A senha digitada também não.' : ''} Envie o mesmo arquivo de novo e informe a senha dele no card; ou, se a cadastrada estiver errada, troque-a em ${CREDENCIAIS}.${TENTA_SOZINHO}`
    case 'ilegivel':
      return `Há uma senha guardada para ${tipo}, mas ela não pôde ser lida neste computador. Cadastre-a de novo em ${CREDENCIAIS} ou envie o mesmo arquivo e informe a senha no card.`
    case 'indeterminada':
      return `Este arquivo é protegido por senha. Envie o mesmo arquivo de novo: o Aureon tenta as senhas que estiverem cadastradas e, se nenhuma o abrir, pede a senha no card. O que está cadastrado aparece em ${CREDENCIAIS}.`
  }
}

/** Atalho para Configurações conforme a situação; `null` = o próximo passo é só reenviar. */
const ATALHO_SENHA: Record<SituacaoSenhaRecusada, { rotulo: string; principal: boolean } | null> = {
  'nenhuma-cadastrada': { rotulo: 'Cadastrar senha', principal: true },
  'cadastrada-nao-testada': null,
  'cadastrada-nao-abriu': { rotulo: 'Trocar a senha cadastrada', principal: false },
  ilegivel: { rotulo: 'Cadastrar a senha de novo', principal: true },
  indeterminada: { rotulo: 'Ver senhas cadastradas', principal: false }
}

const formatarData = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function DocumentosRecusados({ dados, onAtualizar, onNavigate, onEscolherArquivo }: {
  dados: DocumentosRecusadosIpc | undefined
  onAtualizar?: () => void | Promise<void>
  onNavigate?: (id: ExperienceDefinition['id']) => void
  /** Dentro de Documentos: reenviar abre o seletor de arquivos da própria tela, em vez de navegar. */
  onEscolherArquivo?: () => void
}) {
  const [ocupado, setOcupado] = useState<number | null>(null)
  const [erro, setErro] = useState(false)
  const { credenciais } = useCredenciaisDosDocumentos()
  if (dados === undefined) return null
  if (dados.estado === 'erro') {
    return (
      <p className="alerta alerta--erro" role="alert" data-testid="documentos-recusados-erro">
        Não foi possível verificar se há documentos recusados. Isso não significa que não haja.
      </p>
    )
  }
  if (dados.documentos.length === 0) return null

  async function dispensar(d: DocumentoRecusadoIpc) {
    setOcupado(d.id)
    setErro(false)
    try {
      await window.aureon.documentos.dispensarRecusado(d.id)
    } catch {
      setErro(true)
    } finally {
      setOcupado(null)
      await onAtualizar?.()
    }
  }

  const n = dados.documentos.length
  const temSenha = dados.documentos.some((d) => d.motivo === 'senha')
  return (
    <section className="pend-secao" data-testid="documentos-recusados" aria-label="Documentos recusados">
      <header className="pend-secao__cab">
        <h2 data-testid="documentos-recusados-cabecalho">
          {n} {n === 1 ? 'documento recusado precisa' : 'documentos recusados precisam'} de atenção
        </h2>
        <span className="pend-secao__origem">Documentos recusados</span>
      </header>
      <p className="alerta" role="status">
        Nada destes arquivos entrou nos totais. Enquanto eles estiverem aqui, o Aureon não declara nenhum mês como completo. Enviar o mesmo arquivo de novo e ele
        ser importado tira o aviso sozinho; reenviar nunca duplica.
      </p>
      <ul className="pend-decisoes">
        {dados.documentos.map((d) => {
          const situacao = d.motivo === 'senha' ? situacaoSenhaRecusada(d, credenciais) : null
          const atalho = situacao ? ATALHO_SENHA[situacao] : null
          const reenviar = onEscolherArquivo ?? (onNavigate ? () => onNavigate('adicionar-documentos') : undefined)
          return (
          <li className="pend-decisao" key={d.id} data-testid={`documento-recusado-${d.id}`} data-motivo={d.motivo} {...(situacao ? { 'data-situacao-senha': situacao } : {})}>
            <div className="pend-decisao__topo">
              <h3>{d.nomeArquivo ?? 'Documento sem nome'}</h3>
              <p className="pend-decisao__resumo">
                <b data-testid={`documento-recusado-motivo-${d.id}`}>{situacao ? ROTULO_SITUACAO_SENHA[situacao] : ROTULO_MOTIVO_RECUSA[d.motivo]}</b>
                {' · '}
                {d.tentativas === 1 ? `recusado em ${formatarData(d.ultimaTentativaEm)}` : `${d.tentativas} tentativas, a última em ${formatarData(d.ultimaTentativaEm)}`}
              </p>
              <p className="pend-decisao__resumo" data-testid={`documento-recusado-orientacao-${d.id}`}>{d.motivo === 'senha' ? orientacaoDaSenha(situacao!, d) : ORIENTACAO_MOTIVO_RECUSA[d.motivo]}</p>
              <span>
                {atalho && onNavigate && (
                  <button type="button" className={atalho.principal ? 'botao-primario' : 'botao-secundario'} disabled={ocupado !== null} onClick={() => onNavigate('configuracoes')} data-testid={`documento-recusado-senha-${d.id}`}>
                    {atalho.rotulo}
                  </button>
                )}{' '}
                {reenviar && (
                  <button type="button" className={situacao === 'cadastrada-nao-testada' || situacao === 'cadastrada-nao-abriu' ? 'botao-primario' : 'botao-secundario'} disabled={ocupado !== null} onClick={reenviar} data-testid={`documento-recusado-reenviar-${d.id}`}>
                    {onEscolherArquivo ? 'Escolher o arquivo de novo' : 'Enviar de novo'}
                  </button>
                )}{' '}
                <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => void dispensar(d)} data-testid={`documento-recusado-dispensar-${d.id}`}>
                  Dispensar aviso
                </button>
              </span>
            </div>
          </li>
          )
        })}
      </ul>
      {temSenha && <p className="home__nota">As senhas ficam só neste computador, protegidas pelo Windows; o Aureon nunca as mostra.</p>}
      {erro && <p className="alerta alerta--erro" role="alert" data-testid="documentos-recusados-erro-dispensar">Não foi possível dispensar agora. Tente de novo.</p>}
    </section>
  )
}
