const test = require('node:test')
const assert = require('node:assert/strict')
const {BridgeControl} = require('../../src/bridge-control')
const {ControlError} = require('../../src/bridge-protocol')

const VIDEO = 'M7lc1UVf-VE'
const ready = {ready: true, content_types: ['video'], capabilities: ['pause', 'seek'],
    media: {video_id: VIDEO, title: 'Test', state: 'playing', duration: 120, position: 10}}

function makeControl(extra = {}) {
    return new BridgeControl({now: () => 10000, focus: async () => {}, dispatch: async () => ({delivery: 'player_called'}), ...extra})
}

test('retries share an in-flight dispatch and replay an acknowledgement exactly once', async () => {
    let resolve
    let calls = 0
    const control = makeControl({dispatch: () => { calls++; return new Promise((done) => { resolve = done }) }})
    control.publish(ready)
    const request = {id: 'pause', command: 'pause'}
    const first = control.execute(request)
    const duplicate = control.execute(request)
    resolve({delivery: 'player_called'})
    assert.deepEqual(await first, await duplicate)
    assert.deepEqual(await control.execute(request), await first)
    assert.deepEqual(await first, {id: 'pause', ok: true, result: {delivery: 'player_called'}})
    assert.equal(calls, 1)
    assert.equal((await control.execute({id: 'pause', command: 'focus'})).error.code, 'invalid_request')
    assert.deepEqual(await control.execute({command: 'pause', id: 'pause'}), await first)
})

test('readiness failures can be retried, stale state drops control and seek is bounded', async () => {
    let now = 10000
    const control = makeControl({now: () => now})
    const request = {id: 'open', command: 'open', content_type: 'video', content_id: VIDEO}
    assert.equal((await control.execute(request)).error.code, 'not_ready')
    control.publish(ready)
    assert.equal((await control.execute(request)).ok, true)
    assert.equal((await control.execute({id: 'seek', command: 'seek', position: 121})).error.code, 'invalid_request')
    assert.equal((await control.execute({id: 'seek-ok', command: 'seek', position: 120})).ok, true)
    now += 4999
    assert.equal(control.snapshot().ready, true)
    assert.equal(control.snapshot().media.updated_at, new Date(10000).toISOString())
    now += 2
    assert.equal(control.snapshot().ready, false)
    assert.deepEqual(control.snapshot().capabilities, [])
    assert.deepEqual(control.snapshot().media, {state: 'idle'})
    control.publish(ready)
    control.invalidate()
    assert.equal(control.snapshot().media.state, 'idle')
    assert.equal(control.snapshot().ready, false)
})

test('the default clock is the system clock', () => {
    const control = new BridgeControl({focus: async () => {}, dispatch: async () => ({})})
    const before = Date.now()
    control.publish(ready)
    assert.ok(control.updatedAt >= before && control.updatedAt <= Date.now())
    assert.equal(control.snapshot().ready, true)
})

test('state is answered without the renderer and focus calls the window', async () => {
    let focused = 0
    const control = makeControl({focus: async () => { focused++ }, dispatch: async () => { throw new Error('not expected') }})
    const state = await control.execute({id: 'state', command: 'get_state'})
    assert.deepEqual(state, {id: 'state', ok: true, result: {protocol: 1, ready: false, content_types: [], capabilities: [], media: {state: 'idle'}}})
    assert.deepEqual(await control.execute({id: 'focus', command: 'focus'}), {id: 'focus', ok: true, result: {delivery: 'focus_requested'}})
    assert.equal(focused, 1)
})

test('only advertised content types and player commands reach the renderer', async () => {
    const dispatched = []
    const control = makeControl({dispatch: async (request) => { dispatched.push(request.id); return {delivery: 'player_called'} }})
    control.publish(ready)
    const playlist = await control.execute({id: 'list', command: 'open', content_type: 'playlist', content_id: 'PLBCF2DAC6FFB574DE'})
    assert.deepEqual(playlist.error, {code: 'unsupported', message: 'Navigation type is unavailable'})
    const play = await control.execute({id: 'play', command: 'play'})
    assert.deepEqual(play.error, {code: 'unsupported', message: 'Player command is unavailable'})
    assert.equal((await control.execute({id: 'pause', command: 'pause'})).ok, true)
    assert.deepEqual(dispatched, ['pause'])
})

