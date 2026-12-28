const test = require('node:test')
const assert = require('node:assert/strict')
const {validate, navigationUrl, sanitizeState, sanitizeResults, trustedFrame, ControlError, VIDEO_ID} = require('../../src/bridge-protocol')

const VIDEO = 'M7lc1UVf-VE'
const PLAYLIST = 'PLBCF2DAC6FFB574DE'
const ready = {ready: true, content_types: ['video'], capabilities: ['pause', 'seek'],
    media: {video_id: VIDEO, title: 'Test', state: 'playing', duration: 120, position: 10}}

function codeOf(request) {
    try {
        validate(request)
    } catch (error) {
        assert.ok(error instanceof ControlError)
        return error.code
    }
    return null
}

test('validates typed IDs and builds only fixed YouTube URLs', () => {
    assert.equal(navigationUrl('video', VIDEO), `https://www.youtube.com/watch?v=${VIDEO}`)
    assert.equal(navigationUrl('playlist', PLAYLIST), `https://www.youtube.com/playlist?list=${PLAYLIST}`)
    assert.equal(navigationUrl('search', 'cats & dogs'), 'https://www.youtube.com/results?search_query=cats%20%26%20dogs')
    assert.throws(() => navigationUrl('video', 'https://example.org/watch'), ControlError)
    assert.throws(() => navigationUrl('channel', VIDEO), ControlError)
    assert.equal(VIDEO_ID.test(VIDEO), true)
    for (const request of [null, [], {}, {id: 'a', command: 'eval'}, {id: 'a', command: 'focus', url: 'https://example.org'},
        {id: 'a', command: 'open', content_type: 'video', content_id: 'https://youtube.com/watch'},
        {id: 'a', command: 'seek', position: true}, {id: 'a', command: 'seek', position: Infinity},
        {id: 'a', command: 'open', content_type: 'search', content_id: '\nunsafe'}]) {
        assert.throws(() => validate(request), ControlError)
    }
})

test('every accepted command returns the request unchanged', () => {
    for (const request of [{id: 'a', command: 'get_state'}, {id: 'a', command: 'focus'}, {id: 'a', command: 'play'},
        {id: 'a', command: 'pause'}, {id: 'a', command: 'stop'}, {id: 'a', command: 'seek', position: 0},
        {id: 'a', command: 'volume_set', volume_level: 1}, {id: 'a', command: 'volume_mute', muted: false},
        {id: 'a', command: 'open', content_type: 'video', content_id: VIDEO},
        {id: 'a', command: 'open', content_type: 'playlist', content_id: PLAYLIST},
        {id: 'a', command: 'open', content_type: 'search', content_id: 'KDE Bigscreen'}]) {
        assert.equal(validate(request), request)
    }
})

test('request IDs are bounded strings and each rejection names its reason', () => {
    assert.equal(codeOf('text'), 'invalid_request')
    assert.equal(codeOf({command: 'focus'}), 'invalid_request')
    assert.equal(codeOf({id: 7, command: 'focus'}), 'invalid_request')
    assert.equal(codeOf({id: '', command: 'focus'}), 'invalid_request')
    assert.equal(codeOf({id: 'x'.repeat(129), command: 'focus'}), 'invalid_request')
    assert.equal(codeOf({id: 'x'.repeat(128), command: 'focus'}), null)
    assert.equal(codeOf({id: 'a', command: 'next'}), 'unsupported')
    assert.equal(codeOf({id: 'a'}), 'unsupported')
    assert.equal(codeOf({id: 'a', command: 'play', position: 3}), 'invalid_request')
    assert.equal(codeOf({id: 'a', command: 'seek', position: -1}), 'invalid_request')
    assert.equal(codeOf({id: 'a', command: 'seek'}), 'invalid_request')
})

test('content requests accept only the three fixed types with well-formed IDs', () => {
    const open = (content_type, content_id) => codeOf({id: 'a', command: 'open', content_type, content_id})
    assert.equal(open('channel', VIDEO), 'unsupported')
    assert.equal(open('video', 42), 'invalid_request')
    assert.equal(open('video', VIDEO + 'x'), 'invalid_request')
    assert.equal(open('playlist', 'short'), 'invalid_request')
    assert.equal(open('playlist', 'x'.repeat(129)), 'invalid_request')
    assert.equal(open('search', '   '), 'invalid_request')
    assert.equal(open('search', 'x'.repeat(201)), 'invalid_request')
    assert.equal(open('search', 'x'.repeat(200)), null)
    assert.equal(open('search', 'tab\there'), 'invalid_request')
    assert.equal(open('search', 'del\u007f'), 'invalid_request')
})

