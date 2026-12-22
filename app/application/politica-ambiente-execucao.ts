/**
 * Contrato de AMBIENTE DE EXECUÇÃO do Aureon: separa, por IDENTIDADE do aplicativo (não por uma variável de ambiente facilmente herdada), o aplicativo INSTALADO (produção)
 * do código de DESENVOLVIMENTO/TESTE. Roda no `main` ANTES de qualquer banco, segredo, referência ou trava de instância — o `main` é o único ponto que todo caminho de
 * inicialização atravessa (`npm run dev`, `electron .`, Playwright, scripts auxiliares, configurações alternativas de teste).
 *
 * Fonte da identidade: `empacotado` (= `app.isPackaged`, decidido pelo Electron a partir do próprio executável: só é verdadeiro no binário instalado/empacotado).
 * Nenhuma variável de ambiente transforma código de desenvolvimento em "produção"; nenhuma variável liberta o banco real para código não empacotado.
 *
 * Contratos:
 *  - APLICATIVO EMPACOTADO sem modo de teste → PRODUÇÃO: nada aqui o bloqueia (perfil financeiro normal; as verificações de identidade e de hash de rollout seguem em `db-path.ts`).
 *  - NÃO EMPACOTADO sem modo de teste (ex.: `npm run dev`, `electron .`) → RECUSADO. O banco financeiro real só é aberto pelo aplicativo instalado.
 *  - MODO DE TESTE (empacotado ou não) → exige ÁREA DESCARTÁVEL EXPLÍCITA: banco, `userData`, `APPDATA` e `LOCALAPPDATA` (onde ficam PIN, credenciais DPAPI e chave da base de
 *    desenvolvimento) dentro de uma área descartável; nunca o perfil instalado nem diretórios de backup; e, quando não empacotado, sem referências privadas do projeto.
 *
 * "Área descartável" = sob o diretório temporário do SO, OU sob uma pasta que contenha o arquivo marcador `.aureon-descartavel` criado de propósito por quem opera (laboratórios de QA
 * fora do temporário). O marcador é visível, revogável e não depende de ambiente. Nem o marcador torna descartável o perfil instalado, os segredos de desenvolvimento ou uma pasta de backups.
 */
import path from 'node:path'

export const NOME_MARCADOR_DESCARTAVEL = '.aureon-descartavel'
export const NOME_APP_PRODUCAO = 'aureon-finance-portfolio'
/** Frases exatas que o OPERADOR precisa fornecer (e que o runner sintético nunca repassa) para liberar corpus privado e OCR em testes. */
export const FRASE_AUTORIZACAO_CORPUS = 'autorizo-corpus-privado-documentos-reais'
export const FRASE_AUTORIZACAO_OCR = 'autorizo-ocr-em-teste'

export type CodigoRecusaAmbiente =
  | 'desenvolvimento-sem-modo-teste'
  | 'banco-descartavel-ausente'
  | 'banco-fora-de-area-descartavel'
  | 'userdata-fora-de-area-descartavel'
  | 'appdata-fora-de-area-descartavel'
  | 'localappdata-fora-de-area-descartavel'
  | 'perfil-instalado'
  | 'diretorio-de-backups'
  | 'referencias-privadas-ativas'

export type DecisaoAmbiente =
  | { permitido: true; contrato: 'producao' | 'teste-isolado' }
  | { permitido: false; codigo: CodigoRecusaAmbiente; problemas: string[] }

export interface EntradaAmbiente {
  /** `app.isPackaged`. */
  empacotado: boolean
  /** `AUREON_TEST_MODE === 'true'`. */
  modoTeste: boolean
  /** `app.getPath('userData')` (em dev/teste já reflete `--user-data-dir`). */
  userData: string
  /** `app.getPath('appData')`. */
  appData: string
  env: Record<string, string | undefined>
  /** `os.tmpdir()`. */
  tmp: string
  /** Existência de arquivo (injetável para teste); usado só para o marcador. */
  existe: (caminho: string) => boolean
}

