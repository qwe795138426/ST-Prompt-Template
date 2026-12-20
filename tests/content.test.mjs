import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceMap, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const source = readFileSync(new URL('../src/modules/handler.ts', import.meta.url), 'utf8');
const code = stripTypeScriptTypes(source.slice(source.indexOf('async function handleGenerateAfter'), source.indexOf('async function handleMessageRender')));

function fixture({ before = '', after = '', loader = true, inject = false, failAt = '' } = {}) {
    const calls = [], world = [], cleanup = [], sent = [];
    const scope = {
        settings: { enabled: true, sandbox: true, cache_enabled: 1, generate_loader_enabled: loader, inject_loader_enabled: inject },
        _: { isArray: Array.isArray, isString: x => typeof x === 'string' },
        console: { log() {}, error() {}, debug() {} }, main_api: 'textgenerationwebui',
        STATE: { isInPlace: false }, generateBefore: before, generateType: 'normal', isDryRun: false, runID: 1,
        deactivateRegex() {}, deactivateActivateWorldInfo() {}, deactivatePromptInjection() {},
        getEnabledWorldInfoEntries: async () => [], getCurrentChatId: () => 'synthetic', prepareContext: async (_, env) => env,
        FunctionSandbox: class { destroy() { cleanup.push('destroy'); } }, setForceOutlet: value => cleanup.push(value ?? true),
        applyRegex: (_, text, options) => `${options.role}:${text}`,
        async evalTemplateHandler(text, env, title, { options, sandbox }) {
            calls.push([text, env.generateType, title, options.filename, options.cache, !!sandbox]);
            if (failAt === 'template') throw Error('template');
            if (text.endsWith(':null')) return null;
            return text.toUpperCase();
        },
        async evaluateWIEntities(_, options) {
            world.push([options.comment, options.buffer, Object.hasOwn(options, 'sandbox')]);
            if (failAt === 'world') throw Error('world');
            if (options.comment === '[GENERATE:AFTER]') return after;
            return options.comment.endsWith(':BEFORE]') ? '<' : '>';
        },
        async handleInjectPrompt(chat) {
            if (failAt === 'inject') throw Error('inject');
            return [...chat, { role: 'system', content: 'injected' }];
        },
        applyOutletPromptsInjected: text => `(${text})`, checkAndSave: async () => cleanup.push('save'),
        updateTokens: (...args) => sent.push(args),
    };
    const api = Function(...Object.keys(scope), `'use strict';\n${code}\nreturn { handleGenerateAfter, handleChatCompletionReady };`)(...Object.values(scope));
    return { ...api, calls, world, cleanup, sent, scope };
}

const text = value => ({ type: 'text', text: value });
const image = { type: 'image', image_url: { url: 'synthetic' } };

test('plain and multipart messages retain per-message BEFORE, per-part AFTER, buffer order and sandbox distinction', async () => {
    const f = fixture({ inject: true });
    const data = { type: 'swipe', messages: [
        { role: 'user', content: '' },
        { role: 'assistant', content: [image, text('a'), text(''), text('null'), text('b')] },
        { role: 'system', content: [image] },
    ] };
    await f.handleChatCompletionReady(data);
    assert.deepEqual(data.messages.map(m => m.content), ['(<USER:>)', [image, text('(<ASSISTANT:A>)'), text('()'), text('(null)'), text('(<ASSISTANT:B>)')], [image], '(injected)']);
    assert.deepEqual(f.calls, [['user:', 'swipe', 'message #1(user)', 'generate/synthetic/0', true, true],
        ...['a', 'null', 'b'].map(part => [`assistant:${part}`, 'swipe', 'message #2(assistant)', 'generate/synthetic/1', true, true])]);
    const buffer = '<USER:><ASSISTANT:A><ASSISTANT:B>';
    assert.deepEqual(f.world, [
        ['[GENERATE:0:BEFORE]', '', false], ['[GENERATE:0:AFTER]', '<USER:', false],
        ['[GENERATE:1:BEFORE]', '<USER:>', false], ['[GENERATE:1:AFTER]', '<USER:><ASSISTANT:A', true],
        ['[GENERATE:1:AFTER]', '<USER:><ASSISTANT:A><null', true], ['[GENERATE:1:AFTER]', '<USER:><ASSISTANT:A><ASSISTANT:B', true],
        ['[GENERATE:2:BEFORE]', buffer, false], ['[GENERATE:AFTER]', buffer, true],
    ]);
    assert.deepEqual(f.sent, [[buffer, 'send']]);
    assert.deepEqual(f.cleanup, [true, 'destroy', false, 'save']);
});

