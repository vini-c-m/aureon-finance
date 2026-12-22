import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { PeriodoIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { GavetaPatrimonio } from './GavetaPatrimonio'
import { EVENTO_PENDENCIAS_MUDARAM } from '../home/useDecisoesPendentes'

/**
 * Estado compartilhado do grupo Patrimônio (abas Visão geral, Carteira, Rentabilidade, Proventos e resultado). UM mês para as quatro abas; cada leitura diz o que
 * esse mês significa (data-base, recebimento ou realização) e nunca é recalculada aqui. Também guarda o titular do recorte, a categoria fixada na Composição, o ponto de retorno à
 * Visão geral, o pedido de filtro para a Carteira e a gaveta lateral. Sem provedor (testes de componente isolados) cada tela mantém o estado que sempre teve.
 */
export type GavetaPatrimonioId = 'pendencias' | 'competencia' | 'semclass' | 'btg' | 'jcp' | 'fontes' | 'carteiras' | 'ajuda'

export interface RetornoVisaoGeral {
  categoria: string | null
  rolagem: number
}

/** Filtros pedidos por outra aba ao abrir a Carteira (ex.: "Ver as N na Carteira" da Composição). Consumido uma vez. */
export interface PedidoCarteira {
  categoria: string | null
  fonte: 'Ativos' | null
}

export interface PatrimonioContextoValor {
  /** Calendário do grupo: união dos meses de data-base, de recebimento e de realização (só calendário, nenhum número). */
  meses: PeriodoIpc[]
  /** Meses com data-base patrimonial declarada (subconjunto de `meses`). */
  mesesDataBase: PeriodoIpc[]
  mesesLidos: boolean
  mes: PeriodoIpc | null
  setMes: (atualizador: PeriodoIpc | null | ((atual: PeriodoIpc | null) => PeriodoIpc | null)) => void
  titular: string | null
  setTitular: (titular: string | null) => void
  categoriaFixada: string | null
  setCategoriaFixada: (categoria: string | null) => void
  retorno: RetornoVisaoGeral | null
  setRetorno: (retorno: RetornoVisaoGeral | null) => void
  pedidoCarteira: PedidoCarteira | null
  pedirCarteira: (pedido: PedidoCarteira | null) => void
  gaveta: GavetaPatrimonioId | null
  abrirGaveta: (id: GavetaPatrimonioId) => void
  fecharGaveta: () => void
  versao: number
  recarregar: () => void
  navegar: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void
}

const Contexto = createContext<PatrimonioContextoValor | null>(null)

export function usePatrimonio(): PatrimonioContextoValor | null {
  return useContext(Contexto)
}

const chave = (p: PeriodoIpc) => p.ano * 12 + p.mes

export function PatrimonioProvider({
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
  setMes: PatrimonioContextoValor['setMes']
  navegar: PatrimonioContextoValor['navegar']
  children: ReactNode
}) {
  const [meses, setMeses] = useState<PeriodoIpc[]>([])
  const [mesesDataBase, setMesesDataBase] = useState<PeriodoIpc[]>([])
  const [mesesLidos, setMesesLidos] = useState(false)
  const [titular, setTitular] = useState<string | null>(null)
  const [categoriaFixada, setCategoriaFixada] = useState<string | null>(null)
  const [retorno, setRetorno] = useState<RetornoVisaoGeral | null>(null)
  const [pedidoCarteira, pedirCarteira] = useState<PedidoCarteira | null>(null)
  const [gaveta, setGaveta] = useState<GavetaPatrimonioId | null>(null)
  const [versao, setVersao] = useState(0)
  const recarregar = useCallback(() => setVersao((n) => n + 1), [])

  // Uma decisão confirmada (provento qualificado, ativo classificado, mês declarado...) muda leituras do grupo. Elas relêem NA HORA, com a gaveta aberta e sem troca de aba.
  useEffect(() => {
    if (!ativo) return
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, recarregar)
    return () => window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, recarregar)
  }, [ativo, recarregar])

  // Saiu de Patrimônio: nada "gruda" na próxima visita.
  useEffect(() => {
    if (ativo) return
    setCategoriaFixada(null)
    setRetorno(null)
    pedirCarteira(null)
    setGaveta(null)
    setTitular(null)
  }, [ativo])

  useEffect(() => {
    if (!ativo) return
    let cancelado = false
    const ler = async <T,>(f: () => Promise<T>): Promise<T | null> => {
      try {
        return await f()
      } catch {
        return null
      }
    }
    void (async () => {
      const api = window.aureon
      const [dataBase, rendas, resultado] = await Promise.all([
        typeof api?.patrimonio?.mesesDisponiveis === 'function' ? ler(() => api.patrimonio.mesesDisponiveis()) : Promise.resolve(null),
        typeof api?.rendasRecebidas?.periodosDisponiveis === 'function' ? ler(() => api.rendasRecebidas.periodosDisponiveis()) : Promise.resolve(null),
        typeof api?.resultadoRealizado?.periodosDisponiveis === 'function' ? ler(() => api.resultadoRealizado.periodosDisponiveis()) : Promise.resolve(null)
      ])
      if (cancelado) return
      const db = [...(dataBase ?? [])].sort((a, b) => chave(a) - chave(b))
      const todos = new Map<number, PeriodoIpc>()
      for (const p of db) todos.set(chave(p), p)
      if (rendas && rendas.estado === 'disponivel') for (const p of rendas.periodos) todos.set(chave(p), p)
      if (resultado && resultado.vigente) for (const p of resultado.periodos) todos.set(chave(p), p)
      const uniao = [...todos.values()].sort((a, b) => chave(a) - chave(b))
      setMesesDataBase(db)
      setMeses(uniao)
      setMesesLidos(true)
      // Só escolhe o mês na primeira vez (ou se o atual sumiu): a data-base mais recente; sem nenhuma, o mês mais recente do calendário.
      setMes((atual) => (atual && uniao.some((m) => chave(m) === chave(atual)) ? atual : (db[db.length - 1] ?? uniao[uniao.length - 1] ?? null)))
    })()
    return () => {
      cancelado = true
    }
  }, [ativo, versao, recarga, setMes])

  const valor = useMemo<PatrimonioContextoValor>(
    () => ({
      meses,
      mesesDataBase,
      mesesLidos,
      mes,
      setMes,
      titular,
      setTitular,
      categoriaFixada,
      setCategoriaFixada,
      retorno,
      setRetorno,
      pedidoCarteira,
      pedirCarteira,
      gaveta,
      abrirGaveta: setGaveta,
      fecharGaveta: () => setGaveta(null),
      versao,
      recarregar,
      navegar
    }),
    [meses, mesesDataBase, mesesLidos, mes, setMes, titular, categoriaFixada, retorno, pedidoCarteira, gaveta, versao, recarregar, navegar]
  )

  return (
    <Contexto.Provider value={valor}>
      {children}
      {ativo && <GavetaPatrimonio />}
    </Contexto.Provider>
  )
}
