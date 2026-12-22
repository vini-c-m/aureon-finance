import type { KeyboardEvent, ReactNode } from 'react'
import type { DocumentoHistoricoIpc, DocumentosRecusadosIpc } from '../../../application/ipc-contract'
import { humanizarFormatoDocumento } from '../format'
import type { DocumentoEmFila } from './importacao-store'

/**
 * Organização da tela Documentos (redesenho 12/2026): abas, situação de cada aba, chip de cada arquivo, recolhimento e filtros do acervo.
 * Só APRESENTAÇÃO sobre dados já lidos pela tela: nenhuma consulta, regra financeira ou contagem de pendência nova.
 */
export type AbaDocumentos = 'importacao' | 'organizados' | 'faturas' | 'recusados' | 'mes'

const TRACO = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const
const ABAS: Array<{ id: AbaDocumentos; rotulo: string; icone: ReactNode }> = [
  { id: 'importacao', rotulo: 'Esta importação', icone: <svg {...TRACO}><path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4" /></svg> },
  { id: 'organizados', rotulo: 'Organizados', icone: <svg {...TRACO}><path d="M3 6h7l2 2.5h9V19H3z" /></svg> },
  { id: 'faturas', rotulo: 'Faturas', icone: <svg {...TRACO}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18" /></svg> },
  { id: 'recusados', rotulo: 'Recusados', icone: <svg {...TRACO}><path d="M12 9v4M12 16.5h.01M10.3 3.9 2.5 17.1a1.6 1.6 0 0 0 1.4 2.4h16.2a1.6 1.6 0 0 0 1.4-2.4L13.7 3.9a1.6 1.6 0 0 0-2.8 0Z" /></svg> },
  { id: 'mes', rotulo: 'Mês e titular', icone: <svg {...TRACO}><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M8 3v4M16 3v4" /></svg> }
]

export type SituacaoAba = { texto: string; atencao?: boolean }

export function AbasDocumentos({ aba, situacoes, onAbrir }: { aba: AbaDocumentos; situacoes: Record<AbaDocumentos, SituacaoAba>; onAbrir: (id: AbaDocumentos) => void }) {
  const aoTeclar = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = ABAS.findIndex((a) => a.id === aba)
    const destino = e.key === 'ArrowRight' ? (i + 1) % ABAS.length : e.key === 'ArrowLeft' ? (i - 1 + ABAS.length) % ABAS.length : e.key === 'Home' ? 0 : e.key === 'End' ? ABAS.length - 1 : null
    if (destino === null) return
    e.preventDefault()
    const id = ABAS[destino]!.id
    onAbrir(id)
    e.currentTarget.querySelector<HTMLElement>(`[data-testid="docs-aba-${id}"]`)?.focus()
  }
  return (
    <div className="config-abas docs-abas" role="tablist" aria-label="Seções de Documentos" onKeyDown={aoTeclar}>
      {ABAS.map((a) => (
        <button
          key={a.id} type="button" role="tab" id={`docs-aba-${a.id}`} className="config-aba" aria-selected={aba === a.id} aria-controls={`docs-painel-${a.id}`} tabIndex={aba === a.id ? 0 : -1}
          data-testid={`docs-aba-${a.id}`} onClick={() => onAbrir(a.id)}
        >
          {a.icone}
          <span className="config-aba__nome">{a.rotulo}</span>
          <span className={situacoes[a.id].atencao ? 'config-aba__situacao config-aba__situacao--atencao' : 'config-aba__situacao'}>{situacoes[a.id].texto}</span>
        </button>
      ))}
    </div>
  )
}

/** Terminou bem, íntegro e sem pergunta pendente: nada a decidir neste cartão. Qualquer atenção mantém o cartão completo. */
export function podeRecolher(doc: DocumentoEmFila): boolean {
  if (doc.estado === 'nao_processado') return doc.resolvidoDepois === true
  const r = doc.resultado
  if (doc.estado !== 'concluido' || !r?.reconhecido) return false
  if (r.modelo === 'ocr-assistido' || r.promocaoFalhou === true || ('precisaCompetenciaDeclarada' in r && r.precisaCompetenciaDeclarada === true)) return false
  if (r.integridade && r.integridade.nivel !== 'integral') return false
  if (r.modelo === 'fatura-santander' && (r.reconciliacao !== 'exata' || r.retidaPorPossivelReapresentacao === true)) return false
  return true
}

const n = (q: number, um: string, varios: string) => `${q} ${q === 1 ? um : varios}`

/** O que foi lido com sucesso e não pede nada da pessoa. */
const semNadaADecidir = (doc: DocumentoEmFila): boolean => {
  if (!podeRecolher(doc)) return false
  const r = doc.resultado
  if (r?.senhaNaoGuardada) return false
  if (r?.reconhecido && r.modelo === 'capacidade-unica') {
    if ((r.diasComSaldoDivergente ?? 0) > 0 || (r.movimentacoesAguardandoDecisao ?? 0) > 0) return false
    if (r.movimentacoesPromovidas !== undefined && r.movimentacoesPromovidas + (r.movimentacoesJaNosTotais ?? 0) < r.movimentacoesPreparadas) return false
  }
  return true
}

export function chipDoDocumento(doc: DocumentoEmFila): { situacao: 'ok' | 'atencao' | 'andamento' | 'fila'; rotulo: string } {
  if (doc.estado === 'identificando') return { situacao: 'andamento', rotulo: '● Lendo' }
  if (doc.estado === 'aguardando') return { situacao: 'fila', rotulo: '○ Na fila' }
  if (doc.estado === 'aguardando_ocr') return { situacao: 'atencao', rotulo: '◆ Aguarda você' }
  if (doc.estado === 'nao_processado') {
    if (doc.resolvidoDepois) return { situacao: 'ok', rotulo: '✓ Importado depois' }
    if (!doc.resultado?.reconhecido && doc.resultado?.motivoRecusa === 'senha') return { situacao: 'atencao', rotulo: '◆ Pede senha' }
    return { situacao: 'atencao', rotulo: '! Não importado' }
  }
  if (semNadaADecidir(doc)) return { situacao: 'ok', rotulo: doc.resultado?.reconhecido && doc.resultado.modelo.startsWith('referencia-') ? '✓ Referências' : '✓ Organizado' }
  return { situacao: 'atencao', rotulo: '◆ Conferir' }
}

/** `sucesso` / `recusa` = há detalhes secundários que podem ficar recolhidos; `null` = a linha fica inteira (há algo a ver ou decidir, ou nada a recolher). */
export function recolhimentoDe(doc: DocumentoEmFila, mensagemCredencialAusente: string): 'sucesso' | 'recusa' | null {
  const r = doc.resultado
  if (doc.estado === 'concluido') return semNadaADecidir(doc) && r?.reconhecido && !r.modelo.startsWith('referencia-') ? 'sucesso' : null
  if (doc.estado !== 'nao_processado' || doc.resolvidoDepois || !r || r.reconhecido) return null
  if (r.motivoRecusa === 'senha' || r.planilhaReferenciaHistorica === true || r.mensagem === mensagemCredencialAusente) return null
  return 'recusa'
}

export function situacoesDasAbas({ documentos, loteEmAndamento, historico, erroHistorico, recusados, vigentes }: {
  documentos: readonly DocumentoEmFila[]
  loteEmAndamento: boolean
  historico: DocumentoHistoricoIpc[] | null
  erroHistorico: boolean
  recusados: DocumentosRecusadosIpc | undefined
  vigentes: { porDocumento: ReadonlyMap<string, unknown> | null; carregando: boolean; erro: boolean }
}): Record<AbaDocumentos, SituacaoAba> {
  const finalizados = documentos.filter((d) => d.estado === 'concluido' || d.estado === 'nao_processado').length
  const pedem = documentos.filter((d) => chipDoDocumento(d).situacao === 'atencao').length
  const importacao: SituacaoAba =
    documentos.length === 0 ? { texto: 'Nada nesta sessão' }
    : loteEmAndamento ? { texto: `Organizando · ${finalizados} de ${documentos.length}` }
    : pedem > 0 ? { texto: `${pedem} de ${documentos.length} ${pedem === 1 ? 'pede' : 'pedem'} atenção`, atencao: true }
    : { texto: n(documentos.length, 'arquivo', 'arquivos') }

  // Falha de leitura nunca vira número nem "nenhum": a aba diz que não leu.
  const naoLido = (feminino: boolean): SituacaoAba => (erroHistorico ? { texto: feminino ? 'Não lidas' : 'Não lidos', atencao: true } : { texto: 'Lendo…' })
  const faturas = historico?.filter((d) => d.excluivel === true) ?? null
  const semMes = faturas?.filter((d) => !d.competencia).length ?? 0
  const meses = vigentes.porDocumento?.size ?? 0
  const aguardando = historico?.filter((d) => d.movimentacoesAguardandoDecisao).length ?? 0

  return {
    importacao,
    organizados:
      historico === null ? naoLido(false)
      : erroHistorico ? { texto: 'Última leitura', atencao: true }
      : historico.length === 0 ? { texto: 'Nenhum ainda' }
      : aguardando > 0 ? { texto: `${n(historico.length, 'documento', 'documentos')} · ${aguardando} ${aguardando === 1 ? 'aguarda' : 'aguardam'} decisão`, atencao: true }
      : { texto: n(historico.length, 'documento', 'documentos') },
    faturas:
      faturas === null ? naoLido(true)
      : erroHistorico ? { texto: 'Última leitura', atencao: true }
      : faturas.length === 0 ? { texto: 'Nenhuma ainda' }
      : semMes > 0 ? { texto: `${n(faturas.length, 'fatura', 'faturas')} · ${semMes} sem mês`, atencao: true }
      : { texto: n(faturas.length, 'fatura', 'faturas') },
    recusados:
      recusados === undefined ? { texto: 'Motivos e ações' }
      : recusados.estado === 'erro' ? { texto: 'Não lidos', atencao: true }
      : recusados.documentos.length === 0 ? { texto: 'Nenhum' }
      : { texto: `${recusados.documentos.length} ${recusados.documentos.length === 1 ? 'precisa' : 'precisam'} de atenção`, atencao: true },
    mes:
      vigentes.erro ? { texto: 'Não lido', atencao: true }
      : meses > 0 ? { texto: n(meses, 'mês registrado', 'meses registrados') }
      : { texto: 'O que você declarou' }
  }
}

export interface FiltrosAcervo { busca: string; situacao: 'todos' | 'nos-totais' | 'fora'; tipo: string }
export const FILTROS_ORGANIZADOS_PADRAO: FiltrosAcervo = { busca: '', situacao: 'todos', tipo: 'todos' }

export function filtrarOrganizados(historico: DocumentoHistoricoIpc[], f: FiltrosAcervo): DocumentoHistoricoIpc[] {
  const busca = f.busca.trim().toLocaleLowerCase('pt-BR')
  return historico.filter(
    (d) =>
      (busca === '' || (d.nomeArquivoOriginal ?? '').toLocaleLowerCase('pt-BR').includes(busca)) &&
      (f.situacao === 'todos' || (f.situacao === 'fora' ? Boolean(d.foraDosTotais) : !d.foraDosTotais)) &&
      (f.tipo === 'todos' || humanizarFormatoDocumento(d.formato) === f.tipo)
  )
}

const SITUACOES: Array<[FiltrosAcervo['situacao'], string]> = [['todos', 'Todos'], ['nos-totais', 'Organizados'], ['fora', 'Fora dos totais']]

export function FiltrosOrganizados({ filtros, onMudar, historico, visiveis }: { filtros: FiltrosAcervo; onMudar: (p: Partial<FiltrosAcervo>) => void; historico: DocumentoHistoricoIpc[]; visiveis: number }) {
  const tipos = [...new Set(historico.map((d) => humanizarFormatoDocumento(d.formato)))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const ativos = filtros.busca !== '' || filtros.situacao !== 'todos' || filtros.tipo !== 'todos'
  return (
    <div className="pc-filtros docs-filtros" role="group" aria-label="Filtros dos documentos organizados" data-testid="docs-filtros">
      <div className="pc-filtros__g">
        <label className="pc-filtros__r" htmlFor="docs-f-busca">Buscar</label>
        <input id="docs-f-busca" type="search" placeholder="Nome do arquivo" value={filtros.busca} onChange={(e) => onMudar({ busca: e.target.value })} data-testid="docs-f-busca" />
      </div>
      <div className="pc-filtros__g">
        <span className="pc-filtros__r">Situação</span>
        <div className="pc-seg">
          {SITUACOES.map(([v, r]) => (
            <button key={v} type="button" aria-pressed={filtros.situacao === v} data-testid={`docs-f-situacao-${v}`} onClick={() => onMudar({ situacao: v })}>{r}</button>
          ))}
        </div>
      </div>
      <div className="pc-filtros__g">
        <label className="pc-filtros__r" htmlFor="docs-f-tipo">Tipo</label>
        <select id="docs-f-tipo" value={filtros.tipo} onChange={(e) => onMudar({ tipo: e.target.value })} data-testid="docs-f-tipo">
          <option value="todos">Todos</option>
          {tipos.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>
      {ativos && <button type="button" className="botao-link" data-testid="docs-f-limpar" onClick={() => onMudar({ ...FILTROS_ORGANIZADOS_PADRAO })}>Limpar filtros</button>}
      <span className="pc-filtros__res" aria-live="polite" data-testid="docs-f-resultado">Mostrando {visiveis} de {historico.length}</span>
    </div>
  )
}