test('sanitizes metadata and never trusts arbitrary artwork URLs or commands', () => {
    assert.deepEqual(sanitizeState(), {protocol: 1, ready: false, content_types: [], capabilities: [], media: {state: 'idle'}})
    assert.deepEqual(sanitizeState(null).capabilities, [])
    assert.deepEqual(sanitizeState('text').content_types, [])
    assert.deepEqual(sanitizeState([ready]).media, {state: 'idle'})
    assert.deepEqual(sanitizeState({content_types: {}, capabilities: 'seek'}).capabilities, [])
    const state = sanitizeState({...ready, media: {...ready.media, thumbnail: 'file:///private', extra: 'secret'},
        capabilities: ['eval', 'pause', 'seek', 'volume']})
    assert.deepEqual(state.capabilities, ['pause', 'seek'])
    assert.equal(state.media.thumbnail, `https://i.ytimg.com/vi/${VIDEO}/hqdefault.jpg`)
    assert.equal(state.media.extra, undefined)
    assert.deepEqual(sanitizeState({...ready, media: {video_id: 'invalid'}}).capabilities, [])
    assert.equal(sanitizeState({ready: 'yes'}).ready, false)
})

test('content types keep the protocol order and drop unknown entries', () => {
    assert.deepEqual(sanitizeState({content_types: ['search', 'channel', 'video']}).content_types, ['video', 'search'])
})

test('the view is reported only for known kinds, with validated fields', () => {
    assert.equal(sanitizeState({view: {kind: 'settings', video_id: VIDEO}}).view, undefined)
    assert.deepEqual(sanitizeState({view: {kind: 'home'}}).view, {kind: 'home'})
    assert.deepEqual(sanitizeState({view: {kind: 'watch', video_id: VIDEO, playlist_id: PLAYLIST, query: 'q'}}).view,
        {kind: 'watch', video_id: VIDEO, query: 'q', playlist_id: PLAYLIST})
    assert.deepEqual(sanitizeState({view: {kind: 'search', video_id: 'bad', playlist_id: 'bad', query: 'x'.repeat(201)}}).view,
        {kind: 'search'})
    assert.deepEqual(sanitizeState({view: {kind: 'playlist', video_id: 5, playlist_id: 5, query: 5}}).view, {kind: 'playlist'})
})

test('media fields are typed, bounded and tied to a valid video ID', () => {
    const media = sanitizeState({media: {video_id: VIDEO, playlist_id: PLAYLIST, title: 'T'.repeat(3000), state: 'rewinding',
        position: -1, duration: Infinity}}).media
    assert.equal(media.playlist_id, PLAYLIST)
    assert.equal(media.title.length, 2048)
    assert.equal(media.state, 'idle')
    assert.equal(media.position, undefined)
    assert.equal(media.duration, undefined)
    const untitled = sanitizeState({media: {video_id: VIDEO, playlist_id: 'bad', title: 7, state: 'buffering', position: 0, duration: 9}}).media
    assert.deepEqual(untitled, {state: 'buffering', video_id: VIDEO, title: '',
        thumbnail: `https://i.ytimg.com/vi/${VIDEO}/hqdefault.jpg`, position: 0, duration: 9})
    assert.deepEqual(sanitizeState({media: {video_id: 7, title: 'ignored', position: 4}}).media, {state: 'idle'})
})

test('seek needs a duration and playback commands need a video', () => {
    const capabilities = ['play', 'pause', 'stop', 'seek']
    assert.deepEqual(sanitizeState({capabilities, media: {video_id: VIDEO, duration: 0}}).capabilities, ['play', 'pause', 'stop'])
    assert.deepEqual(sanitizeState({capabilities, media: {video_id: VIDEO}}).capabilities, ['play', 'pause', 'stop'])
    assert.deepEqual(sanitizeState({capabilities, media: {video_id: VIDEO, duration: 1}}).capabilities, capabilities)
    assert.deepEqual(sanitizeState({capabilities, media: {}}).capabilities, [])
})

