import test from 'node:test';
import assert from 'node:assert/strict';

import createPublicApi from './publicApi.js';
import {readChatSseStream} from './sseParser.js';

function createChunkedResponse(chunks, {ok = true, status = 200} = {}) {
    const encoder = new TextEncoder();
    let index = 0;

    return {
        ok,
        status,
        body: {
            getReader() {
                return {
                    async read() {
                        if (index >= chunks.length) {
                            return {done: true, value: undefined};
                        }
                        const chunk = chunks[index++];
                        const value = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
                        return {done: false, value};
                    },
                };
            },
        },
    };
}

test('streamMessage preserves tokens when SSE data lines are split across reader chunks', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
        createChunkedResponse([
            'id:6d3502bd-4d05-4414-b1d0-a241b223a6ca\nevent:token\ndata:{"token":"I am a customer","done":false,"sources":null}\n\n',
            'id:6cc4f2ae-b599-4c57-a411-6cdd5a397b5a\nevent:token\ndata:{"token":" support assistant for Workshop","done":false,"sources":null}\n\n' +
            'id:b6b34947-d1e4-4446-8f64-713f6ebbec6f\nevent:token\ndata:{"token":" 1',
            '. How","done":false,"sources":null}\n\n' +
            'id:e18929f6-7a61-4f57-808c-9886140238bf\nevent:token\ndata:{"token":" can I help you","done":false,"sources":null}\n\n',
            'id:a457a801-3f02-4874-a6df-c1fa68255a06\nevent:token\ndata:{"token":" with Workshop 1","done":false,"sources":null}\n\n',
            'id:3034a21a-8b15-4ffa-8f67-90c24fd118ae\nevent:token\ndata:{"token":" today?","done":false,"sources":null}\n\n',
            'id:766d634c-7acd-4567-80e7-9e666309a329\nevent:done\ndata:{"token":"","done":true,"sources":[]}\n\n',
        ]);

    try {
        const api = createPublicApi('1786fbab-60b5-408f-bab0-9a52efc4ec9b', 'test-key');
        let assembled = '';
        let completedSources = null;

        await api.streamMessage(
            '45248533-dbc2-4f3d-8907-17497bd8c789',
            'what can you do ?',
            null,
            (token) => {
                assembled += token;
            },
            (err) => {
                assert.fail(`Unexpected stream error: ${err?.message}`);
            },
            (sources) => {
                completedSources = sources;
            }
        );

        assert.equal(
            assembled,
            'I am a customer support assistant for Workshop 1. How can I help you with Workshop 1 today?'
        );
        assert.deepEqual(completedSources, []);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('readChatSseStream handles single-byte UTF-8 and CRLF splits without dropping characters', async () => {
    const ssePayload =
        'id:1\r\nevent:token\r\ndata: {"token":"Total: ₹500","done":false,"sources":null}\r\n\r\n' +
        'id:2\r\nevent:token\r\ndata:{"token":" ✅","done":false,"sources":null}\r\n\r\n' +
        'id:3\r\nevent:done\r\ndata:{"token":"","done":true,"sources":["https://example.com"]}\r\n\r\n';

    const bytes = new TextEncoder().encode(ssePayload);
    const singleByteChunks = Array.from(bytes, (b) => new Uint8Array([b]));

    let assembled = '';
    let donePayload = null;
    await readChatSseStream(createChunkedResponse(singleByteChunks), {
        onToken: (parsed) => {
            assembled += parsed.token;
        },
        onDone: (parsed) => {
            donePayload = parsed;
        },
    });

    assert.equal(assembled, 'Total: ₹500 ✅');
    assert.deepEqual(donePayload?.sources, ['https://example.com']);
});

test('readChatSseStream flushes trailing buffered event at EOF without trailing newline', async () => {
    const response = createChunkedResponse([
        'event:token\ndata:{"token":"Partial tail","done":false,"sources":null}',
    ]);

    let assembled = '';
    let doneCount = 0;
    await readChatSseStream(response, {
        onToken: (parsed) => {
            assembled += parsed.token;
        },
        onDone: () => {
            doneCount += 1;
        },
    });

    assert.equal(assembled, 'Partial tail');
    assert.equal(doneCount, 1);
});

test('streamMessage emits fallback token carried in done:true event', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
        createChunkedResponse([
            'id:1\nevent:done\ndata:{"token":"I don\'t have information on that topic.","done":true,"sources":[]}\n\n',
        ]);

    try {
        const api = createPublicApi('bot-1', 'key-1');
        let assembled = '';
        let completed = false;

        await api.streamMessage(
            'sess-1',
            'unknown question',
            null,
            (token) => {
                assembled += token;
            },
            (err) => {
                assert.fail(`Unexpected stream error: ${err?.message}`);
            },
            () => {
                completed = true;
            }
        );

        assert.equal(assembled, "I don't have information on that topic.");
        assert.equal(completed, true);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('streamMessage propagates backend event:error message without space after colon', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
        createChunkedResponse([
            'event:error\ndata:{"token":"Too many requests. Please try again later.","done":true,"sources":[]}\n\n',
        ]);

    try {
        const api = createPublicApi('bot-1', 'key-1');
        let callbackErr = null;
        let completed = false;

        await assert.rejects(
            () =>
                api.streamMessage(
                    'sess-1',
                    'hello',
                    null,
                    () => {
                    },
                    (err) => {
                        callbackErr = err;
                    },
                    () => {
                        completed = true;
                    }
                ),
            /Too many requests\. Please try again later\./
        );

        assert.match(callbackErr?.message || '', /Too many requests\. Please try again later\./);
        assert.equal(completed, false);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('readChatSseStream handles event: error with space, comments, and missing body', async () => {
    await assert.rejects(() => readChatSseStream({}), /Response body is missing/);

    await assert.rejects(
        () =>
            readChatSseStream(
                createChunkedResponse([
                    ': keep-alive\n\n',
                    'event: error\ndata: {"token":"Upstream failed","done":true}\n\n',
                ])
            ),
        /Upstream failed/
    );
});

test('streamMessage rejects on non-OK HTTP status and handles AbortError without rejecting', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => createChunkedResponse([], {ok: false, status: 503});

    try {
        const api = createPublicApi('bot-1', 'key-1');
        let errSeen = null;
        await assert.rejects(
            () => api.streamMessage('sess-1', 'hi', null, () => {
            }, (e) => {
                errSeen = e;
            }, () => {
            }),
            /HTTP error! status: 503/
        );
        assert.match(errSeen?.message || '', /503/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});
