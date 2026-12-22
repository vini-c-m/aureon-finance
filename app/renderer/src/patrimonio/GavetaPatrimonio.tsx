import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { DocumentoSemCompetenciaIpc, PendenciasQualificacaoRendaIpc } from '../../../application/ipc-contract'
import { GavetaLateral } from '../grupo/GavetaLateral'
import { Pendencias } from '../pendencias/Pendencias'
import { RevisaoFluxosContaBtg } from '../pendencias/RevisaoFluxosContaBtg'
import { RendaPendenteQualificacao } from '../pendencias/RendaPendenteQualificacao'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'
import { FilaAtivosSemClassificacao } from './FilaAtivosSemClassificacao'
import { CompetenciaPendente } from './PatrimonioInformado'
import { CompetenciasDeclaradas } from './CompetenciasDeclaradas'
import { VinculoTitularidade } from './VinculoTitularidade'
import { Carteiras } from './Carteiras'
import { useCarteiras } from './useCarteiras'
import { usePatrimonio, type GavetaPatrimonioId } from './PatrimonioContexto'

const TITULO: Record<GavetaPatrimonioId, { titulo: string; sub?: string }> = {
  pendencias: { titulo: 'Pendências de Patrimônio', sub: 'As mesmas decisões da Central de pendências, sem sair de Patrimônio' },
  competencia: { titulo: 'Mês não informado', sub: 'Até você informar, as posições do documento não entram em nenhuma data-base' },
  semclass: { titulo: 'Ativos sem classificação', sub: 'Para conferir quando quiser · o valor aparece como "Sem classificação identificada", nunca estimado' },
  btg: { titulo: 'Movimentos da Conta BTG', sub: 'Para conferir · só o que os documentos não provam' },
  jcp: { titulo: 'Proventos a qualificar', sub: 'Para conferir · o crédito só fica fora de Meus Proventos até você decidir' },
  fontes: { titulo: 'Fontes e documentos', sub: 'Mês e titular de cada documento · o mês nunca é deduzido do nome do arquivo' },
  carteiras: { titulo: 'Minhas carteiras', sub: 'Agrupamentos seus · não são titulares e não mudam valores' },
  ajuda: { titulo: 'O que cada leitura mede' }
}

function CompetenciaNaGaveta({ onAlterado }: { onAlterado: () => void }) {
  const [docs, setDocs] = useState<DocumentoSemCompetenciaIpc[] | 'erro' | null>(null)
  const ler = useCallback(() => {
    Promise.resolve()
      .then(() => window.aureon.patrimonio.documentosComCompetenciaPendente())
      .then((d) => setDocs(d ?? []))
      // Falha de leitura nunca vira "nenhum documento sem mês".
      .catch(() => setDocs('erro'))
  }, [])
  useEffect(() => ler(), [ler])
  if (docs === null) return <p className="modulo__nota">Carregando…</p>
  if (docs === 'erro') {
    return (
      <p role="alert" className="modulo__nota" data-testid="gaveta-competencia-erro">
        Não foi possível verificar os documentos sem mês informado. <button type="button" onClick={() => { setDocs(null); ler() }}>Tentar novamente</button>
      </p>
    )
  }
  if (docs.length === 0) return <p className="modulo__nota" data-testid="gaveta-competencia-vazia">Nenhum documento sem mês informado.</p>
  return <CompetenciaPendente documentos={docs} onDeclarado={() => { ler(); avisarPendenciasMudaram(); onAlterado() }} />
}

function QualificacaoNaGaveta() {
  const [dados, setDados] = useState<PendenciasQualificacaoRendaIpc | 'erro' | null>(null)
  const ler = useCallback(async () => {
    try {
      setDados(await window.aureon.rendasRecebidas.pendenciasQualificacao())
    } catch {
      setDados('erro')
    }
  }, [])
  useEffect(() => { void ler() }, [ler])
  if (dados === null) return <p className="modulo__nota">Carregando…</p>
  if (dados === 'erro') return <p className="alerta alerta--erro" role="alert">Não foi possível ler os proventos a qualificar. Isso não significa que não haja nenhum.</p>
  return <RendaPendenteQualificacao dados={dados} onAtualizar={async () => { await ler(); avisarPendenciasMudaram() }} />
}

