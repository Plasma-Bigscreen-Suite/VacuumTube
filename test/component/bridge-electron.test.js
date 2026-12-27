// The main-process half: fake Electron objects on one side, the real control socket on the other.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {setup} = require('../../src/bridge-electron')
const {VIDEO, runtimeDir, socketPath, exchange, waitFor, makeMain} = require('../support/fakes')

const READY = {ready: true, content_types: ['video', 'playlist', 'search'], capabilities: ['pause', 'seek'],
    media: {video_id: VIDEO, title: 'Example', state: 'playing', duration: 100, position: 5}}

function forcePlatform(t, platform) {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', {...original, value: platform})
    t.after(() => Object.defineProperty(process, 'platform', original))
}

// Starts the bridge as src/index.js does and waits for its socket.
async function start(t, {getWindow} = {}) {
    forcePlatform(t, 'linux')
    const main = makeMain()
    const runtime = runtimeDir(t)
    const bridge = setup({electron: main.electron, getWindow: getWindow || (() => main.win), runtime})
    bridge.watchWindow(main.win)
    const target = socketPath(runtime)
    await waitFor(() => fs.existsSync(target), 'the control socket')
    t.after(() => main.app.emit('before-quit'))
    const send = (request) => exchange(target, request)
    // Sends a command and resolves, once it reached the frame, with the pending answer.
    const dispatch = async (request, frame = main.frame) => {
        const before = frame.sent.length
        const answer = send(request)
        await waitFor(() => frame.sent.length > before, 'the command in the frame')
        return {answer}
    }
    return {...main, runtime, target, send, dispatch}
}

test('state from the Leanback frame is published on the socket', async (t) => {
    const bridge = await start(t)
    assert.equal((await bridge.send({id: 's0', command: 'get_state'})).result.ready, false)
    bridge.emit('bigscreen-state', {...READY, media: {...READY.media, thumbnail: 'file:///etc/passwd'}})
    const state = (await bridge.send({id: 's1', command: 'get_state'})).result
    assert.equal(state.ready, true)
    assert.deepEqual(state.capabilities, ['pause', 'seek'])
    assert.equal(state.media.thumbnail, `https://i.ytimg.com/vi/${VIDEO}/hqdefault.jpg`)
})

test('state from an untrusted frame or another window is ignored', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', READY, bridge.makeFrame('https://evil.example/tv'))
    bridge.ipcMain.emit('bigscreen-state', bridge.event(bridge.frame, {}), READY)
    assert.equal((await bridge.send({id: 's', command: 'get_state'})).result.ready, false)
})

test('a command is sent to the owning frame and its acknowledgement is returned', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', READY)
    const request = {id: 'pause-1', command: 'pause'}
    const {answer} = await bridge.dispatch(request)
    assert.deepEqual(bridge.frame.sent, [['bigscreen-command', request]])
    bridge.emit('bigscreen-complete', {id: 'pause-1', ok: true, result: {delivery: 'player_called', extra: 'dropped'}})
    assert.deepEqual(await answer, {id: 'pause-1', ok: true, result: {delivery: 'player_called'}})
})

test('acknowledgements are accepted only from the frame that got the command', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', READY)
    const {answer} = await bridge.dispatch({id: 'pause-1', command: 'pause'})
    const done = {id: 'pause-1', ok: true, result: {delivery: 'player_called'}}
    bridge.emit('bigscreen-complete', done, bridge.makeFrame())
    bridge.emit('bigscreen-complete', done, bridge.makeFrame('https://evil.example/tv'))
    bridge.emit('bigscreen-complete', {...done, id: 7})
    bridge.emit('bigscreen-complete', null)
    bridge.emit('bigscreen-complete', {...done, id: 'unknown'})
    let settled = false
    answer.then(() => { settled = true })
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(settled, false)
    bridge.emit('bigscreen-complete', done)
    assert.equal((await answer).ok, true)
})

