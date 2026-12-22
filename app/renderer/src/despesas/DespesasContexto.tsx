import { escolherMesInicialCompleto } from '../financeiro/mes-padrao'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { PeriodoIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { GavetaDespesas } from './GavetaDespesas'
import { EVENTO_PENDENCIAS_MUDARAM } from '../home/useDecisoesPendentes'

/**
 * Estado compartilhado do grupo Despesas (abas "Resumo do mês" e "Movimentações"): UM mês para as duas, a categoria fixada na pizza do Resumo, o ponto de retorno ao Resumo
 * depois de "Ver em Movimentações" e a gaveta lateral (pendências, faturas, lote, PIX). Só apresentação: nenhum número financeiro é calculado aqui.
 * Sem provedor (testes de componente isolados) cada tela mantém o estado que sempre teve.
 */
export type GavetaId = 'pendencias' | 'pagamentos' | 'lote' | 'pix' | 'cartoes' | 'faturas' | 'ajuda'
export type SubAbaMovimentacoes = 'todas' | 'a-classificar' | 'sem-finalidade'

export interface RetornoResumo {
  categoria: string
  rolagem: number
}

export interface DespesasContextoValor {
  meses: PeriodoIpc[]
  mesesLidos: boolean
  /** A leitura dos meses falhou: as telas dizem isso (nunca "sem movimentações"). */
  mesesErro: boolean
  c6MesesIndeterminados: boolean
  mes: PeriodoIpc | null
  setMes: (atualizador: PeriodoIpc | null | ((atual: PeriodoIpc | null) => PeriodoIpc | null)) => void
  categoriaFixada: string | null
  setCategoriaFixada: (categoria: string | null) => void
  retorno: RetornoResumo | null
  setRetorno: (retorno: RetornoResumo | null) => void
  /** Pedido de sub-aba ao abrir Movimentações (consumido uma vez). */
  subPedida: SubAbaMovimentacoes | null
  pedirSub: (sub: SubAbaMovimentacoes | null) => void
  gaveta: GavetaId | null
  abrirGaveta: (id: GavetaId) => void
  fecharGaveta: () => void
  /** Sobe quando algo muda por trás (decisão na gaveta, fatura excluída): faixa, listas e resumo relêem. */
  versao: number
  recarregar: () => void
  navegar: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void
}

const Contexto = createContext<DespesasContextoValor | null>(null)

export function useDespesas(): DespesasContextoValor | null {
  return useContext(Contexto)
}

function chave(p: PeriodoIpc): number {
  return p.ano * 12 + p.mes
}

/**
 *  (decisão de 25/11/2026): abre no ÚLTIMO MÊS COMPLETO (mesma regra da Retrospectiva), examinando até 6 meses a partir do mais recente. Sem nenhum completo, o
 * último com cobertura "Disponível"; sem leitura segura ou sem nenhum, o mais recente.
 */
export async function escolherMesInicial(ordenados: PeriodoIpc[]): Promise<PeriodoIpc | null> {
  const recente = ordenados[ordenados.length - 1] ?? null
  const ler = window.aureon?.financeiro?.resumoMensal
  if (recente === null || typeof ler !== 'function') return recente
  return (await escolherMesInicialCompleto(ordenados, ler))?.periodo ?? recente
}

export function DespesasProvider({
  ativo,
  mes,
  setMes,
  navegar,
  recarga = 0,
  children
}: {
  ativo: boolean
  /** Sobe quando o usuário pede "Atualizar" no aviso global (banco ocupado): os meses do grupo relêem junto com a tela. */
  recarga?: number
  mes: PeriodoIpc | null
  setMes: DespesasContextoValor['setMes']
  navegar: DespesasContextoValor['navegar']
  children: ReactNode
}) {
  const [meses, setMeses] = useState<PeriodoIpc[]>([])
  const [mesesLidos, setMesesLidos] = useState(false)
  const [mesesErro, setMesesErro] = useState(false)
  const [c6MesesIndeterminados, setC6] = useState(false)
  const [categoriaFixada, setCategoriaFixada] = useState<string | null>(null)
  const [retorno, setRetorno] = useState<RetornoResumo | null>(null)
  const [subPedida, pedirSub] = useState<SubAbaMovimentacoes | null>(null)
  const [gaveta, setGaveta] = useState<GavetaId | null>(null)
  const [versao, setVersao] = useState(0)
  const recarregar = useCallback(() => setVersao((n) => n + 1), [])

  // Uma decisão confirmada (na gaveta, na lista ou em outra seção) muda totais e contagens. O grupo relê NA HORA, sem esperar a gaveta fechar nem a troca de aba.
  useEffect(() => {
    if (!ativo) return
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, recarregar)
    return () => window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, recarregar)
  }, [ativo, recarregar])

  // Saiu de Despesas: categoria fixada, retorno, sub-aba pedida e gaveta não "grudam" na próxima visita.
  useEffect(() => {
    if (ativo) return
    setCategoriaFixada(null)
    setRetorno(null)
    pedirSub(null)
    setGaveta(null)
  }, [ativo])

  useEffect(() => {
    if (!ativo || typeof window.aureon?.financeiro?.mesesDisponiveis !== 'function') return
    let cancelado = false
    setMesesErro(false)
    Promise.resolve()
      .then(() => window.aureon.financeiro.mesesDisponiveis())
      .then(({ periodos, c6MesesIndeterminados: c6 }) => {
        if (cancelado) return
        const ordenados = [...periodos].sort((a, b) => chave(a) - chave(b))
        // O mês inicial é o ÚLTIMO mês com cobertura "Disponível" (estado já calculado pelo contrato mensal), não o último com qualquer dado
        // (um mês só com parcelas futuras ou parcial abria a tela num recorte enganoso). Sem nenhum "Disponível", o mais recente, como antes.
        return escolherMesInicial(ordenados).then((inicial) => {
          if (cancelado) return
          setMeses(ordenados)
          setC6(c6)
          setMesesLidos(true)
          // Só escolhe o mês na primeira vez (ou se o atual sumiu): uma releitura nunca move o usuário de mês.
          setMes((atual) => (atual && ordenados.some((m) => chave(m) === chave(atual)) ? atual : inicial))
        })
      })
      .catch(() => {
        if (!cancelado) {
          setMesesErro(true)
          setMesesLidos(true)
        }
      })
    return () => {
      cancelado = true
    }
  }, [ativo, versao, recarga, setMes])

  const valor = useMemo<DespesasContextoValor>(
    () => ({
      meses,
      mesesLidos,
      mesesErro,
      c6MesesIndeterminados,
      mes,
      setMes,
      categoriaFixada,
      setCategoriaFixada,
      retorno,
      setRetorno,
      subPedida,
      pedirSub,
      gaveta,
      abrirGaveta: setGaveta,
      fecharGaveta: () => setGaveta(null),
      versao,
      recarregar,
      navegar
    }),
    [meses, mesesLidos, mesesErro, c6MesesIndeterminados, mes, setMes, categoriaFixada, retorno, subPedida, gaveta, versao, recarregar, navegar]
  )

  return (
    <Contexto.Provider value={valor}>
      {children}
      {ativo && <GavetaDespesas />}
    </Contexto.Provider>
  )
}
