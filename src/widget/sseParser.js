/**
 * Reads an SSE response stream from the SiteIQ chat endpoint while buffering
 * incomplete lines and multi-byte UTF-8 sequences across ReadableStream chunks.
 *
 * @param {Response} response Fetch Response containing an SSE body stream.
 * @param {{ onToken?: (payload: { token?: string, done?: boolean, sources?: string[] | null }) => void, onDone?: (payload: { token?: string, done?: boolean, sources?: string[] | null }) => void }} handlers
 */
export async function readChatSseStream(response, {onToken, onDone} = {}) {
    if (!response?.body) {
        throw new Error('Response body is missing');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let eventName = 'message';
    let dataLines = [];
    let completed = false;

    const dispatchEvent = () => {
        if (dataLines.length === 0) {
            eventName = 'message';
            return false;
        }

        const rawData = dataLines.join('\n').trim();
        const currentEvent = eventName;
        eventName = 'message';
        dataLines = [];

        if (!rawData || rawData === '[DONE]') {
            return false;
        }

        let parsed;
        try {
            parsed = JSON.parse(rawData);
        } catch (err) {
            console.error('Error parsing SSE data', err, rawData);
            return false;
        }

        if (currentEvent === 'error') {
            throw new Error(parsed?.token || 'Server returned stream error event');
        }

        if (typeof parsed?.token === 'string' && parsed.token.length > 0) {
            onToken?.(parsed);
        }

        if (parsed?.done) {
            completed = true;
            onDone?.(parsed);
            return true;
        }

        return false;
    };

    const processLine = (line) => {
        if (line === '') {
            return dispatchEvent();
        }
        if (line.startsWith(':')) {
            return false;
        }
        if (line.startsWith('event:')) {
            eventName = line.slice(6).trim() || 'message';
            return false;
        }
        if (line.startsWith('data:')) {
            const payload = line[5] === ' ' ? line.slice(6) : line.slice(5);
            dataLines.push(payload);
        }
        return false;
    };

    try {
        while (true) {
            const {value, done} = await reader.read();
            if (value) {
                buffer += decoder.decode(value, {stream: true});
                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() ?? '';

                for (const line of lines) {
                    if (processLine(line)) {
                        await reader.cancel?.().catch(() => {
                        });
                        return;
                    }
                }
            }

            if (done) {
                break;
            }
        }

        buffer += decoder.decode();
        if (buffer.length > 0) {
            for (const line of buffer.split(/\r\n|\r|\n/)) {
                if (processLine(line)) {
                    return;
                }
            }
        }

        if (dispatchEvent()) {
            return;
        }

        if (!completed) {
            onDone?.({token: '', done: true, sources: []});
        }
    } finally {
        reader.releaseLock?.();
    }
}