const normalizar = (p: string): string => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase()
export const estaSob = (p: string, raiz: string): boolean => {
  const a = normalizar(p)
  const b = normalizar(raiz)
  return a === b || a.startsWith(b + path.sep)
}

function lerEnv(env: Record<string, string | undefined>, nome: string): string | undefined {
  const chave = Object.keys(env).find((k) => k.toLowerCase() === nome.toLowerCase())
  const v = chave === undefined ? undefined : env[chave]
  return v === undefined || v === '' ? undefined : v
}

/** Pasta com marcador explícito de "descartável" (`.aureon-descartavel`) em si ou em um ancestral próximo (até 6 níveis). */
function temMarcador(p: string, existe: (c: string) => boolean): boolean {
  let atual = path.resolve(p)
  for (let i = 0; i < 6; i++) {
    if (existe(path.join(atual, NOME_MARCADOR_DESCARTAVEL))) return true
    const pai = path.dirname(atual)
    if (pai === atual) break
    atual = pai
  }
  return false
}

const SEGMENTOS_DE_BACKUP = new Set(['backups', 'backup', 'backups-base'])
const ehDiretorioDeBackup = (p: string): boolean => path.resolve(p).split(/[\\/]+/).some((s) => SEGMENTOS_DE_BACKUP.has(s.toLowerCase()))

/** Locais que NUNCA são descartáveis, nem com marcador: o perfil instalado e os segredos/pacotes de desenvolvimento. */
function locaisProtegidos(entrada: EntradaAmbiente): Array<{ caminho: string; codigo: CodigoRecusaAmbiente; rotulo: string }> {
  const lista: Array<{ caminho: string; codigo: CodigoRecusaAmbiente; rotulo: string }> = [
    { caminho: path.resolve(entrada.appData, NOME_APP_PRODUCAO), codigo: 'perfil-instalado', rotulo: 'perfil financeiro instalado' }
  ]
  const appdataEnv = lerEnv(entrada.env, 'APPDATA')
  if (appdataEnv) lista.push({ caminho: path.resolve(appdataEnv, NOME_APP_PRODUCAO), codigo: 'perfil-instalado', rotulo: 'perfil financeiro instalado' })
  return lista
}

export function areaDescartavel(p: string, entrada: Pick<EntradaAmbiente, 'tmp' | 'existe'>): boolean {
  return estaSob(p, entrada.tmp) || temMarcador(p, entrada.existe)
}

