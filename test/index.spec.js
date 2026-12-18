import { SELF } from 'cloudflare:test';
import { describe, it, expect, vi, afterEach } from 'vitest';
import worker from '../src';

// These cover request handling that runs before the Worker reads KV or calls
// a model, so they need no network and no API keys.
const URL = 'http://example.com';
const ORIGIN = 'https://cordovank.github.io';

function post(body) {
	return SELF.fetch(URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: typeof body === 'string' ? body : JSON.stringify(body),
	});
}

describe('portfolio chat worker', () => {
	it('answers CORS preflight for the portfolio origin', async () => {
		const res = await SELF.fetch(URL, { method: 'OPTIONS' });
		expect(res.status).toBe(200);
		expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
		expect(res.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS');
	});

	it('rejects GET with 405', async () => {
		const res = await SELF.fetch(URL);
		expect(res.status).toBe(405);
		expect(await res.json()).toEqual({ error: 'Method not allowed' });
	});

	it('rejects a body that is not JSON', async () => {
		const res = await post('not json');
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'Invalid JSON body' });
	});

	it('rejects a missing or blank message', async () => {
		for (const body of [{}, { message: '   ' }, { message: 42 }]) {
			const res = await post(body);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: 'Missing or invalid message' });
		}
	});

	it('rejects an unknown provider', async () => {
		const res = await post({ message: 'hi', provider: 'nope' });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: 'Unsupported provider: nope' });
	});
});

// Calls the worker directly with a fake KV and a mocked fetch, to check which
// URL and key each provider sends without reaching a real model.
describe('ollama providers', () => {
	const kv = {
		get: async (key) => (key === 'identity' ? [{ id: 'me', section: 'about', body: 'A developer.' }] : []),
	};
	const baseEnv = { PORTFOLIO_KV: kv, OLLAMA_MODEL: 'test-model' };

	afterEach(() => vi.restoreAllMocks());

	function mockModel() {
		return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(JSON.stringify({ choices: [{ message: { content: 'hello' } }] }), { status: 200 }),
		);
	}

	function ask(provider, env) {
		const request = new Request(URL, {
			method: 'POST',
			body: JSON.stringify({ message: 'hi', provider }),
		});
		return worker.fetch(request, env);
	}

	it('ollamalocal calls localhost and falls back to a placeholder key', async () => {
		const fetchSpy = mockModel();
		const res = await ask('ollamalocal', baseEnv);
		expect(res.status).toBe(200);
		expect((await res.json()).answer).toBe('hello');
		const [url, init] = fetchSpy.mock.calls[0];
		expect(url).toBe('http://localhost:11434/v1/chat/completions');
		expect(init.headers.Authorization).toBe('Bearer ollama');
		expect(JSON.parse(init.body).model).toBe('test-model');
		expect(JSON.parse(init.body).reasoning_effort).toBe('none');
	});

	it('ollamacloud calls ollama.com with the cloud key', async () => {
		const fetchSpy = mockModel();
		const res = await ask('ollamacloud', { ...baseEnv, OLLAMA_API_KEY_CLOUD: 'cloud-key' });
		expect(res.status).toBe(200);
		const [url, init] = fetchSpy.mock.calls[0];
		expect(url).toBe('https://ollama.com/v1/chat/completions');
		expect(init.headers.Authorization).toBe('Bearer cloud-key');
	});

	it('ollamacloud fails clearly without the cloud key', async () => {
		const fetchSpy = mockModel();
		const res = await ask('ollamacloud', baseEnv);
		expect(res.status).toBe(500);
		expect((await res.json()).details).toBe('OLLAMA_API_KEY_CLOUD is not configured');
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
