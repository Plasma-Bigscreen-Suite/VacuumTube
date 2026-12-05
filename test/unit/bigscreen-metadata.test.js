const test = require('node:test')
const assert = require('node:assert/strict')
const {MetadataCache} = require('../../src/preload/util/bigscreen-metadata')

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
