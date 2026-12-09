import axios from 'axios';
import {readChatSseStream} from './sseParser.js';

// Get base URL relative to where the widget script is loaded from, or fallback to current origin
const getBaseUrl = () => {
    // If the widget is embedded in another site, we need the origin of the script tag
    if (typeof document !== 'undefined') {
        const script = document.querySelector('script[src*="widget.js"]');
        if (script && script.src) {
            try {
                const url = new URL(script.src);
                return `${url.origin}/api/siteiq/public/widget/v1`;
            } catch (e) {
                // Ignore parse error
            }
        }
        if (typeof window !== 'undefined' && window.location && window.location.origin) {
            return `${window.location.origin}/api/siteiq/public/widget/v1`;
        }
    }
    // Fallback
    return '/api/siteiq/public/widget/v1';
};

const createPublicApi = (chatbotId, apiKey) => {
    const baseURL = getBaseUrl();
    const instance = axios.create({
        baseURL,
        headers: {
            'X-Api-Key': apiKey,
            'Content-Type': 'application/json'
        }
    });

    return {
        // Fetch public config
        getChatbotConfig: () => instance.get(`/${chatbotId}/config`).then(res => res.data),
        
        // Mock session creation locally since backend doesn't require a dedicated session init endpoint
        createSession: () => Promise.resolve({ id: crypto.randomUUID() }),
        
        // SSE for streaming response using native fetch API to handle stream robustly
        streamMessage: (sessionId, content, email, onMessage, onError, onComplete) => {
            return new Promise(async (resolve, reject) => {
                const abortController = new AbortController();
                
                try {
                    const response = await fetch(`${baseURL}/${chatbotId}/chat`, {
                        method: 'POST',
                        headers: {
                            'X-Api-Key': apiKey,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({ sessionId, message: content, email: email || undefined }),
                        signal: abortController.signal
                    });

                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }

                    await readChatSseStream(response, {
                        onToken: (parsed) => onMessage?.(parsed.token || ''),
                        onDone: (parsed) => onComplete?.(parsed?.sources),
                    });
                    resolve();
                } catch (err) {
                    if (err.name === 'AbortError') {
                        console.log('Stream aborted by client');
                    } else {
                        console.error('Stream error:', err);
                        onError?.(err);
                        reject(err);
                    }
                }
            });
        },
        
        // Submit feedback for a message
        submitFeedback: (messageId, feedbackValue) => {
            return instance.post(`/${chatbotId}/feedback`, {
                messageId,
                feedback: feedbackValue
            });
        }
    };
};

export default createPublicApi;