/** Avalia o ambiente. Puro: não toca disco além de `existe(marcador)`. */
export function avaliarAmbienteDeExecucao(entrada: EntradaAmbiente): DecisaoAmbiente {
  if (entrada.empacotado && !entrada.modoTeste) return { permitido: true, contrato: 'producao' }

  if (!entrada.modoTeste) {
    return {
      permitido: false,
      codigo: 'desenvolvimento-sem-modo-teste',
      problemas: ['código de desenvolvimento (aplicativo não empacotado) sem modo de teste: o banco financeiro real só é aberto pelo aplicativo instalado']
    }
  }

  const problemas: string[] = []
  let codigo: CodigoRecusaAmbiente | null = null
  const marcar = (c: CodigoRecusaAmbiente, texto: string) => { codigo ??= c; problemas.push(texto) }

  const protegidos = locaisProtegidos(entrada)
  const banco = lerEnv(entrada.env, 'AUREON_DISPOSABLE_DB_PATH')
  if (!banco) marcar('banco-descartavel-ausente', 'modo de teste sem AUREON_DISPOSABLE_DB_PATH: o banco precisa ser descartável e explícito')
  const alvos: Array<{ rotulo: string; caminho: string | undefined; codigoFora: CodigoRecusaAmbiente }> = [
    { rotulo: 'banco', caminho: banco, codigoFora: 'banco-fora-de-area-descartavel' },
    { rotulo: 'userData', caminho: entrada.userData, codigoFora: 'userdata-fora-de-area-descartavel' },
    { rotulo: 'APPDATA', caminho: lerEnv(entrada.env, 'APPDATA'), codigoFora: 'appdata-fora-de-area-descartavel' },
    { rotulo: 'LOCALAPPDATA', caminho: lerEnv(entrada.env, 'LOCALAPPDATA'), codigoFora: 'localappdata-fora-de-area-descartavel' }
  ]
  for (const alvo of alvos) {
    if (!alvo.caminho) {
      if (alvo.rotulo === 'APPDATA' || alvo.rotulo === 'LOCALAPPDATA') marcar(alvo.codigoFora, `${alvo.rotulo} não definido: o ambiente real do usuário seria usado`)
      continue
    }
    const protegido = protegidos.find((p) => estaSob(alvo.caminho!, p.caminho))
    if (protegido) { marcar(protegido.codigo, `${alvo.rotulo} aponta para o ${protegido.rotulo}`); continue }
    if (ehDiretorioDeBackup(alvo.caminho)) { marcar('diretorio-de-backups', `${alvo.rotulo} aponta para um diretório de backups`); continue }
    if (!areaDescartavel(alvo.caminho, entrada)) marcar(alvo.codigoFora, `${alvo.rotulo} fora de área descartável (diretório temporário do SO ou pasta com ${NOME_MARCADOR_DESCARTAVEL})`)
  }

  // Referências privadas do projeto/máquina: só o código não empacotado as carrega (o empacotado as recusa sempre). Em teste ficam DESLIGADAS, salvo arquivo explícito em área descartável.
  if (!entrada.empacotado) {
    if (lerEnv(entrada.env, 'AUREON_SEM_CONFIG_PROJETO') !== 'true') marcar('referencias-privadas-ativas', 'AUREON_SEM_CONFIG_PROJETO não é "true": a configuração privada do projeto seria carregada')
    const refs = lerEnv(entrada.env, 'AUREON_REFERENCIAS_LOCAIS')
    if (refs && !areaDescartavel(refs, entrada)) marcar('referencias-privadas-ativas', 'AUREON_REFERENCIAS_LOCAIS aponta para fora de área descartável')
  }

  if (problemas.length === 0) return { permitido: true, contrato: 'teste-isolado' }
  return { permitido: false, codigo: codigo ?? 'banco-fora-de-area-descartavel', problemas }
}

/** Texto para a pessoa (e para o log): o que foi recusado e como seguir. Sem conteúdo de banco, chave ou documento. */
export function mensagemDeRecusaAmbiente(decisao: Extract<DecisaoAmbiente, { permitido: false }>): string {
  const linhas = [
    'Inicialização recusada por segurança: este ambiente não está isolado do perfil financeiro real. Nada foi aberto, lido ou alterado.',
    ...decisao.problemas.map((p) => `• ${p}`),
    decisao.codigo === 'desenvolvimento-sem-modo-teste'
      ? 'Para desenvolver ou testar, use banco e perfil descartáveis (modo de teste com AUREON_DISPOSABLE_DB_PATH e --user-data-dir em uma pasta temporária). O banco real é aberto apenas pelo aplicativo instalado.'
      : 'Aponte banco, perfil, APPDATA e LOCALAPPDATA para uma pasta temporária descartável e desative as referências privadas.'
  ]
  return linhas.join('\n')
}

/**
 * OCR em ambiente de DESENVOLVIMENTO/TESTE (não empacotado e em modo de teste): bloqueado, salvo autorização explícita do operador (frase exata). No aplicativo instalado o OCR
 * segue o fluxo normal (aviso obrigatório e confirmação da pessoa). Suítes sintéticas nunca executam OCR sem essa autorização.
 */
export function ocrPermitido(contexto: { empacotado: boolean; modoTeste: boolean; env: Record<string, string | undefined> }): boolean {
  if (contexto.empacotado && !contexto.modoTeste) return true
  if (!contexto.modoTeste) return false // desenvolvimento sem modo de teste nem chega a abrir; defesa em profundidade
  return lerEnv(contexto.env, 'AUREON_AUTORIZACAO_OCR') === FRASE_AUTORIZACAO_OCR
}
