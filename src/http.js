// Minimal HTTP client for the Epson web control interface.
// Supports HTTP Digest (RFC 7617/2617, MD5, qop=auth) and Basic authentication,
// self-signed HTTPS certificates and request timeouts. Never throws: every
// outcome is delivered as a resolved { ok, statusCode, body, error } object.

const http = require('http')
const https = require('https')
const crypto = require('crypto')

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex')

function parseChallenge(header) {
	if (!header) return null
	const value = Array.isArray(header) ? header.join(', ') : String(header)
	const schemeMatch = value.match(/^\s*(\w+)\s*(.*)$/s)
	if (!schemeMatch) return null

	const scheme = schemeMatch[1].toLowerCase()
	const params = {}
	const re = /(\w+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g
	let m
	while ((m = re.exec(schemeMatch[2])) !== null) {
		params[m[1].toLowerCase()] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3]
	}
	return { scheme, params }
}

class EpsonHttpClient {
	constructor({ host, port, https: useHttps, user, password, timeout = 5000 }) {
		this.host = host
		this.port = port
		this.useHttps = !!useHttps
		this.user = user || ''
		this.password = password || ''
		this.timeout = timeout
		this.challenge = null // cached auth challenge, reused to save a round trip
		this.nc = 0
	}

	get baseUrl() {
		return (this.useHttps ? 'https' : 'http') + '://' + this.host + (this.port ? ':' + this.port : '')
	}

	buildAuthHeader(method, path) {
		const ch = this.challenge
		if (!ch || !this.user) return null

		if (ch.scheme === 'basic') {
			return 'Basic ' + Buffer.from(`${this.user}:${this.password}`).toString('base64')
		}

		if (ch.scheme === 'digest') {
			const p = ch.params
			const algorithm = (p.algorithm || 'MD5').toUpperCase()
			const qop = p.qop
				? p.qop
						.split(',')
						.map((s) => s.trim())
						.find((s) => s === 'auth')
				: undefined
			const cnonce = crypto.randomBytes(8).toString('hex')
			this.nc += 1
			const nc = this.nc.toString(16).padStart(8, '0')

			let ha1 = md5(`${this.user}:${p.realm}:${this.password}`)
			if (algorithm === 'MD5-SESS') ha1 = md5(`${ha1}:${p.nonce}:${cnonce}`)
			const ha2 = md5(`${method}:${path}`)
			const response = qop
				? md5(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
				: md5(`${ha1}:${p.nonce}:${ha2}`)

			let header =
				`Digest username="${this.user}", realm="${p.realm}", nonce="${p.nonce}", uri="${path}", ` +
				`response="${response}"`
			if (p.algorithm) header += `, algorithm=${p.algorithm}`
			if (p.opaque !== undefined) header += `, opaque="${p.opaque}"`
			if (qop) header += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`
			return header
		}

		return null
	}

	rawRequest(method, path, headers, body) {
		return new Promise((resolve) => {
			const lib = this.useHttps ? https : http
			const reqHeaders = { ...headers }
			if (body !== undefined) reqHeaders['Content-Length'] = Buffer.byteLength(body)

			const auth = this.buildAuthHeader(method, path)
			if (auth) reqHeaders['Authorization'] = auth

			let settled = false
			const done = (result) => {
				if (!settled) {
					settled = true
					resolve(result)
				}
			}

			let req
			try {
				req = lib.request(
					{
						host: this.host,
						port: this.port || (this.useHttps ? 443 : 80),
						method,
						path,
						headers: reqHeaders,
						timeout: this.timeout,
						rejectUnauthorized: false, // projectors ship with self-signed certificates
					},
					(res) => {
						const chunks = []
						res.on('data', (c) => chunks.push(c))
						res.on('end', () =>
							done({
								ok: res.statusCode >= 200 && res.statusCode < 300,
								statusCode: res.statusCode,
								headers: res.headers,
								body: Buffer.concat(chunks).toString('utf8'),
							})
						)
						res.on('error', (err) => done({ ok: false, error: err }))
					}
				)
			} catch (err) {
				return done({ ok: false, error: err })
			}

			req.on('timeout', () => req.destroy(new Error(`Timeout after ${this.timeout} ms`)))
			req.on('error', (err) => done({ ok: false, error: err }))
			if (body !== undefined) req.write(body)
			req.end()
		})
	}

	async request(method, path, headers = {}, body) {
		let res = await this.rawRequest(method, path, headers, body)

		// Unauthenticated, or our cached nonce went stale: take the new challenge and retry once.
		if (res.statusCode === 401 && this.user) {
			const challenge = parseChallenge(res.headers['www-authenticate'])
			if (challenge && (challenge.scheme === 'digest' || challenge.scheme === 'basic')) {
				this.challenge = challenge
				this.nc = 0
				res = await this.rawRequest(method, path, headers, body)
			}
		}

		if (res.statusCode === 401) {
			const challenge = parseChallenge(res.headers && res.headers['www-authenticate'])
			res.authScheme = challenge ? challenge.scheme : undefined
		}
		return res
	}
}

module.exports = { EpsonHttpClient, parseChallenge }
