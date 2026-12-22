import type { ReactNode } from 'react'
import { ListaConceitos } from '../AjudaConceitos'
import { ConciliacaoPagamentosCartao } from '../pendencias/ConciliacaoPagamentosCartao'
import { CartoesNovosSantander } from '../pendencias/CartoesNovosSantander'
import { Pendencias } from '../pendencias/Pendencias'
import { RevisaoLoteCategorizacao, RevisaoPixSemFinalidade } from '../pendencias/RevisaoLoteCategorizacao'
import { formatarMesAno } from '../format'
import { GavetaLateral } from '../grupo/GavetaLateral'
import { FaturasDespesas } from './FaturasDespesas'
import { useDespesas, type GavetaId } from './DespesasContexto'

const TITULO: Record<GavetaId, { titulo: string; sub?: string }> = {
  pendencias: { titulo: 'Pendências de Despesas', sub: 'As mesmas decisões da Central de pendências, sem sair de Despesas' },
  pagamentos: { titulo: 'Pagamentos de cartão e faturas', sub: 'Para conferir quando quiser · nada aqui altera Entradas, Saídas ou Resultado' },
  lote: { titulo: 'Classificar movimentos em lote', sub: 'Cada grupo reúne só movimentos idênticos · prévia e desfazer' },
  pix: { titulo: 'PIX e TED sem finalidade, por pessoa', sub: 'Não são pendências obrigatórias' },
  cartoes: { titulo: 'Cartões novos na fatura Santander' },
  faturas: { titulo: 'Faturas importadas' },
  ajuda: { titulo: 'O que é movimentação, despesa e investimento?' }
}

/**
 * Gaveta lateral de Despesas: monta os MESMOS componentes das Pendências e das faturas, sem alterar nenhum (casca comum em `grupo/GavetaLateral`).
 * Ao fechar, a faixa, as listas e o resumo releem (a decisão pode ter mudado números).
 */
export function GavetaDespesas() {
  const d = useDespesas()
  const id = d?.gaveta ?? null
  if (!d || !id) return null
  const { titulo, sub } = TITULO[id]
  let corpo: ReactNode
  if (id === 'pendencias') corpo = <Pendencias escopo="despesas" embutida />
  else if (id === 'pagamentos') corpo = <div className="pendencias pend pend--embutida"><ConciliacaoPagamentosCartao /></div>
  else if (id === 'lote') corpo = <div className="pendencias pend pend--embutida"><RevisaoLoteCategorizacao /></div>
  else if (id === 'pix') corpo = <div className="pendencias pend pend--embutida"><RevisaoPixSemFinalidade /></div>
  else if (id === 'cartoes') corpo = <div className="pendencias pend pend--embutida"><CartoesNovosSantander /></div>
  else if (id === 'faturas') corpo = <FaturasDespesas mes={d.mes} onAlterou={d.recarregar} />
  else corpo = <ListaConceitos />
  const subtitulo = id === 'faturas' && d.mes ? `Do mês selecionado · ${formatarMesAno(d.mes)}` : sub
  const rodape =
    id === 'faturas' ? (
      <button type="button" className="botao-link" onClick={() => { d.fecharGaveta(); d.navegar('adicionar-documentos') }}>Ver todas em Documentos →</button>
    ) : id !== 'ajuda' ? (
      <button type="button" className="botao-link" onClick={() => { d.fecharGaveta(); d.navegar('pendencias') }}>Abrir na Central de pendências →</button>
    ) : (
      <span />
    )
  return (
    <GavetaLateral id={id} titulo={titulo} subtitulo={subtitulo} rodape={rodape} dica="Esc fecha · Despesas continua como estava" onFechar={d.fecharGaveta} aoFecharEfeito={d.recarregar}>
      {corpo}
    </GavetaLateral>
  )
}
