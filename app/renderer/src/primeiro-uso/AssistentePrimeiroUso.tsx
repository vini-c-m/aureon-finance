import { useEffect, useState } from 'react'
import type { EstadoBaseConhecimentoIpc, PerfilAnteriorIpc, PrimeiroUsoIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import './primeiro-uso.css'

/**
 * Assistente de primeiro uso. Sem ativação: a base v9 vem no instalador e já está ativa; o primeiro passo mostra
 * isso. O convite para o PIN é um aviso próprio. Depois: senhas de documentos protegidos (opcional), importar e criar um backup. O estado (passo, concluído, dispensado) fica no marcador do perfil, nunca em
 * localStorage. Reabrível em Configurações. Nenhuma regra financeira; só navegação.
 */
type Destino = ExperienceDefinition['id']
const PASSOS = 4

async function lerPrimeiroUso(): Promise<PrimeiroUsoIpc | null> {
  const api = window.aureon?.perfil
  if (typeof api?.primeiroUso !== 'function') return null
  try {
    const r = await api.primeiroUso()
    return r && typeof r === 'object' && 'assistente' in r ? r : null
  } catch {
    return null
  }
}
async function gravar(entrada: Parameters<NonNullable<typeof window.aureon>['perfil']['atualizarPrimeiroUso']>[0]): Promise<PrimeiroUsoIpc | null> {
  try {
    return await window.aureon.perfil.atualizarPrimeiroUso(entrada)
  } catch {
    return null
  }
}

export function AssistentePrimeiroUso({ onNavigate }: { onNavigate: (id: Destino, payload?: NavegacaoPayload) => void }) {
  const [estado, setEstado] = useState<PrimeiroUsoIpc | null>(null)
  const [base, setBase] = useState<EstadoBaseConhecimentoIpc | null | undefined>(undefined)
  useEffect(() => { void lerPrimeiroUso().then(setEstado) }, [])
  useEffect(() => {
    const api = window.aureon?.baseConhecimento
    if (typeof api?.estado !== 'function') { setBase(null); return }
    Promise.resolve(api.estado()).then((e) => setBase(e && typeof e === 'object' && 'situacao' in e ? e : null), () => setBase(null))
  }, [])
  if (!estado || estado.assistente.concluido || estado.assistente.dispensado) return null
  const passo = Math.min(estado.assistente.passo, PASSOS - 1)
  const irPara = async (n: number) => { const r = await gravar({ assistente: { passo: n } }); if (r) setEstado(r) }
  const concluir = async () => { const r = await gravar({ assistente: { concluido: true } }); if (r) setEstado(r) }
  const dispensar = async () => { const r = await gravar({ assistente: { dispensado: true } }); if (r) setEstado(r) }
  const ativa = base?.situacao === 'instalada' || base?.situacao === 'atualizacao-pendente'

  return (
    <section className="assistente" aria-label="Primeiros passos" data-testid="assistente-primeiro-uso" data-passo={passo + 1}>
      <div className="assistente__cab">
        <h2>Primeiros passos</h2>
        <span className="assistente__progresso" data-testid="assistente-progresso">Passo {passo + 1} de {PASSOS}</span>
      </div>
      {passo === 0 && (
        <div data-testid="assistente-passo-base">
          <h3>Classificações do Aureon</h3>
          {base === undefined ? (
            <p>Verificando…</p>
          ) : ativa ? (
            <p data-testid="assistente-base-ativa">Ativas ✓ Seus documentos recebem as categorias automáticas.</p>
          ) : (
            <p data-testid="assistente-base-inativa">Não disponíveis nesta instalação. Você pode usar o Aureon e classificar seus lançamentos manualmente.</p>
          )}
          {/* Quando o passo já está cumprido (classificações ativas), o card diz isso e destaca o "Próximo" — sem mudar o fluxo manual do assistente. */}
          {ativa && <p className="assistente__feito" data-testid="assistente-passo-cumprido">Este passo já está concluído. Siga para o próximo.</p>}
        </div>
      )}
      {passo === 1 && (
        <div data-testid="assistente-passo-senhas">
          <h3>Senhas de documentos protegidos (opcional)</h3>
          <p>Se o seu banco envia extratos ou faturas com senha, cadastre-a uma vez. Ela fica protegida pelo Windows neste computador.</p>
          <button type="button" className="botao-secundario" data-testid="assistente-ir-senhas" onClick={() => onNavigate('configuracoes', { secaoConfiguracoes: 'senhas' })}>Cadastrar senhas</button>
        </div>
      )}
      {passo === 2 && (
        <div data-testid="assistente-passo-importar">
          <h3>Importar seus documentos</h3>
          <p>Arraste extratos, faturas e posições — ou uma pasta inteira. Reenviar o mesmo arquivo não duplica nada.</p>
          <button type="button" className="botao-secundario" data-testid="assistente-ir-importar" onClick={() => onNavigate('adicionar-documentos')}>Adicionar documentos</button>
        </div>
      )}
      {passo === 3 && (
        <div data-testid="assistente-passo-backup">
          <h3>Criar um backup</h3>
          <p>Um arquivo único, protegido por uma senha que só você sabe, para recuperar tudo em outro computador.</p>
          <button type="button" className="botao-secundario" data-testid="assistente-ir-backup" onClick={() => onNavigate('configuracoes', { secaoConfiguracoes: 'backup' })}>Criar backup</button>
        </div>
      )}
      <div className="assistente__acoes">
        {passo > 0 && <button type="button" className="botao-link" data-testid="assistente-voltar" onClick={() => void irPara(passo - 1)}>Voltar</button>}
        {passo < PASSOS - 1 ? (
          <button type="button" className={passo === 0 && ativa ? 'botao-primario' : 'botao-secundario'} data-testid="assistente-proximo" onClick={() => void irPara(passo + 1)}>Próximo</button>
        ) : (
          <button type="button" className="botao-secundario" data-testid="assistente-concluir" onClick={() => void concluir()}>Concluir</button>
        )}
        <button type="button" className="botao-link" data-testid="assistente-dispensar" onClick={() => void dispensar()}>Agora não</button>
      </div>
    </section>
  )
}

/**
 * Configurações: reabrir o assistente, preferência das boas-vindas (padrão: só no primeiro uso) e a lista dos perfis
 * anteriores e backups do "começar do zero" (só nomes; nada é apagado aqui).
 */
export function PreferenciasPrimeiroUso() {
  const [estado, setEstado] = useState<PrimeiroUsoIpc | null>(null)
  const [anteriores, setAnteriores] = useState<PerfilAnteriorIpc[]>([])
  const [mensagem, setMensagem] = useState<string | null>(null)
  useEffect(() => {
    void lerPrimeiroUso().then(setEstado)
    const listar = window.aureon?.perfil?.listarAnteriores
    if (typeof listar === 'function') Promise.resolve(listar()).then((l) => setAnteriores(Array.isArray(l) ? l : []), () => setAnteriores([]))
  }, [])
  if (!estado) return null
  return (
    <div className="config-bloco" data-testid="preferencias-primeiro-uso">
      <h3>Primeiro uso e boas-vindas</h3>
      <label>
        <input type="checkbox" data-testid="preferencia-boas-vindas-sempre" checked={estado.boasVindasSempre} onChange={async (e) => { const r = await gravar({ boasVindasSempre: e.target.checked }); if (r) setEstado(r) }} />{' '}
        Mostrar a tela de boas-vindas toda vez que abrir o Aureon
      </label>
      <p className="nota">Sem esta opção, as boas-vindas aparecem só no primeiro uso. A tela do PIN aparece sempre que houver um PIN configurado.</p>
      <button type="button" className="botao-secundario" data-testid="reabrir-assistente" onClick={async () => { const r = await gravar({ assistente: { concluido: false, dispensado: false, passo: 0 } }); if (r) { setEstado(r); setMensagem('O assistente aparece de novo no Início.') } }}>
        Reabrir os primeiros passos
      </button>
      {mensagem && <p className="alerta alerta--ok" role="status">{mensagem}</p>}
      {anteriores.length > 0 && (
        <details className="config-detalhe" data-testid="perfis-anteriores">
          <summary>Dados guardados de perfis anteriores ({anteriores.length})</summary>
          <p className="nota">Ficam na pasta de dados do Aureon (os guardados ao reinstalar ficam ao lado dela). Nada aqui é apagado automaticamente.</p>
          <ul>
            {anteriores.map((a) => (
              <li key={`${a.tipo}:${a.nome}`} data-testid="perfil-anterior-item">
                {a.tipo === 'perfil-reinstalacao' ? 'Perfil guardado ao reinstalar' : a.tipo === 'perfil-anterior' ? 'Perfil guardado' : a.tipo === 'backup-reinicio' ? 'Cópia de segurança conferida' : 'Cópia incompleta (não use para restaurar)'} — {a.nome}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
