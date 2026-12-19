import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify, stripVTControlCharacters } from 'node:util'
import mineflayer from 'mineflayer'

const [container, port, loader] = process.argv.slice(2)
assert.match(container, /^mpr-mc-test-[a-f0-9]{32}$/)
assert.ok(['FORGE', 'NEOFORGE'].includes(loader))
const engine = process.platform === 'win32'
  ? 'npipe:////./pipe/dockerDesktopLinuxEngine' : 'unix:///var/run/docker.sock'
const bots = []
const results = []
let finished = false
const file = `target/${container}-${loader}.json`

// Sample the server's clock and cgroup v2 in one exec. Exclude inactive file cache.
async function sample () {
  const { stdout } = await promisify(execFile)('docker', ['--host', engine, 'exec', container, 'sh', '-ec', `
    cd /sys/fs/cgroup
    rcon-cli "time query gametime"
    echo
    cat /proc/uptime
    awk '$1=="usage_usec" {print $2}' cpu.stat
    cat memory.current
    awk '$1=="inactive_file" {print $2}' memory.stat
    rcon-cli list
  `], { timeout: 12000, windowsHide: true })
  const [clock, uptime, cpu, memory, cache, online] = stripVTControlCharacters(stdout)
    .split('\n').map(line => line.trim()).filter(Boolean)
  assert.match(clock, /time is \d+/i, stdout)
  assert.ok(online?.includes(`There are ${bots.length} of a max of 10 players online`), stdout)
  const names = online.split(':').at(-1).split(',').map(name => name.trim())
  assert.ok(bots.every(bot => names.includes(bot.username)), online)
  const tick = Number(clock.match(/time is (\d+)/i)[1])
  const seconds = parseFloat(uptime)
  const cpuUs = Number(cpu)
  const memoryMiB = (Number(memory) - Number(cache)) / 1048576
  assert.ok(seconds > 0 && cpuUs > 0 && memoryMiB > 0, stdout)
  return { tick, seconds, cpuUs, memoryMiB, online }
}

async function join () {
  const username = 'PanelBot' + (bots.length + 1)
  const bot = mineflayer.createBot({
    host: '127.0.0.1', port: Number(port), version: '1.21.4',
    username, auth: 'offline', viewDistance: 8
  })
  bot.on('kicked', reason => console.error(username, 'kicked', reason))
  bot.on('error', error => console.error(username, error))
  bot.on('end', reason => {
    if (!finished) throw new Error(`${username} disconnected: ${reason}`)
  })
  await once(bot, 'spawn', { signal: AbortSignal.timeout(25000) })
  bots.push(bot)
  // Walk a square, with staggered headings so the clients do not stack at spawn.
  let heading = bots.length * Math.PI / 5
  await bot.look(heading, 0, true)
  bot.setControlState('forward', true)
  bot.setControlState('jump', true)
  setInterval(() => bot.look(heading += Math.PI / 2, 0, true), 3000)
  console.log(loader, username, 'spawned')
  await sleep(500)
}

async function phase (players) {
  while (bots.length < players) await join()
  console.log(loader, players, 'players, warming up for 15 s')
  await sleep(15000)
  const samples = [await sample()]
  const distance = bots.map(() => 0)
  let positions = bots.map(bot => bot.entity.position.clone())
  for (let i = 0; i < 8; i++) {
    await sleep(5000)
    samples.push(await sample())
    positions = bots.map((bot, j) => {
      const pos = bot.entity.position.clone()
      distance[j] += pos.xzDistanceTo(positions[j])
      return pos
    })
  }
  const first = samples[0]
  const last = samples.at(-1)
  const seconds = last.seconds - first.seconds
  const tps = (last.tick - first.tick) / seconds
  const cpu = (last.cpuUs - first.cpuUs) / (seconds * 10000)
  const memory = samples.map(s => s.memoryMiB)
  const meanMiB = memory.reduce((sum, n) => sum + n, 0) / memory.length
  const peakMiB = Math.max(...memory)
  assert.ok(tps > 0 && cpu > 0, 'No tick or CPU progress')
  assert.ok(distance.every(d => d > 10), 'Insufficient movement: ' + distance)
  const summary = { loader, players, seconds, tps, cpu, meanMiB, peakMiB }
  console.log('RESULT', JSON.stringify(summary))
  results.push({ ...summary, distance, samples })
  await writeFile(file, JSON.stringify(results, null, 2) + '\n')
}

console.log('Samples:', file)
for (const players of [0, 5, 10]) await phase(players)
finished = true
for (const bot of bots) bot.quit()
process.exit(0)
