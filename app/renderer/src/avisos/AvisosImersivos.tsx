import { useRef, type ChangeEvent } from 'react'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { useCredenciaisDosDocumentos } from '../adicionar-documentos/credenciais-estado'
import { descartarAguardandoOcr, dispensarAvisoProtegidos, dispensarAvisoSenhaIncorreta, enfileirarArquivos, useAvisoProtegidos, useAvisoSenhaIncorreta, type DocumentoSenhaIncorreta, useImportacaoEmAndamento, useOcrPendentes, useReprocessando, type DocumentoAguardandoOcr, type DocumentoProtegido } from '../adicionar-documentos/importacao-store'
import { AvisoImersivo, type ControleImersivo } from './AvisoImersivo'
import { ICONE_CADEADO, ICONE_IMAGEM } from './CartaoAviso'

type Navegar = (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void

export type AvisoNaVez =
  | { tipo: 'ocr'; pendentes: readonly DocumentoAguardandoOcr[] }
  | { tipo: 'senha-incorreta'; incorretos: readonly DocumentoSenhaIncorreta[] }
  | { tipo: 'senhas'; protegidos: readonly DocumentoProtegido[] }

/** Qual aviso imersivo está na vez (um só), com a fila parada: o que ainda segura documentos fora da fila (OCR), depois a senha que não abriu, depois os protegidos. */
export function useAvisoImersivo(): AvisoNaVez | null {
  const pendentes = useOcrPendentes()
  const protegidos = useAvisoProtegidos()
  const incorretos = useAvisoSenhaIncorreta()
  const importando = useImportacaoEmAndamento()
  const reprocessando = useReprocessando()
  if (importando || reprocessando) return null
  if (pendentes.length > 0) return { tipo: 'ocr', pendentes }
  if (incorretos.length > 0) return { tipo: 'senha-incorreta', incorretos }
  return protegidos.length > 0 ? { tipo: 'senhas', protegidos } : null
}

export function textoOcr(n: number) {
  const um = n === 1
  return {
    titulo: um ? 'Precisamos de outro documento' : 'Precisamos de outros documentos',
    destaque: `${n} ${um ? 'documento' : 'documentos'}`,
    complemento: um ? 'exige reconhecimento de imagem para ser processado.' : 'exigem reconhecimento de imagem para serem processados.',
    apoio: 'Recomendamos utilizar as versões digitais originais das faturas.'
  }
}

/** Textos do aviso de senha, no singular e no plural; "fatura" só quando TODOS são comprovadamente faturas. */
export function textoProtegidos(itens: readonly DocumentoProtegido[]) {
  const n = itens.length
  const fatura = itens.every((i) => i.fatura)
  const um = n === 1
  return {
    titulo: um ? 'Documento protegido' : 'Documentos protegidos',
    destaque: `${n} ${fatura ? (um ? 'fatura' : 'faturas') : um ? 'documento' : 'documentos'}`,
    complemento: `${um ? 'precisa' : 'precisam'} de senha para ${um ? 'ser' : 'serem'} ${fatura ? (um ? 'importada' : 'importadas') : um ? 'importado' : 'importados'}.`,
    apoio: um ? 'Cadastre a senha agora ou resolva depois em Pendências.' : 'Cadastre as senhas agora ou resolva depois em Pendências.'
  }
}

/**
 * Avisos imersivos: as decisões que a importação deixou. Só apresentação: nenhum botão importa, cadastra ou grava.
 * `habilitado`: interface desbloqueada e montada, sem Tour nem paleta de navegação abertos.
 */
export function AvisosImersivos({ navegar, habilitado }: { navegar: Navegar; habilitado: boolean }) {
  const aviso = useAvisoImersivo()
  if (!habilitado || aviso === null) return null
  if (aviso.tipo === 'ocr') return <Ocr key={`ocr-${aviso.pendentes[0]!.chave}`} pendentes={aviso.pendentes} />
  if (aviso.tipo === 'senha-incorreta') return <SenhaIncorreta key={`incorreta-${aviso.incorretos[0]!.chave}`} incorretos={aviso.incorretos} navegar={navegar} />
  return <Senhas key={`senhas-${aviso.protegidos[0]!.chave}`} protegidos={aviso.protegidos} navegar={navegar} />
}

/**
 * Documentos que exigem leitura por imagem. A tela não inicia OCR. As duas saídas usam o que já existia: tirar da lista da sessão (`descartarAguardandoOcr`) e
 * enviar arquivos pela fila de sempre (`enfileirarArquivos`). Nenhum arquivo do computador é tocado e nada deste documento foi gravado.
 * "Escolher outros documentos" não descarta nada antes: só quando há arquivos escolhidos os documentos LISTADOS saem da fila; cancelar o seletor deixa tudo como estava.
 */
function Ocr({ pendentes }: { pendentes: readonly DocumentoAguardandoOcr[] }) {
  const seletor = useRef<HTMLInputElement>(null)
  const controle = useRef<ControleImersivo | null>(null)
  const mostrados = useRef(pendentes) // o que a pessoa viu ao decidir
  const decidir = () => { mostrados.current = pendentes }
  const removerMostrados = () => { for (const d of mostrados.current) descartarAguardandoOcr(d.chave) }
  const aoEscolher = (e: ChangeEvent<HTMLInputElement>) => {
    const arquivos = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (arquivos.length === 0) return
    controle.current?.fechar(() => {
      enfileirarArquivos(arquivos) // primeiro entram os novos: o aviso de senha nunca aparece no intervalo
      removerMostrados()
    })
  }
  return (
    <AvisoImersivo
      id="ocr"
      icone={ICONE_IMAGEM}
      sobretitulo="Importação pausada"
      {...textoOcr(pendentes.length)}
      controle={controle}
      acoes={[
        { id: 'escolher', rotulo: 'Escolher outros documentos', estilo: 'primario', aoClicar: () => { decidir(); seletor.current?.click() } },
        { id: 'remover', rotulo: 'Remover da fila', estilo: 'contorno', aoClicar: decidir, aoFechar: removerMostrados }
      ]}
    >
      <ul className="imersivo__lista" data-testid="aviso-ocr-lista" aria-label="Documentos que exigem reconhecimento de imagem" tabIndex={0}>
        {pendentes.map((d) => <li key={d.chave}>{d.nomeArquivo}</li>)}
      </ul>
      <p className="imersivo__nota">
        {pendentes.length === 1 ? 'Os arquivos escolhidos substituem este documento na fila.' : 'Os arquivos escolhidos substituem os documentos desta lista na fila.'} Nada é apagado do seu computador e os demais documentos não são afetados.
      </p>
      <input ref={seletor} type="file" multiple hidden tabIndex={-1} aria-hidden="true" data-testid="aviso-ocr-seletor" onChange={aoEscolher} />
    </AvisoImersivo>
  )
}

export function textoSenhaIncorreta(n: number) {
  return {
    titulo: 'Não foi possível abrir',
    destaque: `${n} ${n === 1 ? 'documento' : 'documentos'}`,
    complemento: 'com a senha cadastrada.',
    apoio: 'Cadastre novamente uma senha válida para continuar.'
  }
}

/** A senha salva foi testada e não abriu. "Depois", o X e o Esc só fecham: as pendências continuam e nada é tentado de novo sem outro salvamento. */
function SenhaIncorreta({ incorretos, navegar }: { incorretos: readonly DocumentoSenhaIncorreta[]; navegar: Navegar }) {
  const { slots } = useCredenciaisDosDocumentos()
  // Um C6 fechado não diz se é extrato ou fatura: com um dos dois campos vazio, a senha salva pode estar certa para o outro tipo.
  const faltaOutroCampoC6 = incorretos.some((d) => d.slots.includes('c6Extrato') && d.slots.includes('c6Fatura')) && (slots?.get('c6Extrato') === 'ausente' || slots?.get('c6Fatura') === 'ausente')
  const dispensar = () => dispensarAvisoSenhaIncorreta(incorretos)
  return (
    <AvisoImersivo
      id="senha-incorreta"
      icone={ICONE_CADEADO}
      sobretitulo="Senha incorreta"
      {...textoSenhaIncorreta(incorretos.length)}
      aoEsc="depois"
      aoFecharNoX="depois"
      acoes={[
        { id: 'agora', rotulo: 'Cadastrar novamente', estilo: 'primario', aoClicar: () => navegar('configuracoes', { secaoConfiguracoes: 'senhas' }), aoFechar: dispensar },
        { id: 'depois', rotulo: 'Depois', estilo: 'contorno', aoFechar: dispensar }
      ]}
    >
      <ul className="imersivo__lista" data-testid="aviso-senha-incorreta-lista" aria-label="Documentos que a senha cadastrada não abriu" tabIndex={0}>
        {incorretos.map((d) => <li key={d.chave}>{d.nomeArquivo}</li>)}
      </ul>
      {faltaOutroCampoC6 && (
        <p className="imersivo__nota" data-testid="aviso-senha-incorreta-c6">
          Documento C6 pode ser extrato ou fatura; se for do outro tipo, cadastre a senha no outro campo C6.
        </p>
      )}
    </AvisoImersivo>
  )
}

function Senhas({ protegidos, navegar }: { protegidos: readonly DocumentoProtegido[]; navegar: Navegar }) {
  const dispensar = () => dispensarAvisoProtegidos(protegidos)
  return (
    <AvisoImersivo
      id="protegidos"
      icone={ICONE_CADEADO}
      sobretitulo="Atenção necessária"
      {...textoProtegidos(protegidos)}
      aoEsc="depois" // fechar com Esc ou no X é o mesmo que "Cadastrar depois": nada é descartado
      aoFecharNoX="depois"
      acoes={[
        { id: 'agora', rotulo: 'Cadastrar agora', estilo: 'primario', aoClicar: () => navegar('configuracoes', { secaoConfiguracoes: 'senhas' }), aoFechar: dispensar },
        { id: 'depois', rotulo: 'Cadastrar depois', estilo: 'contorno', aoFechar: dispensar }
      ]}
    />
  )
}
