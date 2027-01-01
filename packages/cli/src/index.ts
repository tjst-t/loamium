#!/usr/bin/env node
import { run } from './run'

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY === true) return ''
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(chunks).toString('utf8')
}

// `| head` などで受け手が先に閉じただけなら、黙って終わる
process.stdout.on('error', (error: NodeJS.ErrnoException) => { process.exit(error.code === 'EPIPE' ? 0 : 1) })

process.exitCode = await run(process.argv.slice(2), {
  stdout: (data) => { process.stdout.write(data) },
  stderr: (text) => { process.stderr.write(text) },
  stdin: readStdin,
})
