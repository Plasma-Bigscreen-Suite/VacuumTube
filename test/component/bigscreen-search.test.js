// The search observer behind the real response modifiers of the page: src/preload/util/xhrModifiers.js
// with the ad, DeArrow and Shorts modules, started in the order src/preload/index.js starts them.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {videoId, videoTile, shelf, searchResponse, waitFor, loadRenderer} = require('../support/fakes')

const PRELOAD = path.resolve(__dirname, '../../src/preload')
const XHR = path.join(PRELOAD, 'util/xhrModifiers.js')
const MODULES = ['adblock', 'bigscreen-bridge', 'dearrow', 'hide-shorts'] // sorted, as readdir returns them

// The parts of the browser's XMLHttpRequest that xhrModifiers.js wraps.
class PageRequest extends EventTarget {
    readyState = 0
    status = 0
    responseType = ''
    #text = ''
    get responseText() { return this.#text }
    get response() { return this.#text }
    open() { this.readyState = 1 }
    send(body) { this.sent = body }
    answer(text) {
        this.#text = text
        this.readyState = 4
        this.status = 200
        this.dispatchEvent(new Event('load'))
    }
}

function loadPage(t, config) {
    const loaded = () => Object.keys(require.cache).filter((file) => file.startsWith(PRELOAD + path.sep))
    const forget = () => { for (const file of loaded()) delete require.cache[file] }
    forget()
    t.after(forget)
    const order = []
    const saved = globalThis.window
    globalThis.window = {XMLHttpRequest: PageRequest}
    const page = globalThis.window
    const xhrModifiers = require(XHR)
    globalThis.window = saved
    const add = xhrModifiers.addResponseModifier
    let current = null
    xhrModifiers.addResponseModifier = (modifier) => { order.push(current); add(modifier) }
    const renderer = loadRenderer(t, {viaModule: true, xhrModifiers})
    renderer.ipcRenderer.sendSync = () => config
    // DeArrow asks its server for better titles: answer without a network.
    t.mock.method(globalThis, 'fetch', async () => ({status: 200, ok: true,
        json: async () => ({videoDuration: 10, titles: [{title: 'Better title', locked: true}]})}))
    const modules = MODULES.map((name) => [name, name === 'bigscreen-bridge' ? renderer.start : require(path.join(PRELOAD, 'modules', name))])
    for (const [name, start] of modules) { current = name; start() }
    current = 'after start'
    return {renderer, order, XMLHttpRequest: page.XMLHttpRequest}
}

test('results are read after the ad, DeArrow and Shorts modifiers ran', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const errors = t.mock.method(console, 'error', () => {})
    const {renderer, order, XMLHttpRequest} = loadPage(t, {adblock: true, dearrow: true, hide_shorts: true})
    await Promise.resolve()
    assert.deepEqual(order, ['adblock', 'dearrow', 'hide-shorts', 'after start'])
    renderer.page.hash = '#/search'
    const xhr = new XMLHttpRequest()
    let shown = null
    xhr.addEventListener('load', () => { shown = JSON.parse(xhr.responseText) })
    xhr.open('POST', '/youtubei/v1/search?prettyPrint=false')
    xhr.send('{"query":"cats"}')
    assert.equal(xhr.sent, '{"query":"cats"}')
    const tile = videoTile(videoId(1), 'Original title', 'Channel')
    tile.tileRenderer.header = {tileHeaderRenderer: {thumbnail: {thumbnails: [{url: 'original'}]}}}
    xhr.answer(JSON.stringify(searchResponse(shelf({adSlotRenderer: {}}, tile))))
    await waitFor(() => shown, 'the response in the page')
    // The list has what the page got: the ad slot is gone and the title is DeArrow's.
    const items = shown.contents.sectionListRenderer.contents[0].shelfRenderer.content.horizontalListRenderer.items
    assert.deepEqual(items.map((item) => item.tileRenderer.metadata.tileMetadataRenderer.title.simpleText), ['Better title'])
    assert.deepEqual((await renderer.command({id: 'l', command: 'list_results'})).result,
        {query: 'cats', results: [{video_id: videoId(1), title: 'Better title', channel: 'Channel'}]})
    // xhrModifiers reports a modifier that throws and carries on: none did.
    assert.equal(errors.mock.callCount(), 0)
})

test('the observer never rewrites a response, whether it can use it or not', async (t) => {
    t.mock.timers.enable({apis: ['setInterval']})
    const errors = t.mock.method(console, 'error', () => {})
    const {renderer, XMLHttpRequest} = loadPage(t, {})
    await Promise.resolve()
    renderer.page.hash = '#/search'
    // Spacing that JSON.stringify would not write, so a parsed and rewritten response is noticed.
    const usable = JSON.stringify(searchResponse(shelf(videoTile(videoId(1), 'One', 'Channel'))), null, 3) + '\n'
    for (const [text, offered] of [['{ "contents" :  {"newRenderer": { } } }\n', false], ['not json', false], [usable, true]]) {
        const xhr = new XMLHttpRequest()
        let shown = null
        xhr.onload = () => { shown = xhr.responseText }
        xhr.open('POST', '/youtubei/v1/search')
        xhr.send('{"query":"cats"}')
        xhr.answer(text)
        await waitFor(() => shown, 'the response in the page')
        assert.equal(shown, text)
        assert.equal(renderer.lastState().capabilities.includes('search_results'), offered)
    }
    assert.equal(errors.mock.callCount(), 0)
})
