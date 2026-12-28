import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

/** Build only the local test page. Serve an in-memory allowlist, never the checkout. */
async function testFiles() {
	const files = new Map();
	for (const folder of ['soprano-sax', 'drums']) {
		const root = new URL('../../static/samples/' + folder + '/', import.meta.url);
		for (const name of await readdir(root)) {
			if (name.endsWith('.ogg')) files.set('/samples/' + folder + '/' + name, await readFile(new URL(name, root)));
		}
	}
	files.set('/samples.json', JSON.stringify([...files.keys()]));
	const bundle = await build({
		root: fileURLToPath(new URL('.', import.meta.url)),
		configFile: false, envDir: false, publicDir: false,
		build: { write: false, assetsInlineLimit: 0 }, worker: { format: 'es' }
	});
	if (!('output' in bundle)) throw new Error('Expected one local test bundle');
	for (const asset of bundle.output) files.set('/' + asset.fileName, asset.type === 'chunk' ? asset.code : asset.source);
	return files;
}

/** Bind to this computer only. Tests request a free port in the Linux sandbox. */
export async function serve(port = 4286) {
	const files = await testFiles();
	const types = new Map(Object.entries({ html: 'text/html', js: 'text/javascript', json: 'application/json', ogg: 'audio/ogg', css: 'text/css' }));
	const server = createServer((request, response) => {
		const path = request.url === '/' ? '/index.html' : request.url ?? '';
		if (request.headers.host !== '127.0.0.1:' + request.socket.localPort || request.method !== 'GET' || !files.has(path)) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(200, {
			'Content-Type': types.get(path.slice(path.lastIndexOf('.') + 1)) ?? 'application/octet-stream',
			'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
			'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
		}).end(files.get(path));
	});
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, '127.0.0.1', () => resolve(true));
	});
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('Missing local address');
	return { server, url: 'http://127.0.0.1:' + address.port + '/' };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { url } = await serve();
	console.log('Open ' + url + ' in Safari. Press Control-C here to stop.');
}