test('renderer failures keep their code but never leak an internal message', async () => {
    const control = makeControl({dispatch: async (request) => {
        if (request.id === 'typed') throw new ControlError('command_timeout', 'Leanback did not acknowledge the command')
        throw new Error('/home/user/secret path')
    }})
    control.publish(ready)
    assert.deepEqual((await control.execute({id: 'typed', command: 'pause'})).error,
        {code: 'command_timeout', message: 'Leanback did not acknowledge the command'})
    assert.deepEqual((await control.execute({id: 'plain', command: 'pause'})).error,
        {code: 'command_failed', message: 'Application command failed'})
    assert.deepEqual((await control.execute({id: 'plain', command: 'pause'})).error,
        {code: 'command_failed', message: 'Application command failed'})
})

test('requests without a usable ID are rejected with a null ID', async () => {
    const control = makeControl()
    assert.deepEqual(await control.execute(null), {id: null, ok: false, error: {code: 'invalid_request', message: 'Expected a JSON object'}})
    assert.equal((await control.execute({id: 5, command: 'focus'})).id, null)
    assert.deepEqual((await control.execute({id: 'x', command: 'eval'})).error, {code: 'unsupported', message: 'Unsupported command'})
})

test('player commands serialize while state requests stay available', async () => {
    let finish
    const control = makeControl({dispatch: () => new Promise((resolve) => { finish = resolve })})
    control.publish(ready)
    const first = control.execute({id: 'pause-1', command: 'pause'})
    assert.equal((await control.execute({id: 'pause-2', command: 'pause'})).error.code, 'busy')
    assert.equal((await control.execute({id: 'state', command: 'get_state'})).ok, true)
    finish({delivery: 'player_called'})
    assert.equal((await first).ok, true)
    const retried = control.execute({id: 'pause-2', command: 'pause'})
    finish({delivery: 'player_called'})
    assert.equal((await retried).ok, true)
})

test('at most 16 commands are pending at once', async () => {
    const releases = []
    const control = makeControl({focus: () => new Promise((resolve) => releases.push(resolve))})
    const pending = Array.from({length: 16}, (_, index) => control.execute({id: `focus-${index}`, command: 'focus'}))
    assert.deepEqual((await control.execute({id: 'focus-16', command: 'focus'})).error, {code: 'busy', message: 'Too many pending commands'})
    for (const release of releases) release()
    assert.equal((await Promise.all(pending)).every((response) => response.ok), true)
    assert.equal(control.pending.size, 0)
    const retried = control.execute({id: 'focus-16', command: 'focus'})
    releases.at(-1)()
    assert.equal((await retried).ok, true)
})

test('the replay cache keeps the newest 128 answers', async () => {
    let focused = 0
    const control = makeControl({focus: async () => { focused++ }})
    for (let index = 0; index < 129; index++) await control.execute({id: `focus-${index}`, command: 'focus'})
    assert.equal(control.cache.size, 128)
    await control.execute({id: 'focus-128', command: 'focus'})
    assert.equal(focused, 129)
    await control.execute({id: 'focus-0', command: 'focus'})
    assert.equal(focused, 130)
})

test('list_results needs the search_results capability and does not wait for a player command', async () => {
    const finish = {}
    const control = makeControl({dispatch: (request) => new Promise((resolve) => { finish[request.id] = resolve })})
    const unavailable = {code: 'unsupported', message: 'Search results are unavailable'}
    assert.equal((await control.execute({id: 'list-0', command: 'list_results'})).error.code, 'not_ready')
    control.publish(ready)
    assert.deepEqual((await control.execute({id: 'list-1', command: 'list_results'})).error, unavailable)
    control.publish({...ready, view: {kind: 'search', query: 'cats'}, capabilities: ['pause', 'search_results']})
    const pause = control.execute({id: 'pause', command: 'pause'})
    const list = control.execute({id: 'list-2', command: 'list_results'})
    const result = {query: 'cats', results: [{video_id: VIDEO, title: 'Title', channel: ''}]}
    finish['list-2'](result)
    assert.deepEqual(await list, {id: 'list-2', ok: true, result})
    finish.pause({delivery: 'player_called'})
    assert.equal((await pause).ok, true)
    control.publish({...ready, view: {kind: 'watch'}, capabilities: ['pause', 'search_results']})
    assert.deepEqual((await control.execute({id: 'list-3', command: 'list_results'})).error, unavailable)
})
