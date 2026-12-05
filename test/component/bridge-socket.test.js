// The control server on a real Unix socket in a temporary runtime directory.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const {spawn} = require('node:child_process')
const {BridgeControl, listen} = require('../../src/bridge-control')
const {runtimeDir, socketPath, exchange, exchangeRaw} = require('../support/fakes')

function makeControl(extra = {}) {
    return new BridgeControl({now: () => 10000, focus: async () => {}, dispatch: async () => ({delivery: 'player_called'}), ...extra})
}

async function serve(t, control = makeControl(), runtime = runtimeDir(t)) {
    const server = await listen(control, runtime)
    t.after(() => server.close())
    return server
}

test('Unix transport is private, bounded and refuses an already-running endpoint', async (t) => {
    const runtime = runtimeDir(t)
    const server = await serve(t, makeControl(), runtime)
    assert.equal(server.socketPath, socketPath(runtime))
    assert.equal(fs.statSync(path.dirname(server.socketPath)).mode & 0o777, 0o700)
    assert.equal(fs.statSync(server.socketPath).mode & 0o777, 0o600)
    const response = await exchange(server.socketPath, {id: 'state', command: 'get_state'})
    assert.equal(response.id, 'state')
    assert.equal(response.result.protocol, 1)
    assert.equal((await exchangeRaw(server.socketPath, '[]\n')).ok, false)
    assert.deepEqual(await exchangeRaw(server.socketPath, '{}\n{}\n'),
        {id: null, ok: false, error: {code: 'invalid_request', message: 'Expected one bounded JSON line'}})
    assert.equal((await exchangeRaw(server.socketPath, 'not json\n')).error.code, 'invalid_request')
    await assert.rejects(listen(makeControl(), runtime), /already in use/)
    assert.equal(await exchangeRaw(server.socketPath, 'x'.repeat(17000) + '\n'), null)
    assert.equal((await exchange(server.socketPath, {id: 'still', command: 'get_state'})).ok, true)
})

test('a request may arrive in pieces and trailing whitespace is accepted', async (t) => {
    const server = await serve(t)
    const socket = net.createConnection(server.socketPath)
    const answer = new Promise((resolve) => {
        let text = ''
        socket.on('data', (data) => { text += data })
        socket.on('close', () => resolve(JSON.parse(text)))
    })
    await new Promise((resolve) => socket.on('connect', resolve))
    socket.write('{"id":"split",')
    await new Promise((resolve) => setTimeout(resolve, 20))
    socket.write('"command":"get_state"}\n  \n')
    assert.equal((await answer).id, 'split')
})

test('the runtime directory is tightened to the owner on every start', async (t) => {
    const runtime = runtimeDir(t)
    fs.mkdirSync(path.join(runtime, 'bigscreen-bridge'), {mode: 0o755})
    fs.chmodSync(path.join(runtime, 'bigscreen-bridge'), 0o755)
    const server = await serve(t, makeControl(), runtime)
    assert.equal(fs.statSync(path.dirname(server.socketPath)).mode & 0o777, 0o700)
})

test('Unix transport rejects a symlink directory and a non-socket path', async (t) => {
    const runtime = runtimeDir(t)
    const target = runtimeDir(t)
    fs.symlinkSync(target, path.join(runtime, 'bigscreen-bridge'))
    await assert.rejects(listen(makeControl(), runtime), /Unsafe runtime/)
    fs.unlinkSync(path.join(runtime, 'bigscreen-bridge'))
    fs.mkdirSync(path.join(runtime, 'bigscreen-bridge'))
    fs.writeFileSync(socketPath(runtime), 'do not replace')
    await assert.rejects(listen(makeControl(), runtime), /Unsafe socket/)
    assert.equal(fs.readFileSync(socketPath(runtime), 'utf8'), 'do not replace')
})

test('a runtime directory is required and must be absolute', async () => {
    await assert.rejects(listen(makeControl(), ''), /No private runtime directory/)
    await assert.rejects(listen(makeControl(), 'relative/run'), /No private runtime directory/)
})

test('the runtime directory defaults to XDG_RUNTIME_DIR', async (t) => {
    const runtime = runtimeDir(t)
    const previous = process.env.XDG_RUNTIME_DIR
    process.env.XDG_RUNTIME_DIR = runtime
    t.after(() => { if (previous === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = previous })
    const server = await listen(makeControl())
    t.after(() => server.close())
    assert.equal(server.socketPath, socketPath(runtime))
})

test('a socket left behind by a killed process is replaced', async (t) => {
    const runtime = runtimeDir(t)
    fs.mkdirSync(path.join(runtime, 'bigscreen-bridge'), {mode: 0o700})
    const child = spawn(process.execPath, ['-e',
        'require("node:net").createServer().listen(process.argv[1], () => console.log("listening"))', socketPath(runtime)],
    {stdio: ['ignore', 'pipe', 'inherit'], env: {...process.env, NODE_V8_COVERAGE: ''}})
    await new Promise((resolve) => child.stdout.once('data', resolve))
    child.kill('SIGKILL')
    await new Promise((resolve) => child.once('exit', resolve))
    assert.equal(fs.lstatSync(socketPath(runtime)).isSocket(), true)
    const server = await serve(t, makeControl(), runtime)
    assert.equal((await exchange(server.socketPath, {id: 'state', command: 'get_state'})).ok, true)
})

test('closing drops open connections and removes the socket', async (t) => {
    const first = await listen(makeControl(), runtimeDir(t))
    const idle = net.createConnection(first.socketPath)
    await new Promise((resolve) => idle.on('connect', resolve))
    const dropped = new Promise((resolve) => idle.on('close', resolve))
    await first.close()
    await dropped
    assert.equal(fs.existsSync(first.socketPath), false)
})

test('a slow command answers after the client stopped sending', async (t) => {
    let finish
    const control = makeControl({focus: () => new Promise((resolve) => { finish = resolve })})
    const server = await serve(t, control)
    const answer = exchange(server.socketPath, {id: 'focus', command: 'focus'})
    while (!finish) await new Promise((resolve) => setImmediate(resolve))
    finish()
    assert.deepEqual(await answer, {id: 'focus', ok: true, result: {delivery: 'focus_requested'}})
})
