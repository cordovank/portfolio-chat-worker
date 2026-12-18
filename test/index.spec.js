import { SELF } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';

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
