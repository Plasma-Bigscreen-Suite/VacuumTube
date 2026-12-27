const test = require('node:test')
const assert = require('node:assert/strict')
const {MetadataCache} = require('../../src/preload/util/bigscreen-metadata')
const {videoId, videoTile, shelf, searchResponse} = require('../support/fakes')

const VIDEO = 'M7lc1UVf-VE'

function watchNext(renderer, id = VIDEO) {
    return {currentVideoEndpoint: {watchEndpoint: {videoId: id}},
        contents: {singleColumnWatchNextResults: {results: {results: {contents: [{itemSectionRenderer: {contents: [renderer]}}]}}}}}
}

test('title cache matches IDs and observes public fields without mutating responses', () => {
    const cache = new MetadataCache()
    const response = {videoDetails: {videoId: VIDEO, title: 'Actual title'}, streamingData: {secret: 'never retained'}}
    const before = JSON.stringify(response)
    cache.observe(response)
    assert.equal(cache.get(VIDEO), 'Actual title')
    assert.equal(JSON.stringify(response), before)
    assert.equal(cache.get('other-video'), '')
    cache.observe(watchNext({videoMetadataRenderer: {title: {runs: [{text: 'Updated '}, {text: 'title'}]}}}))
    assert.equal(cache.get(VIDEO), 'Updated title')
    assert.equal(JSON.stringify([...cache.titles]).includes('secret'), false)
})

test('titles are read from nested player responses and every title shape', () => {
    const cache = new MetadataCache()
    cache.observe({playerResponse: {videoDetails: {videoId: VIDEO, title: 'Nested'}}})
    assert.equal(cache.get(VIDEO), 'Nested')
    cache.observe(watchNext({musicWatchMetadataRenderer: {title: {simpleText: 'Simple'}}}))
    assert.equal(cache.get(VIDEO), 'Simple')
    cache.observe(watchNext({videoMetadataRenderer: {title: 'Plain'}}))
    assert.equal(cache.get(VIDEO), 'Plain')
    cache.observe(watchNext({videoMetadataRenderer: {title: {runs: [{text: 'Kept'}, {text: 7}, {}]}}}))
    assert.equal(cache.get(VIDEO), 'Kept')
})

test('unusable titles, IDs and response shapes leave the cache unchanged', () => {
    const cache = new MetadataCache()
    cache.remember(VIDEO, 'First')
    cache.remember('bad id', 'Title')
    cache.remember(42, 'Title')
    cache.remember(VIDEO, '   ')
    cache.remember(VIDEO, 42)
    cache.observe(null)
    cache.observe({contents: {singleColumnWatchNextResults: {results: {results: {contents: 'no list'}}}}})
    cache.observe({currentVideoEndpoint: {watchEndpoint: {videoId: VIDEO}},
        contents: {singleColumnWatchNextResults: {results: {results: {contents: [null, {itemSectionRenderer: {contents: 'no list'}},
            {itemSectionRenderer: {contents: [null, {compactVideoRenderer: {title: 'Other'}}]}}]}}}}})
    cache.observe(watchNext({videoMetadataRenderer: {title: {unknown: true}}}))
    cache.observe(watchNext({videoMetadataRenderer: {}}))
    assert.deepEqual([...cache.titles], [[VIDEO, 'First']])
})

test('the cache keeps the 64 most recently seen titles, each at most 2048 characters', () => {
    const cache = new MetadataCache()
    const id = (index) => `video-${String(index).padStart(5, '0')}`
    for (let index = 0; index < 64; index++) cache.remember(id(index), `Title ${index}`)
    cache.remember(id(0), 'Seen again')
    cache.remember(id(64), 'T'.repeat(5000))
    assert.equal(cache.titles.size, 64)
    assert.equal(cache.get(id(1)), '')
    assert.equal(cache.get(id(0)), 'Seen again')
    assert.equal(cache.get(id(64)).length, 2048)
})

test('search query verification observes only the public query of actual search requests', () => {
    const cache = new MetadataCache()
    cache.observeRequest('/youtubei/v1/player', '{"query":"ignored"}')
    assert.equal(cache.searchQuery, null)
    const body = '{"query":"KDE Bigscreen","private":"not retained"}'
    cache.observeRequest('/youtubei/v1/search?key=unused', body)
    assert.equal(cache.searchQuery, 'KDE Bigscreen')
    assert.equal(JSON.stringify(cache).includes('not retained'), false)
})

test('search requests with unusable bodies keep the last observed query', () => {
    const cache = new MetadataCache()
    cache.observeRequest('https://www.youtube.com/youtubei/v1/search', '{"query":"first"}')
    cache.observeRequest('/youtubei/v1/search', {query: 'object body'})
    cache.observeRequest('/youtubei/v1/search', 'not json')
    cache.observeRequest('/youtubei/v1/search', JSON.stringify({query: 'x'.repeat(201)}))
    cache.observeRequest('/youtubei/v1/search', JSON.stringify({query: 7}))
    cache.observeRequest('/youtubei/v1/search', JSON.stringify({query: 'big', padding: 'x'.repeat(1048576)}))
    cache.observeRequest('http://[bad', '{"query":"bad url"}')
    assert.equal(cache.searchQuery, 'first')
})

