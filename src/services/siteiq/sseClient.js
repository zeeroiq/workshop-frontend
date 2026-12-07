import {authService} from '../authService';
import {readChatSseStream} from '../../widget/sseParser.js';

const API_BASE_URL = import.meta.env.VITE_APP_API_URL || '';

export const openScrapeProgressStream = (chatbotId, jobId, { onProgress, onComplete, onError }) => {
    const token = authService.getToken();
    let hasReconnected = false;
    let es = null;

    const connect = () => {
        if (es) {
            es.close();
        }
        
        const url = `${API_BASE_URL}/chatbots/${chatbotId}/scrape/${jobId}/status?token=${encodeURIComponent(token)}`;
        es = new EventSource(url);

        es.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.status === 'COMPLETED' || data.status === 'ERROR') {
                    onComplete?.(data);
                    es.close();
                } else {
                    onProgress?.(data);
                }
            } catch (e) {
                console.warn('[SiteIQ] Error parsing SSE message', e);
            }
        };

        es.onerror = (err) => {
            if (!hasReconnected) {
                hasReconnected = true;
                console.warn('[SiteIQ] SSE connection dropped, retrying in 3s...');
                setTimeout(connect, 3000);
            } else {
                onError?.(err);
                es.close();
            }
        };
    };

    connect();

    return () => {
        if (es) {
            es.close();
        }
    };
};

export const openChatStream = (chatbotId, apiKey, body, { onToken, onDone, onError }) => {
    const controller = new AbortController();
    const url = `${API_BASE_URL}/siteiq/public/widget/v1/${chatbotId}/chat`;

    fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Api-Key': apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
    }).then(async (res) => {
        if (!res.ok) {
            throw new Error(`HTTP error! status: ${res.status}`);
        }

        await readChatSseStream(res, {onToken, onDone});
    }).catch(err => {
        if (err.name !== 'AbortError') {
            onError?.(err);
        }
    });

    return controller;
};