test('renderer errors keep known codes and anything else is a command failure', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', READY)
    const outcomes = [
        [{ok: false, error: {code: 'navigation_failed', message: 'internal detail'}}, 'navigation_failed'],
        [{ok: false, error: {code: 'not_ready'}}, 'not_ready'],
        [{ok: false, error: {code: 'made_up'}}, 'command_failed'],
        [{ok: false}, 'command_failed'],
        [{ok: true, result: {delivery: 'shell_executed'}}, 'command_failed'],
        [{ok: true}, 'command_failed'],
        [{ok: 'yes', result: {delivery: 'player_called'}}, 'command_failed']
    ]
    for (const [index, [payload, code]] of outcomes.entries()) {
        const id = `pause-${index}`
        const {answer} = await bridge.dispatch({id, command: 'pause'})
        bridge.emit('bigscreen-complete', {id, ...payload})
        assert.deepEqual((await answer).error, {code, message: 'Leanback command failed'})
    }
})

test('every delivery the renderer may report is passed on', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', READY)
    for (const delivery of ['video_selected', 'playlist_selected', 'search_opened', 'player_called']) {
        const {answer} = await bridge.dispatch({id: delivery, command: 'pause'})
        bridge.emit('bigscreen-complete', {id: delivery, ok: true, result: {delivery}})
        assert.deepEqual((await answer).result, {delivery})
    }
})

test('a result list is validated, and only list_results may answer with one', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', {...READY, view: {kind: 'search', query: 'cats'}, capabilities: ['pause', 'search_results']})
    const result = {query: 'cats', results: [{video_id: VIDEO, title: 'Title', channel: 'Channel'}]}
    const answers = [
        ['list_results', {...result, extra: 'dropped'}, result],
        ['list_results', {delivery: 'player_called'}, null],
        ['list_results', {query: 'cats', results: [{video_id: 'bad'}]}, null],
        ['pause', result, null]
    ]
    for (const [index, [command, payload, expected]] of answers.entries()) {
        const id = `list-${index}`
        const {answer} = await bridge.dispatch({id, command})
        bridge.emit('bigscreen-complete', {id, ok: true, result: payload})
        if (expected) assert.deepEqual(await answer, {id, ok: true, result: expected})
        else assert.equal((await answer).error.code, 'command_failed')
    }
})

test('a command the renderer never acknowledges times out after 20 seconds', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', READY)
    t.mock.timers.enable({apis: ['setTimeout']})
    const {answer} = await bridge.dispatch({id: 'pause-1', command: 'pause'})
    t.mock.timers.tick(19999)
    bridge.emit('bigscreen-state', READY)
    t.mock.timers.tick(1)
    assert.deepEqual((await answer).error, {code: 'command_timeout', message: 'Leanback did not acknowledge the command'})
    // The late acknowledgement has nothing left to answer.
    bridge.emit('bigscreen-complete', {id: 'pause-1', ok: true, result: {delivery: 'player_called'}})
    t.mock.timers.reset()
    assert.equal((await bridge.send({id: 'pause-1', command: 'pause'})).error.code, 'command_timeout')
})

test('a frame that cannot be reached answers not_ready', async (t) => {
    const bridge = await start(t)
    bridge.frame.send = () => { throw new Error('Render frame was disposed') }
    bridge.emit('bigscreen-state', READY)
    assert.deepEqual((await bridge.send({id: 'pause-1', command: 'pause'})).error,
        {code: 'not_ready', message: 'Leanback frame is unavailable'})
})

test('the frame with the player owns control when Leanback runs in a subframe', async (t) => {
    const bridge = await start(t)
    const outer = bridge.frame
    const inner = bridge.makeFrame()
    const idle = {ready: true, content_types: ['video'], capabilities: [], media: {}}
    bridge.emit('bigscreen-state', idle, outer)
    // Another frame without a player takes over while nobody has one.
    bridge.emit('bigscreen-state', idle, inner)
    bridge.emit('bigscreen-state', READY, inner)
    // The frame without a player no longer replaces the one that has it.
    bridge.emit('bigscreen-state', idle, outer)
    assert.equal((await bridge.send({id: 's1', command: 'get_state'})).result.media.video_id, VIDEO)
    const {answer} = await bridge.dispatch({id: 'pause-1', command: 'pause'}, inner)
    assert.equal(outer.sent.length, 0)
    bridge.emit('bigscreen-complete', {id: 'pause-1', ok: true, result: {delivery: 'player_called'}}, inner)
    assert.equal((await answer).ok, true)
    // The owner itself may report that its player went away.
    bridge.emit('bigscreen-state', idle, inner)
    assert.equal((await bridge.send({id: 's2', command: 'get_state'})).result.media.video_id, undefined)
})

