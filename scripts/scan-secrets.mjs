#!/usr/bin/env node
/**
 * Varredura heurística de PII/segredos sobre os arquivos NÃO ignorados
 * pelo Git (portanto nunca inclui documentos-reais/**, que está no
 * .gitignore). Gate de F0 — "Dados reais"/"Segredos".
 *
 * Isto é um heurístico, não uma prova formal de ausência de PII/segredo.
 */
import { execSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const PATTERNS = [
  { name: 'senha literal', re: /\bsenha\s*[:=]\s*['"][^'"]{3,}['"]/i },
  { name: 'password literal', re: /\bpassword\s*[:=]\s*['"][^'"]{3,}['"]/i },
  { name: 'chave privada PEM', re: /-----BEGIN (RSA |EC |)PRIVATE KEY-----/ },
  { name: 'CPF literal', re: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/ },
  {
    name: 'token/secret/apikey literal',
    re: /\b(secret|token|api[_-]?key)\s*[:=]\s*['"][A-Za-z0-9+/=_-]{16,}['"]/i
  }
]

const IGNORADOS = new Set(['node_modules', '.git', 'dist', 'dist-electron', 'release', 'coverage', 'test-results'])
const BINARIOS = /\.(png|ico|woff2?|pdf|zip|xls|xlsx|db|node)$/i

function listarPeloDisco(dir = '.') {
  const saida = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORADOS.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) saida.push(...listarPeloDisco(p))
    else if (!BINARIOS.test(e.name)) saida.push(p.replace(/\\/g, '/'))
  }
  return saida
}

function listCandidateFiles() {
  // Sem repositório Git (cópia recém-gerada), varre o disco; com Git, só o que não está ignorado.
  if (!existsSync('.git')) return listarPeloDisco()
  const output = execSync('git status --porcelain --ignored=no -uall', { encoding: 'utf-8' })
  return output
    .split('\n')
    .map((line) => line.slice(3).trim())
    .filter(Boolean)
    .filter((file) => !file.endsWith('/'))
}

function main() {
  const files = listCandidateFiles()
  const findings = []

  for (const file of files) {
    let content
    try {
      content = readFileSync(file, 'utf-8')
    } catch {
      continue // binário ou ilegível como texto — fora do escopo desta varredura heurística
    }
    for (const pattern of PATTERNS) {
      if (pattern.re.test(content)) {
        findings.push({ file, pattern: pattern.name })
      }
    }
  }

  if (findings.length > 0) {
    console.error('Possível PII/segredo encontrado:')
    for (const finding of findings) {
      console.error(`  - ${finding.file}: ${finding.pattern}`)
    }
    process.exit(1)
  }

  console.log(`Varredura de PII/segredos: ${files.length} arquivo(s) verificado(s), nenhum achado.`)
}

main()