const SEARCH = '/youtubei/v1/search?prettyPrint=false'

// Sends one search and feeds its response back; returns the cache.
function search(response, {cache = new MetadataCache(), body = '{"query":"cats"}', url = SEARCH} = {}) {
    cache.observeRequest(url, body)
    cache.observeResponse(url, typeof response === 'string' ? response : JSON.stringify(response), body)
    return cache
}

const ids = (cache) => cache.results.map((result) => result.video_id)

test('search results are listed in response order across shelves and grids', () => {
    const cache = search(searchResponse(
        shelf(videoTile(videoId(3), 'Third', 'Channel C'), videoTile(videoId(1), 'First', 'Channel A')),
        {gridRenderer: {items: [videoTile(videoId(2), 'Second', 'Channel B')]}}))
    assert.deepEqual(cache.results, [
        {video_id: videoId(3), title: 'Third', channel: 'Channel C'},
        {video_id: videoId(1), title: 'First', channel: 'Channel A'},
        {video_id: videoId(2), title: 'Second', channel: 'Channel B'}])
})

test('at most twelve results are kept', () => {
    const tiles = Array.from({length: 20}, (_, index) => videoTile(videoId(index), `Title ${index}`, 'Channel'))
    assert.deepEqual(ids(search(searchResponse(shelf(...tiles.slice(0, 7)), shelf(...tiles.slice(7))))),
        Array.from({length: 12}, (_, index) => videoId(index)))
})

test('entries that are not plain videos are skipped', () => {
    const video = videoTile(videoId(1), 'Video', 'Channel')
    const typed = (contentType) => videoTile(videoId(2), 'Other', 'Channel', {contentType})
    assert.deepEqual(ids(search(searchResponse(
        {shelfHeaderRenderer: {title: {simpleText: 'Header'}}},
        {adSlotRenderer: {content: videoTile(videoId(3), 'Ad', 'Advertiser')}},
        shelf(typed('TILE_CONTENT_TYPE_CHANNEL'), typed('TILE_CONTENT_TYPE_PLAYLIST'), typed('TILE_CONTENT_TYPE_SHORTS'),
            typed(undefined), {adSlotRenderer: videoTile(videoId(4), 'Ad', 'Advertiser')}, {compactVideoRenderer: {videoId: videoId(5)}},
            videoTile(videoId(6), 'Short', 'Channel', {onSelectCommand: {reelWatchEndpoint: {videoId: videoId(6)}}}),
            null, 7, 'text', video)))), [videoId(1)])
})

test('invalid IDs are dropped and the watch endpoint stands in for a missing one', () => {
    const watch = (contentId, id) => videoTile(contentId, 'Title', 'Channel', {onSelectCommand: {watchEndpoint: {videoId: id}}})
    assert.deepEqual(ids(search(searchResponse(shelf(
        videoTile('short', 'Bad', 'Channel'), videoTile(42, 'Bad', 'Channel'), videoTile(videoId(1) + 'x', 'Bad', 'Channel'),
        watch(undefined, 'javascript:1'), watch(undefined, videoId(2)), watch(videoId(3), videoId(4)))))), [videoId(2), videoId(3)])
})

test('titles and channels lose control characters and are capped at 200 characters', () => {
    const [first, second, third] = search(searchResponse(shelf(
        videoTile(videoId(1), 'A\u0000B\nC\u007f\u009b', '\u001bChannel\t'),
        videoTile(videoId(2), 'T'.repeat(500), 'C'.repeat(500)),
        videoTile(videoId(3), 'T'.repeat(199) + '\u{1f600}', 'Channel')))).results
    assert.deepEqual(first, {video_id: videoId(1), title: 'ABC', channel: 'Channel'})
    assert.deepEqual([second.title.length, second.channel.length], [200, 200])
    // A character that does not fit is dropped whole, not cut into half a surrogate pair.
    assert.equal(third.title, 'T'.repeat(199))
})

test('a video without a readable title or channel keeps its place', () => {
    const bare = videoTile(videoId(1), 'Title', 'Channel')
    delete bare.tileRenderer.metadata
    const odd = videoTile(videoId(2), 'Title', 'Channel')
    odd.tileRenderer.metadata.tileMetadataRenderer = {title: {runs: [null, {text: 'Runs'}]}, lines: 'no list'}
    assert.deepEqual(search(searchResponse(shelf(bare, odd))).results,
        [{video_id: videoId(1), title: '', channel: ''}, {video_id: videoId(2), title: 'Runs', channel: ''}])
})

