const { InstanceStatus } = require('@companion-module/base')
const { EpsonHttpClient } = require('./http')

const DEFAULT_USER = 'EPSONWEB'
const MIN_INTERVAL = 1000

module.exports = {
	initConnection: function () {
		let self = this

		self.stopInterval()
		self.lastProblem = null

		const host = (self.config.host || '').trim()
		if (host === '') {
			self.client = null
			self.updateStatus(InstanceStatus.BadConfig, 'No IP address configured')
			return
		}

		self.client = new EpsonHttpClient({
			host: host,
			port: self.config.port, // not in the UI, only used by tests
			https: self.config.https,
			user: (self.config.user || DEFAULT_USER).trim(),
			password: self.config.password || '',
		})

		self.updateStatus(InstanceStatus.Connecting)
		self.getInformation()
		self.setupInterval()
	},

	setupInterval: function () {
		let self = this

		if (self.config.polling == true) {
			let interval = parseInt(self.config.interval, 10)
			if (isNaN(interval) || interval < MIN_INTERVAL) interval = MIN_INTERVAL
			self.INTERVAL = setInterval(self.getInformation.bind(self), interval)
			self.log('info', 'Starting Update Interval: Every ' + interval + 'ms')
		}
	},

	stopInterval: function () {
		let self = this

		if (self.INTERVAL) {
			self.log('info', 'Stopping Update Interval.')
			clearInterval(self.INTERVAL)
			self.INTERVAL = null
		}
	},

	getInformation: async function () {
		let self = this

		if (self.config.verbose) {
			self.log('debug', 'Getting Status Information')
		}
		await self.sendPostRequest('/cgi-bin/webconf', 'page=70') // get status information
	},

	// Turns a request result into a module status. Logs a problem once instead of on every poll.
	handleResult: function (res, what) {
		let self = this

		if (res.ok) {
			if (self.lastProblem !== null) {
				self.log('info', 'Connection to projector restored')
				self.lastProblem = null
			}
			self.updateStatus(InstanceStatus.Ok)
			return true
		}

		let message
		let status = InstanceStatus.ConnectionFailure
		if (res.error) {
			message = `${res.error.message || res.error}`
		} else if (res.statusCode === 401) {
			status = InstanceStatus.BadConfig
			message = `Login rejected (HTTP 401${res.authScheme ? ', ' + res.authScheme : ''}). Check user name and password.`
		} else if (res.statusCode >= 300 && res.statusCode < 400) {
			message = `Redirected (HTTP ${res.statusCode} to ${res.headers && res.headers.location}). Check the HTTPS setting.`
		} else {
			message = `Unexpected response HTTP ${res.statusCode}`
		}

		self.updateStatus(status, message)
		if (message !== self.lastProblem || self.config.verbose) {
			self.log('error', `${what}: ${message}`)
			if (self.config.verbose && res.body) {
				self.log('debug', `Response body: ${res.body.substring(0, 500)}`)
			}
		}
		self.lastProblem = message
		return false
	},

	sendCommand: async function (path) {
		let self = this

		if (!self.client) {
			self.log('warn', 'Command not sent, no IP address configured')
			return
		}

		const requestPath = '/cgi-bin/directsend?' + path + '&_=' + Date.now()
		const headers = {
			Accept: 'text/plain, */*; q=0.01',
			'X-Requested-With': 'XMLHttpRequest',
			Referer: self.client.baseUrl + '/cgi-bin/webconf',
			'User-Agent': 'Companion-Epson-Module',
		}

		if (self.config.verbose) {
			self.log('debug', 'Requesting: ' + self.client.baseUrl + requestPath)
		}

		const res = await self.client.request('GET', requestPath, headers)
		if (self.handleResult(res, 'Error Sending Command')) {
			if (self.config.verbose) {
				self.log('debug', `Command response: ${res.body.substring(0, 500)}`)
			}
			self.checkFeedbacks()
			self.checkVariables()
		}
	},

	sendPostRequest: async function (path, formData) {
		let self = this

		if (!self.client) return

		const headers = {
			'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
			Accept: '*/*',
			'X-Requested-With': 'XMLHttpRequest',
			Referer: self.client.baseUrl + '/cgi-bin/webconf',
			'User-Agent': 'Companion-Epson-Module',
		}

		if (self.config.verbose) {
			self.log('debug', `POSTing to: ${self.client.baseUrl}${path}`)
			self.log('debug', `Data: ${formData}`)
		}

		const res = await self.client.request('POST', path, headers, formData)
		if (self.handleResult(res, 'Error Sending POST Request')) {
			if (self.config.verbose) {
				self.log('debug', `Response received: ${res.body.substring(0, 500)}`)
			}
			self.processResponse(res.body)
		}
	},

	processResponse(data) {
		let self = this

		try {
			const parsedData = JSON.parse(data.toString())
			const systemStatus = parsedData.system

			if (systemStatus !== self.getVariableValue('system_status')) {
				self.log('info', `System Status: ${systemStatus}`)
			}

			self.setVariableValues({
				system_status: systemStatus,
			})

			self.checkFeedbacks()
		} catch (error) {
			self.log('error', `Failed processing the response: ${error.toString()}`)
		}
	},
}
