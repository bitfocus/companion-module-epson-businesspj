// Tests the module's connection logic against a simulated Epson web control server.
// Run with: npm test
const http = require('http')
const crypto = require('crypto')
const assert = require('assert')
const api = require('../src/api')

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex')
const REALM = 'EPSONWEB'
const USER = 'EPSONWEB'
const PASSWORD = 'geheim123'

// ---- simulated projector -------------------------------------------------
function startProjector({ auth = 'digest', statusCode = 200 } = {}) {
	const nonces = new Set()
	const stats = { challenges: 0, commands: [], requests: 0 }

	const checkDigest = (req) => {
		const h = req.headers.authorization || ''
		if (!h.startsWith('Digest ')) return false
		const p = {}
		h.slice(7).replace(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g, (_, k, a, b) => (p[k] = a !== undefined ? a : b))
		if (!nonces.has(p.nonce) || p.username !== USER || p.uri !== req.url) return false
		const ha1 = md5(`${USER}:${REALM}:${PASSWORD}`)
		const ha2 = md5(`${req.method}:${req.url}`)
		return p.response === md5(`${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${ha2}`)
	}
	const checkBasic = (req) =>
		req.headers.authorization === 'Basic ' + Buffer.from(`${USER}:${PASSWORD}`).toString('base64')

	const server = http.createServer((req, res) => {
		stats.requests++
		let body = ''
		req.on('data', (c) => (body += c))
		req.on('end', () => {
			if (auth === 'digest' && !checkDigest(req)) {
				const nonce = crypto.randomBytes(8).toString('hex')
				nonces.add(nonce)
				stats.challenges++
				res.writeHead(401, {
					'WWW-Authenticate': `Digest realm="${REALM}", nonce="${nonce}", algorithm=MD5, qop="auth"`,
				})
				return res.end('Unauthorized')
			}
			if (auth === 'basic' && !checkBasic(req)) {
				stats.challenges++
				res.writeHead(401, { 'WWW-Authenticate': `Basic realm="${REALM}"` })
				return res.end('Unauthorized')
			}
			if (statusCode !== 200) {
				res.writeHead(statusCode, statusCode === 302 ? { Location: 'https://projector/' } : {})
				return res.end()
			}
			if (req.method === 'POST' && req.url === '/cgi-bin/webconf' && body === 'page=70') {
				res.writeHead(200, { 'Content-Type': 'application/json' })
				return res.end(JSON.stringify({ system: 'Standby' }))
			}
			if (req.method === 'GET' && req.url.startsWith('/cgi-bin/directsend?')) {
				stats.commands.push(req.url.split('?')[1].replace(/&_=\d+$/, ''))
				res.writeHead(200, { 'Content-Type': 'text/plain' })
				return res.end('')
			}
			res.writeHead(404)
			res.end()
		})
	})
	return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, stats, port: server.address().port })))
}

// ---- fake Companion instance --------------------------------------------
function makeInstance(config) {
	const inst = {
		config,
		INTERVAL: null,
		logs: [],
		statuses: [],
		vars: {},
		log(level, msg) {
			this.logs.push(`${level}: ${msg}`)
		},
		updateStatus(status, msg) {
			this.statuses.push([status, msg])
		},
		setVariableValues(v) {
			Object.assign(this.vars, v)
		},
		getVariableValue(id) {
			return this.vars[id]
		},
		checkFeedbacks() {},
		checkVariables() {},
	}
	Object.assign(inst, api)
	return inst
}
const lastStatus = (i) => i.statuses[i.statuses.length - 1]
const settle = () => new Promise((r) => setTimeout(r, 300))