test('an unknown response shape gives an empty list and never throws', () => {
    for (const response of ['not json', '', 'null', '[]', {}, {contents: null}, {contents: 'text'},
        {contents: {sectionListRenderer: null}}, {contents: {sectionListRenderer: {contents: {a: 1}}}},
        {contents: {newRenderer: {items: [videoTile(videoId(1), 'Title', 'Channel')]}}},
        searchResponse(null, {shelfRenderer: null}, {shelfRenderer: {content: null}}, shelf({tileRenderer: null}))]) {
        assert.deepEqual(search(response).results, [], JSON.stringify(response))
    }
})

test('the walk is limited in depth and in the number of nodes', () => {
    let deep = videoTile(videoId(1), 'Title', 'Channel')
    for (let level = 0; level < 500; level++) deep = {shelfRenderer: {content: deep}}
    assert.deepEqual(search(searchResponse(deep)).results, [])
    const filler = Array.from({length: 5000}, () => ({}))
    assert.deepEqual(search(searchResponse(shelf(...filler, videoTile(videoId(1), 'Title', 'Channel')))).results, [])
})

test('a continuation is refused before the first response and does not replace the search', () => {
    const cache = new MetadataCache()
    const response = (id) => JSON.stringify(searchResponse(shelf(videoTile(videoId(id), 'Title', 'Channel'))))
    const continuation = '{"query":"cats","continuation":"t"}'
    cache.observeRequest(SEARCH, '{"query":"cats"}')
    cache.observeRequest(SEARCH, continuation)
    assert.equal(cache.observeResponse(SEARCH, response(2), continuation), false)
    assert.deepEqual(cache.results, [])
    assert.equal(cache.observeResponse(SEARCH, response(1), '{"query":"cats"}'), true)
    assert.deepEqual(ids(cache), [videoId(1)])
})

test('a response belongs to its own request, not to any request with the same query', () => {
    const cache = new MetadataCache()
    const response = (id) => JSON.stringify(searchResponse(shelf(videoTile(videoId(id), 'Title', 'Channel'))))
    const older = '{"query":"cats","params":"a"}'
    const newer = '{"query":"cats","params":"b"}'
    cache.observeRequest(SEARCH, older)
    cache.observeRequest(SEARCH, '{"query":"dogs"}')
    cache.observeRequest(SEARCH, newer)
    assert.equal(cache.observeResponse(SEARCH, response(1), older), false)
    assert.deepEqual(cache.results, [])
    assert.equal(cache.observeResponse(SEARCH, response(2), newer), true)
    assert.equal(cache.observeResponse(SEARCH, response(1), older), false)
    assert.deepEqual(ids(cache), [videoId(2)])
})

test('only the first response of a search fills the list', () => {
    const cache = search(searchResponse(shelf(videoTile(videoId(1), 'First', 'Channel'))))
    const next = searchResponse(shelf(videoTile(videoId(2), 'Later', 'Channel')))
    search(next, {cache, body: '{"continuation":"token"}'})
    search(next, {cache, body: '{"query":"cats","continuation":"token"}'})
    cache.observeResponse(SEARCH, JSON.stringify(next), '{"query":"cats"}')
    assert.deepEqual(ids(cache), [videoId(1)])
    assert.equal(cache.searchQuery, 'cats')
})

test('a new search request clears the list, also when its query cannot be read', () => {
    for (const body of ['{"query":"dogs"}', '{"query":"cats"}', '{"query":7}', 'not json', undefined]) {
        const cache = search(searchResponse(shelf(videoTile(videoId(1), 'First', 'Channel'))))
        cache.observeRequest(SEARCH, body)
        assert.deepEqual(cache.results, [], String(body))
    }
    const cache = search(searchResponse(shelf(videoTile(videoId(1), 'First', 'Channel'))))
    cache.observeRequest('/youtubei/v1/player', '{"query":"dogs"}')
    assert.deepEqual(ids(cache), [videoId(1)])
})

test('a late response of an earlier search or of another request is ignored', () => {
    const cache = new MetadataCache()
    const response = JSON.stringify(searchResponse(shelf(videoTile(videoId(1), 'First', 'Channel'))))
    cache.observeRequest(SEARCH, '{"query":"cats"}')
    cache.observeRequest(SEARCH, '{"query":"dogs"}')
    assert.equal(cache.observeResponse(SEARCH, response, '{"query":"cats"}'), false)
    assert.equal(cache.observeResponse('/youtubei/v1/browse', response, '{"query":"dogs"}'), false)
    assert.equal(cache.observeResponse(SEARCH, response), false)
    assert.deepEqual(cache.results, [])
    assert.equal(cache.observeResponse(SEARCH, response, '{"query":"dogs"}'), true)
    assert.deepEqual(ids(cache), [videoId(1)])
    cache.clearResults()
    assert.deepEqual(cache.results, [])
    // Leaving also gives up a response that is still on its way.
    cache.observeRequest(SEARCH, '{"query":"dogs"}')
    cache.clearResults()
    assert.equal(cache.observeResponse(SEARCH, response, '{"query":"dogs"}'), false)
})