test('volume schema preserves mute separately and permits idle app volume only with a controller', () => {
    assert.doesNotThrow(() => validate({id: 'level', command: 'volume_set', volume_level: 0.25}))
    assert.doesNotThrow(() => validate({id: 'mute', command: 'volume_mute', muted: true}))
    for (const volume_level of [-1, 2, NaN, Infinity, true, '0.5']) {
        assert.throws(() => validate({id: 'level', command: 'volume_set', volume_level}), ControlError)
    }
    assert.throws(() => validate({id: 'mute', command: 'volume_mute', muted: 1}), ControlError)
    const idle = sanitizeState({ready: true, capabilities: ['pause', 'volume_set', 'volume_mute'],
        media: {state: 'idle', volume: 0.5, muted: true, output_volume: 0}})
    assert.deepEqual(idle.capabilities, ['volume_set', 'volume_mute'])
    assert.equal(idle.media.volume, 0.5)
    assert.equal(idle.media.muted, true)
    assert.equal(idle.media.output_volume, 0)
    const levelOnly = sanitizeState({capabilities: ['volume_set', 'volume_mute'], media: {volume: 1, output_volume: 1.5, muted: 'no'}})
    assert.deepEqual(levelOnly.capabilities, ['volume_set'])
    assert.deepEqual(levelOnly.media, {state: 'idle', volume: 1})
    assert.deepEqual(sanitizeState({capabilities: ['volume_set'], media: {volume: -0.1}}).capabilities, [])
})

test('renderer state is accepted only from the current window and HTTPS Leanback frame', () => {
    const win = {isDestroyed: () => false, webContents: {}}
    const event = {sender: win.webContents, senderFrame: {url: 'https://www.youtube.com/tv'}}
    assert.equal(trustedFrame(event, win), true)
    assert.equal(trustedFrame({...event, sender: {}}, win), false)
    assert.equal(trustedFrame(event, null), false)
    assert.equal(trustedFrame(event, {...win, isDestroyed: () => true}), false)
    for (const url of ['http://www.youtube.com/tv', 'https://evil.example/tv', 'file:///tv', 'https://www.youtube.com/watch?v=x',
        'https://www.youtube.com:8443/tv', 'https://www.youtube.com/tv/', 'not a url']) {
        assert.equal(trustedFrame({...event, senderFrame: {url}}, win), false)
    }
    assert.equal(trustedFrame({...event, senderFrame: null}, win), false)
})

test('list_results takes no arguments', () => {
    assert.equal(codeOf({id: 'a', command: 'list_results'}), null)
    for (const extra of [{query: 'cats'}, {limit: 3}, {content_id: VIDEO}, {position: 1}]) {
        assert.equal(codeOf({id: 'a', command: 'list_results', ...extra}), 'invalid_request')
    }
})

test('search results are advertised only in the search view', () => {
    const capabilities = ['search_results']
    assert.deepEqual(sanitizeState({capabilities, view: {kind: 'search', query: 'cats'}}).capabilities, ['search_results'])
    assert.deepEqual(sanitizeState({capabilities: [], view: {kind: 'search', query: 'cats'}}).capabilities, [])
    for (const kind of ['watch', 'home', 'playlist', 'settings']) {
        assert.deepEqual(sanitizeState({capabilities, view: {kind}}).capabilities, [])
    }
    assert.deepEqual(sanitizeState({capabilities}).capabilities, [])
})

test('a result list from the renderer is rebuilt from validated fields', () => {
    const entry = {video_id: VIDEO, title: 'Title', channel: 'Channel'}
    assert.deepEqual(sanitizeResults({query: 'cats', extra: 1, results: [{...entry, url: 'file:///private'}, null,
        {...entry, video_id: 'bad'}, {video_id: VIDEO, title: 7}, {...entry, title: 'a\nb' + 'c'.repeat(300)}]}),
    {query: 'cats', results: [entry, {video_id: VIDEO, title: '', channel: ''}, {...entry, title: 'ab' + 'c'.repeat(198)}]})
    // Controls, line separators, bidi controls and lone surrogates are dropped from every text.
    const dirty = 'a\n\u2028\u2029\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\ud83db\udc00 \u{1f600}'
    assert.deepEqual(sanitizeResults({query: dirty, results: [{video_id: VIDEO, title: dirty, channel: dirty}]}),
        {query: 'ab \u{1f600}', results: [{video_id: VIDEO, title: 'ab \u{1f600}', channel: 'ab \u{1f600}'}]})
    assert.equal(sanitizeResults({query: 'cats', results: Array(20).fill(entry)}).results.length, 12)
    for (const input of [undefined, null, 'text', {}, {query: 'cats'}, {query: 'cats', results: {}}, {query: 'cats', results: []},
        {query: 'cats', results: [{...entry, video_id: 'bad'}]}, {query: 7, results: [entry]}, {query: 'x'.repeat(201), results: [entry]}]) {
        assert.equal(sanitizeResults(input), null)
    }
})
