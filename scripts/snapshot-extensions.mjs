import { mkdir, rename, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { discoverExtensions } from '../server/extensions.mjs'

const destination = process.argv[2]
if (!destination || !path.isAbsolute(destination)) throw new Error('Specify an absolute private snapshot destination')
const snapshot = await discoverExtensions()
const data = JSON.stringify(snapshot)
if (Buffer.byteLength(data) > 20 * 1024 * 1024) throw new Error('Snapshot exceeds size limit')
await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
const temporary = destination + '.' + randomUUID()
try {
  await writeFile(temporary, data, { mode: 0o600, flag: 'wx' })
  await rename(temporary, destination)
} finally {
  await rm(temporary, { force: true })
}
console.log(snapshot.plugins.length, 'plugins,', snapshot.skills.length, 'skills,', Object.keys(snapshot.instructions).length, 'available instruction documents')
