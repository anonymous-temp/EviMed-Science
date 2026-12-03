// Run the project page's numeric trace against the notebook on disk.
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [domain, workspace, directory] = process.argv.slice(2)
const { deliverableNumbers, notebookView, parseNotebook } = await import(pathToFileURL(domain))
const root = path.join(workspace, directory)

// Read regular files of the same maximum size as researchTeamService.get.
function read(relative, maxBytes) {
  if (typeof relative !== 'string' || !relative.startsWith(directory + '/') || /[\\\0]/.test(relative)
      || relative.split('/').some((part) => !part || part === '.' || part === '..')) return null
  const file = path.resolve(workspace, relative)
  try {
    const info = lstatSync(file)
    if (info.isFile() && info.size <= maxBytes && realpathSync(file).startsWith(root + path.sep)) {
      return readFileSync(file, 'utf8')
    }
  } catch {
    // Deleted or unreadable results contribute no evidence.
  }
  return null
}

const source = read(directory + '/notebook.jsonl', 4 * 1024 * 1024)
const { runs, findings } = notebookView(parseNotebook(source ?? '').entries)
const outputFiles = []
for (const run of runs) {
  const relative = run.results?.path
  const text = read(relative, 2 * 1024 * 1024)
  if (text !== null) outputFiles.push({ runId: run.runId, path: relative, text })
}
const reportText = readFileSync(0, 'utf8')
const { lines } = deliverableNumbers({ reportText, outputFiles, findings })
console.log(JSON.stringify([...new Set(lines.flatMap((line) => line.numbers))].slice(0, 40)))
