// Lint for the fork-owned Bigscreen Bridge files and their tests only. Upstream VacuumTube code
// is neither linted nor reformatted here, so merges from upstream stay conflict-free.
// Run from the repository root with the paths, as CI does:
//   bigscreen/tooling/node_modules/.bin/eslint -c bigscreen/tooling/eslint.config.mjs \
//     src/bridge-*.js src/preload/modules/bigscreen-bridge.js src/preload/util/bigscreen-*.js \
//     scripts/build-bridge-asar.cjs test/unit test/component test/integration test/support
import js from '@eslint/js'
import globals from 'globals'

export default [
    {
        basePath: '../..',
        files: [
            'src/bridge-control.js',
            'src/bridge-electron.js',
            'src/bridge-protocol.js',
            'src/preload/modules/bigscreen-bridge.js',
            'src/preload/util/bigscreen-*.js',
            'scripts/build-bridge-asar.cjs',
            'test/unit/**/*.js',
            'test/component/**/*.js',
            'test/integration/**/*.js',
            'test/support/**/*.js',
        ],
        ...js.configs.recommended,
        languageOptions: {ecmaVersion: 2025, sourceType: 'commonjs', globals: {...globals.node}},
    },
    {
        // The preload runtime runs in the Leanback page.
        basePath: '../..',
        files: ['src/preload/util/bigscreen-runtime.js'],
        languageOptions: {globals: {...globals.browser}},
    },
]