test('plain prompt, dry run, loader off, null result and non-text parts', async () => {
    const f = fixture({ loader: false });
    const data = { prompt: 'abc' };
    await f.handleGenerateAfter(data, true);
    assert.equal(f.calls.length, 0);
    await f.handleGenerateAfter(data, false);
    assert.equal(data.prompt, '(:ABC)');
    const messages = [{ role: 'user', content: 'null' }, { role: 'assistant', content: [image, text('')] }];
    await f.handleChatCompletionReady({ messages });
    assert.equal(messages[0].content, '(null)');
    assert.equal(messages[1].content[0], image);
    assert.deepEqual(messages[1].content[1], text('()'));
    assert.deepEqual(f.world, []);
});

test('global loaders target the first and last text, never an attachment or another message', async () => {
    const f = fixture({ before: 'BEGIN', after: 'END' });
    const messages = [{ role: 'user', content: [image, text('a')] }, { role: 'assistant', content: [text('b'), image] }];
    await f.handleChatCompletionReady({ messages });
    assert.deepEqual(messages[0].content, [image, text('(BEGIN<USER:A>)')]);
    assert.deepEqual(messages[1].content, [text('(<ASSISTANT:B>END)'), image]);
    assert.deepEqual(Object.keys(image), ['type', 'image_url']);
});

test('an attachment-only boundary rejects a nonempty injection, without adding text to the image', async () => {
    const f = fixture({ after: 'END' });
    await assert.rejects(f.handleChatCompletionReady({ messages: [{ role: 'user', content: [image] }] }), /No text part/);
    assert.deepEqual(Object.keys(image), ['type', 'image_url']);
    assert.deepEqual(f.cleanup, [true, 'destroy', false]);
});

// Execute the actual minified handler, not a second transpilation of the TS fixture.
// Resolve its minified host bindings from the production source map, never by fixed short names.
test('production map embeds this handler and its bundled conversion handles mixed messages', async () => {
    const bundle = readFileSync(new URL('../dist/index.js', import.meta.url), 'utf8');
    const payload = JSON.parse(readFileSync(new URL('../dist/index.js.map', import.meta.url), 'utf8'));
    const file = payload.sources.findIndex(name => name.endsWith('/src/modules/handler.ts'));
    assert.ok(file >= 0);
    assert.ok(payload.sourcesContent[file] === source, 'production handler is stale');
    const map = new SourceMap(payload);
    const start = bundle.lastIndexOf('async function ', bundle.indexOf('start generate after '));
    const end = bundle.indexOf('async function ', bundle.indexOf('Error processing prompt:', start));
    assert.ok(start >= 0 && end > start);
    const fn = bundle.slice(start, end);
    const f = fixture({ before: 'BEGIN', after: 'END' });
    const bindings = { console: f.scope.console };
    for (const match of fn.matchAll(/[a-zA-Z_$][\w$]*/g)) {
        const pos = start + match.index;
        const { generatedColumn, name, originalSource } = map.findEntry(0, pos);
        if (generatedColumn !== pos || originalSource !== payload.sources[file]) continue;
        if (name === '_objectSpread') bindings[match[0]] = Object.assign;
        else if (name === 'getCurrentChatId') bindings[match[0]] = { getCurrentChatId: f.scope.getCurrentChatId };
        else if (Object.hasOwn(f.scope, name)) bindings[match[0]] = f.scope[name];
    }
    const run = Function(...Object.keys(bindings), `'use strict'; return (${fn});`)(...Object.values(bindings));
    const messages = await run([{ role: 'user', content: 'x' }, { role: 'system', content: [image, text('y')] }]);
    assert.deepEqual(messages.map(m => m.content), ['(BEGIN<USER:X>)', [image, text('(<SYSTEM:Y>END)')]]);
    assert.deepEqual(f.cleanup, [true, 'destroy', false, 'save']);
});

for (const failAt of ['template', 'world', 'inject']) test(`${failAt} failure propagates and releases the sandbox without saving`, async () => {
    const f = fixture({ failAt, inject: true });
    await assert.rejects(f.handleChatCompletionReady({ messages: [{ role: 'user', content: [text('x')] }] }), new RegExp(failAt));
    assert.deepEqual(f.cleanup, [true, 'destroy', false]);
    assert.deepEqual(f.sent, []);
});