test('a page that goes away drops control and fails the pending command', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', READY)
    const {answer} = await bridge.dispatch({id: 'pause-1', command: 'pause'})
    bridge.emit('bigscreen-gone', undefined, bridge.makeFrame())
    bridge.emit('bigscreen-gone', undefined, bridge.makeFrame('https://evil.example/tv'))
    assert.equal((await bridge.send({id: 's1', command: 'get_state'})).result.ready, true)
    bridge.emit('bigscreen-gone')
    assert.deepEqual((await answer).error, {code: 'not_ready', message: 'Leanback frame became unavailable'})
    assert.equal((await bridge.send({id: 's2', command: 'get_state'})).result.ready, false)
})

test('navigation, a lost renderer and a closed window each drop control', async (t) => {
    const bridge = await start(t)
    const ready = async () => (await bridge.send({id: `s-${Math.random()}`, command: 'get_state'})).result.ready
    bridge.emit('bigscreen-state', READY)
    bridge.win.webContents.emit('did-start-navigation', {}, 'https://www.youtube.com/tv#/watch', true, true)
    bridge.win.webContents.emit('did-start-navigation', {}, 'https://accounts.example/frame', false, false)
    assert.equal(await ready(), true)
    bridge.win.webContents.emit('did-start-navigation', {}, 'https://www.youtube.com/tv', false, true)
    assert.equal(await ready(), false)
    bridge.emit('bigscreen-state', READY)
    bridge.win.webContents.emit('render-process-gone', {}, {reason: 'crashed'})
    assert.equal(await ready(), false)
    bridge.emit('bigscreen-state', READY)
    bridge.win.emit('closed')
    assert.equal(await ready(), false)
})

test('a command without a ready frame is refused before it is dispatched', async (t) => {
    const bridge = await start(t)
    assert.equal((await bridge.send({id: 'pause-1', command: 'pause'})).error.code, 'not_ready')
    assert.equal(bridge.frame.sent.length, 0)
})

test('focus restores, shows and focuses the window', async (t) => {
    let current
    const bridge = await start(t, {getWindow: () => current})
    assert.deepEqual((await bridge.send({id: 'f0', command: 'focus'})).error, {code: 'not_ready', message: 'No application window'})
    current = bridge.win
    assert.deepEqual((await bridge.send({id: 'f1', command: 'focus'})).result, {delivery: 'focus_requested'})
    assert.deepEqual(bridge.win.calls, ['show', 'focus'])
    bridge.win.minimized = true
    await bridge.send({id: 'f2', command: 'focus'})
    assert.deepEqual(bridge.win.calls, ['show', 'focus', 'restore', 'show', 'focus'])
    bridge.win.destroyed = true
    assert.equal((await bridge.send({id: 'f3', command: 'focus'})).error.code, 'not_ready')
})

test('quitting closes the socket and fails what is pending', async (t) => {
    const bridge = await start(t)
    bridge.emit('bigscreen-state', READY)
    const {answer} = await bridge.dispatch({id: 'pause-1', command: 'pause'})
    const refused = assert.rejects(answer.then(() => exchange(bridge.target, {id: 's', command: 'get_state'})))
    bridge.app.emit('before-quit')
    await refused
    await waitFor(() => !fs.existsSync(bridge.target), 'the socket to be removed')
})

test('the socket is opened on Linux only', async (t) => {
    forcePlatform(t, 'win32')
    const main = makeMain()
    const runtime = runtimeDir(t)
    setup({electron: main.electron, getWindow: () => main.win, runtime})
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(fs.existsSync(socketPath(runtime)), false)
    // Quitting before any socket exists must not throw.
    main.app.emit('before-quit')
})

test('a runtime directory that cannot be used is reported and the app carries on', async (t) => {
    forcePlatform(t, 'linux')
    const errors = t.mock.method(console, 'error', () => {})
    const main = makeMain()
    setup({electron: main.electron, getWindow: () => main.win, runtime: 'relative/run'})
    await waitFor(() => errors.mock.callCount() === 1, 'the error message')
    assert.deepEqual(errors.mock.calls[0].arguments, ['Bigscreen local control is unavailable'])
    main.app.emit('before-quit')
})
