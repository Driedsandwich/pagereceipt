import { pathToFileURL } from 'node:url'
import { runCli } from '../cli/index.js'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(['identity', 'bootstrap', ...process.argv.slice(2)])
}