function CarteirasNaGaveta() {
  const c = useCarteiras()
  return <Carteiras lista={c.lista} erro={c.erro} onAlterado={c.recarregar} />
}

function Conceitos() {
  return (
    <dl className="ajuda-conceitos__lista" data-testid="patrimonio-conceitos">
      <dt>Patrimônio informado</dt>
      <dd>O total que a fonte "Ativos" informa. XP, BTG e bens declarados ficam separados e nunca são somados a ele.</dd>
      <dt>Soma das posições</dt>
      <dd>A soma da lista da Carteira. Mistura fontes com datas e coberturas diferentes: não é patrimônio consolidado.</dd>
      <dt>Evolução</dt>
      <dd>Variação do saldo de cada fonte entre meses. Inclui aportes, resgates e proventos: não é rentabilidade.</dd>
      <dt>Rentabilidade</dt>
      <dd>Retorno publicado pela fonte e ganho desde o custo. Não é a variação do saldo.</dd>
      <dt>Proventos</dt>
      <dd>Contados pelo dia do crédito em conta. "A receber" não tem data e não entra em nenhum mês.</dd>
      <dt>Resultado realizado</dt>
      <dd>Ganho ou perda de operações encerradas, pela data em que foram encerradas. Não é provento nem rentabilidade.</dd>
    </dl>
  )
}

/** Gaveta lateral de Patrimônio: monta os MESMOS componentes de Pendências e de Patrimônio, sem alterar nenhum. Ao fechar, as telas releem. */
export function GavetaPatrimonio() {
  const p = usePatrimonio()
  const id = p?.gaveta ?? null
  if (!p || !id) return null
  const { titulo, sub } = TITULO[id]
  let corpo: ReactNode
  if (id === 'pendencias') corpo = <Pendencias escopo="patrimonio" embutida />
  else if (id === 'competencia') corpo = <div className="pendencias pend pend--embutida"><CompetenciaNaGaveta onAlterado={p.recarregar} /></div>
  else if (id === 'semclass') corpo = <div className="pendencias pend pend--embutida"><FilaAtivosSemClassificacao /></div>
  else if (id === 'btg') corpo = <div className="pendencias pend pend--embutida"><RevisaoFluxosContaBtg /></div>
  else if (id === 'jcp') corpo = <div className="pendencias pend pend--embutida"><QualificacaoNaGaveta /></div>
  else if (id === 'fontes')
    corpo = (
      <>
        <CompetenciasDeclaradas recarga={p.versao} onAlterado={() => { avisarPendenciasMudaram(); p.recarregar() }} />
        <VinculoTitularidade recarga={p.versao} onAlterado={p.recarregar} />
      </>
    )
  else if (id === 'carteiras') corpo = <CarteirasNaGaveta />
  else corpo = <Conceitos />
  const rodape =
    id === 'fontes' ? (
      <button type="button" className="botao-link" onClick={() => { p.fecharGaveta(); p.navegar('adicionar-documentos') }}>Ver em Documentos →</button>
    ) : id === 'ajuda' || id === 'carteiras' ? (
      <span />
    ) : (
      <button type="button" className="botao-link" onClick={() => { p.fecharGaveta(); p.navegar('pendencias') }}>Abrir na Central de pendências →</button>
    )
  return (
    <GavetaLateral id={id} titulo={titulo} subtitulo={sub} rodape={rodape} dica="Esc fecha · Patrimônio continua como estava" onFechar={p.fecharGaveta} aoFecharEfeito={p.recarregar}>
      {corpo}
    </GavetaLateral>
  )
}