const tests = {
	async 'digest login works, status is read and commands are sent'() {
		const { server, stats, port } = await startProjector({ auth: 'digest' })
		const i = makeInstance({ host: '127.0.0.1', port, user: USER, password: PASSWORD })
		i.initConnection()
		await settle()
		assert.deepStrictEqual(lastStatus(i), ['ok', undefined])
		assert.strictEqual(i.vars.system_status, 'Standby')
		await i.sendCommand('IMPWR=ON')
		await i.sendCommand('MUTE=ON')
		assert.deepStrictEqual(stats.commands, ['IMPWR=ON', 'MUTE=ON'])
		assert.strictEqual(stats.challenges, 1, 'nonce should be reused, only one challenge expected')
		server.close()
	},

	async 'empty user name falls back to EPSONWEB'() {
		const { server, port } = await startProjector({ auth: 'digest' })
		const i = makeInstance({ host: '127.0.0.1', port, password: PASSWORD })
		i.initConnection()
		await settle()
		assert.deepStrictEqual(lastStatus(i), ['ok', undefined])
		server.close()
	},

	async 'wrong password gives a clear error instead of a crash'() {
		const { server, port } = await startProjector({ auth: 'digest' })
		const i = makeInstance({ host: '127.0.0.1', port, user: USER, password: 'falsch' })
		i.initConnection()
		await settle()
		assert.strictEqual(lastStatus(i)[0], 'bad_config')
		assert.match(lastStatus(i)[1], /401.*digest/)
		await i.sendCommand('IMPWR=ON')
		await i.getInformation()
		assert.strictEqual(i.logs.filter((l) => l.startsWith('error')).length, 1, 'same error should be logged once')
		server.close()
	},

	async 'basic auth works'() {
		const { server, port } = await startProjector({ auth: 'basic' })
		const i = makeInstance({ host: '127.0.0.1', port, user: USER, password: PASSWORD })
		i.initConnection()
		await settle()
		assert.deepStrictEqual(lastStatus(i), ['ok', undefined])
		server.close()
	},

	async 'unprotected projector works'() {
		const { server, port } = await startProjector({ auth: 'none' })
		const i = makeInstance({ host: '127.0.0.1', port })
		i.initConnection()
		await settle()
		assert.deepStrictEqual(lastStatus(i), ['ok', undefined])
		server.close()
	},

	async 'HTTP 404 and redirects are reported, no crash'() {
		for (const [code, re] of [
			[404, /HTTP 404/],
			[302, /Redirected.*HTTPS/],
		]) {
			const { server, port } = await startProjector({ auth: 'none', statusCode: code })
			const i = makeInstance({ host: '127.0.0.1', port })
			i.initConnection()
			await settle()
			assert.strictEqual(lastStatus(i)[0], 'connection_failure')
			assert.match(lastStatus(i)[1], re)
			server.close()
		}
	},

	async 'unreachable projector is reported, no crash'() {
		const { server, port } = await startProjector()
		server.close() // port now closed -> ECONNREFUSED
		const i = makeInstance({ host: '127.0.0.1', port })
		i.initConnection()
		await settle()
		assert.strictEqual(lastStatus(i)[0], 'connection_failure')
		assert.match(lastStatus(i)[1], /ECONNREFUSED/)
	},

	async 'missing IP address is reported as bad config'() {
		const i = makeInstance({ host: '' })
		i.initConnection()
		assert.strictEqual(lastStatus(i)[0], 'bad_config')
		await i.sendCommand('IMPWR=ON')
	},

	async 'polling runs with the configured interval and can be stopped'() {
		const { server, stats, port } = await startProjector({ auth: 'digest' })
		const i = makeInstance({ host: '127.0.0.1', port, user: USER, password: PASSWORD, polling: true, interval: '1000' })
		i.initConnection()
		await new Promise((r) => setTimeout(r, 2300))
		i.stopInterval()
		const n = stats.requests
		assert.ok(n >= 3, `expected at least 3 requests, got ${n}`)
		await new Promise((r) => setTimeout(r, 1200))
		assert.strictEqual(stats.requests, n, 'no requests after stop')
		server.close()
	},
}

;(async () => {
	let failed = 0
	process.on('uncaughtException', (e) => {
		console.log('UNCAUGHT EXCEPTION (this is what crashed the original module):', e)
		process.exit(1)
	})
	for (const [name, fn] of Object.entries(tests)) {
		try {
			await fn()
			console.log('ok   ', name)
		} catch (e) {
			failed++
			console.log('FAIL ', name, '\n     ', e.message)
		}
	}
	console.log(failed ? `${failed} test(s) failed` : 'all tests passed')
	process.exit(failed ? 1 : 0)
})()
