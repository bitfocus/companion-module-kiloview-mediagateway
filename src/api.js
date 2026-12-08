const { InstanceStatus } = require('@companion-module/base')
const MediaGateway = require('./mediagateway')

module.exports = {
	async initConnection() {
		let self = this

		const generation = (self._connectionGeneration || 0) + 1
		self._connectionGeneration = generation

		clearInterval(self.INTERVAL)
		clearInterval(self.INTERVAL_SOURCES)
		clearInterval(self.RECONNECT_INTERVAL)

		if (self.DEVICE) {
			self.DEVICE.destroy()
			self.DEVICE = undefined
		}

		if (self.config.host && self.config.host !== '') {
			self.updateStatus(InstanceStatus.Connecting)
			self.log('info', `Opening connection to ${self.config.host}`)

			self.DEVICE = new MediaGateway(
				this,
				self.config.host,
				self.config.username,
				self.config.password,
				self.config.protocol,
				self.config.port,
				self.config.timeout,
				self.config.useAuth !== false,
			)

			let authorized = false

			if (self.config.useAuth === false) {
				self.log('info', 'No authentication required. Connecting to device...')
				authorized = true
			} else {
				try {
					self.log('info', 'Attempting to authorize...')
					authorized = await self.DEVICE.authorize()
				} catch (error) {
					if (generation !== self._connectionGeneration) {
						return
					}
					if (error.name === 'MediaGatewayAuthError') {
						self.log('error', 'Authorization failed. Check your username and password and try again.')
						self.updateStatus(InstanceStatus.ConnectionFailure, 'Authorization Failed. See log.')
					} else {
						self.log('error', 'Could not reach device. Retrying in 30 seconds.')
						self.updateStatus(InstanceStatus.ConnectionFailure)
						self.startReconnectInterval()
					}
					return
				}
			}

			if (generation !== self._connectionGeneration) {
				return
			}

			if (authorized === true) {
				self.updateStatus(InstanceStatus.Ok)
				self.log('info', 'Connection established successfully')

				await self.checkState()
				if (generation !== self._connectionGeneration) {
					return
				}

				await self.checkSources()
				if (generation !== self._connectionGeneration) {
					return
				}

				if (self.config.polling === true) {
					const pollRate = Math.max(250, parseInt(self.config.pollingrate, 10) || self.POLLINGRATE)
					const pollRateSources = Math.max(
						250,
						parseInt(self.config.pollingrate_sources, 10) || self.POLLINGRATE_SOURCES,
					)

					self.log('info', `Starting polling at ${pollRate}ms interval`)
					self.INTERVAL = setInterval(() => {
						self.checkState()
					}, pollRate)

					self.INTERVAL_SOURCES = setInterval(() => {
						self.checkSources()
					}, pollRateSources)
				}
			}
		} else {
			self.updateStatus(InstanceStatus.BadConfig)
		}
	},

	startReconnectInterval() {
		let self = this
		self.RECONNECT_INTERVAL = setInterval(() => {
			self.initConnection()
		}, self.RECONNECT_TIME)
	},

	async checkState() {
		let self = this

		if (self._checkStateInFlight) {
			return
		}
		self._checkStateInFlight = true

		try {
			let failCount = 0

			try {
				let outputResult = await self.DEVICE.getOutput()
				if (outputResult && outputResult.data) {
					self.STATE.output_name = outputResult.data.output_name || ''
					self.STATE.output_resolution = outputResult.data.resolution || ''
					self.STATE.mute_status = String(outputResult.data.mute) === '1' || outputResult.data.mute === true ? '1' : '0'
					self.STATE.background_type = outputResult.data.background_type || ''

					if (outputResult.data.layout) {
						self.STATE.layout_name = outputResult.data.layout.name || ''
					}
				}
			} catch (e) {
				self.log('debug', 'getOutput failed: ' + e.message)
				failCount++
			}

			try {
				let infoResult = await self.DEVICE.getDeviceInfo()
				if (infoResult && infoResult.data) {
					self.STATE.device_name = infoResult.data.device_name || self.STATE.device_name || ''
					self.STATE.serial_number = infoResult.data.serial_number || ''
					self.STATE.hardware_version = infoResult.data.hardware_version || ''
					self.STATE.firmware_version = infoResult.data.firmware_version || ''
					self.STATE.software_version = infoResult.data.software_version || ''
				}
			} catch (e) {
				self.log('debug', 'getDeviceInfo failed: ' + e.message)
				failCount++
			}

			try {
				let deviceResult = await self.DEVICE.getDeviceName()
				if (deviceResult && deviceResult.data) {
					self.STATE.device_name = deviceResult.data.name || ''
				}
			} catch (e) {
				self.log('debug', 'getDeviceName failed: ' + e.message)
				failCount++
			}

			try {
				let ipResult = await self.DEVICE.getIP()
				if (ipResult && ipResult.data) {
					self.STATE.ip = ipResult.data.ip || self.config.host
				}
			} catch (e) {
				self.STATE.ip = self.config.host
				failCount++
			}

			try {
				let usageResult = await self.DEVICE.getUsage()
				if (usageResult && usageResult.data) {
					if (usageResult.data.cpu !== undefined) {
						self.STATE.cpu_usage = usageResult.data.cpu
					}
					if (usageResult.data.mem !== undefined) {
						self.STATE.mem_used = usageResult.data.mem.used || usageResult.data.memory_used
						self.STATE.mem_total = usageResult.data.mem.total || usageResult.data.memory_total
					}
					if (usageResult.data.uptime !== undefined) {
						self.STATE.uptime = usageResult.data.uptime
					}
				}
			} catch (e) {
				self.log('debug', 'getUsage failed: ' + e.message)
				failCount++
			}

			try {
				let guideResult = await self.DEVICE.getGuideStatus()
				if (guideResult && guideResult.data) {
					let guideStatus = guideResult.data.status
					let guideEnabled = guideResult.data.enabled
					self.STATE.guide_status = guideStatus === 'on' || guideStatus === true || guideEnabled === true ? 'on' : 'off'
				}
			} catch (e) {
				self.log('debug', 'getGuideStatus failed: ' + e.message)
				failCount++
			}

			try {
				let multiOutResult = await self.DEVICE.getMultiOutState()
				if (multiOutResult && multiOutResult.data && multiOutResult.data.enable !== undefined) {
					let newEnable = multiOutResult.data.enable
					let currentEnable = self.CHOICES_MULTI_OUT.find((c) => c.enable)?.id
					if (currentEnable !== newEnable) {
						self.CHOICES_MULTI_OUT = [
							{ id: 1, label: 'Output 1' + (newEnable === 1 ? ' (Active)' : ''), enable: newEnable === 1 },
							{ id: 2, label: 'Output 2' + (newEnable === 2 ? ' (Active)' : ''), enable: newEnable === 2 },
						]
						self.initActions()
					}
				}
			} catch (e) {
				self.log('debug', 'getMultiOutState failed: ' + e.message)
				failCount++
			}

			// 7 endpoints are polled; if most of them fail, treat the connection as lost.
			if (failCount >= 4) {
				self.log('warn', `Connection lost: ${failCount}/7 status endpoints failed. Reconnecting...`)
				self.updateStatus(InstanceStatus.ConnectionFailure)
				clearInterval(self.INTERVAL)
				clearInterval(self.INTERVAL_SOURCES)
				self.startReconnectInterval()
				return
			}

			if (failCount > 0) {
				if (!self._endpointWarned) {
					self._endpointWarned = true
					self.log('warn', 'Some status endpoints returned errors - connection is OK but data may be incomplete')
				}
			} else {
				self._endpointWarned = false
			}

			self.checkFeedbacks()
			self.checkVariables()
		} finally {
			self._checkStateInFlight = false
		}
	},

	async checkSources() {
		let self = this

		if (self._checkSourcesInFlight) {
			return
		}
		self._checkSourcesInFlight = true

		let changed = false

		let streamsArray = [{ id: 'null', label: '- No streams available -' }]
		let groupsArray = [{ id: 'null', label: '- No groups available -' }]
		let layoutsArray = [{ id: 'null', label: '- No layouts available -' }]
		let positionsArray = [{ id: 1, label: 'Position 1' }]
		let outputsArray = [{ id: 'null', label: '- No outputs available -' }]
		let gatewayStreamsArray = [{ id: 'null', label: '- No gateway streams available -' }]
		let gatewayStreamingsArray = [{ id: 'null', label: '- No active push streams -' }]
		let previewSourcesArray = [{ id: 'null', label: '- No active previews -' }]

		try {
			let groupResult = await self.DEVICE.getGroupList()
			if (groupResult && groupResult.data) {
				let count = 0
				let groupLines = []
				let streams = []
				let groups = []
				if (Array.isArray(groupResult.data)) {
					self.STATE.groups = groupResult.data
					groupResult.data.forEach((group) => {
						let name = group.name || group.group_name || group.id || 'Unknown'
						let streamCount = group.streams ? group.streams.length : 0
						count += streamCount
						groupLines.push(`- ${name}(${streamCount})`)
						groups.push({ id: group.id || '', label: name })
						if (group.streams && Array.isArray(group.streams)) {
							group.streams.forEach((stream) => {
								let sName = stream.name || stream.stream_name || stream.ndi_name || 'Unknown'
								let sType = stream.type || ''
								let sId = stream.id || ''
								let sUrl = stream.url || ''
								groupLines.push(`  ${sName}  ${sType}  ${sId}  ${sUrl}`)
								streams.push({
									id: sId,
									label: `${name}: ${sName}`,
									name: sName,
									url: sUrl,
									type: sType,
									group: name,
									group_id: group.id || '',
								})
							})
						}
					})
				}
				self.STATE.sources_count = count
				self.STATE.group_list = groupLines.join('\n')

				if (streams.length > 0) {
					streamsArray = streams
				}
				if (groups.length > 0) {
					groupsArray = groups
				}
			}

			// Get layout list
			try {
				let layoutResult = await self.DEVICE.getLayoutList()
				if (layoutResult && layoutResult.data && Array.isArray(layoutResult.data)) {
					self.STATE.layouts_count = layoutResult.data.length
					self.STATE.layouts = layoutResult.data
					let layoutLines = layoutResult.data.map((l) => {
						let name = l.name || 'Unknown'
						let count = l.layout_count || '?'
						return `- ${name}(${count})`
					})
					self.STATE.layout_list = layoutLines.join('\n')

					layoutsArray = layoutResult.data.map((l) => ({
						id: String(l.layout_id || l.id || ''),
						label: l.name || 'Unknown',
					}))

					// Compute positions from position arrays in all layouts
					let posMap = new Map()
					layoutResult.data.forEach((l) => {
						if (Array.isArray(l.position)) {
							l.position.forEach((p) => {
								let id = p.id !== undefined ? p.id : p.number
								if (id !== undefined && !posMap.has(id)) {
									posMap.set(id, { id: id, label: `Position ${p.number || id}` })
								}
							})
						}
					})
					if (posMap.size > 0) {
						positionsArray = Array.from(posMap.values()).sort((a, b) => a.id - b.id)
					}
				}
			} catch (e) {
				self.log('debug', 'Layout list fetch failed: ' + e.message)
			}

			// Get gateway stream count
			try {
				let gatewayResult = await self.DEVICE.getGatewayStreamList()
				if (gatewayResult && gatewayResult.data && Array.isArray(gatewayResult.data)) {
					self.STATE.gateway_streams_count = gatewayResult.data.length
					self.STATE.gateway_streams = gatewayResult.data
					let gwLines = gatewayResult.data.map((s) => {
						let name = s.name || s.stream_name || s.id || 'Unknown'
						let url = s.url || ''
						return `- ${name}( ${url})`
					})
					self.STATE.gateway_stream_list = gwLines.join('\n')

					gatewayStreamsArray = gatewayResult.data.map((s) => {
						let gwName = s.name || s.stream_name || s.id || 'Unknown'
						let gwProto = s.protocol || ''
						let gwUrl = s.dest_url || s.src_url || ''
						return {
							id: String(s.id || ''),
							label: gwName + ' — ' + gwProto + ' | ' + gwUrl,
							protocol: gwProto,
							dest_url: gwUrl,
							stream_id: s.stream_id || '',
						}
					})

					gatewayStreamingsArray = gatewayResult.data
						.filter((s) => s.is_enable)
						.map((s) => {
							let gwName = s.name || s.stream_name || s.id || 'Unknown'
							let gwProto = s.protocol || ''
							let gwUrl = s.dest_url || s.src_url || ''
							return {
								id: String(s.id || ''),
								label: gwName + ' — ' + gwProto + ' | ' + gwUrl,
							}
						})
					if (gatewayStreamingsArray.length === 0) {
						gatewayStreamingsArray = [{ id: 'null', label: '- No active push streams -' }]
					}
				}
			} catch (e) {
				self.log('debug', 'Gateway stream list fetch failed: ' + e.message)
			}

			// Get preview list
			try {
				let previewResult = await self.DEVICE.getPreviewList()
				if (
					previewResult &&
					previewResult.data &&
					previewResult.data.position &&
					Array.isArray(previewResult.data.position)
				) {
					self.STATE.preview_sources = previewResult.data.position
					let previewList = previewResult.data.position.map((p) => {
						let sId = p.stream_id || ''
						let pId = p.id || ''
						let stream = streamsArray.find((s) => s.id === sId)
						let sName = stream ? stream.name : ''
						let sType = stream ? stream.type : ''
						let label = sName || sType ? `${sName}  ${sType}` : p.id ? `Preview ${p.id}` : '(Empty)'
						return {
							id: String(pId),
							label: label,
							pos_id: pId,
							stream_id: sId,
							stream_name: sName,
							stream_type: sType,
						}
					})
					if (!previewList.some((p) => p.id === '')) {
						previewList.push({ id: '', label: '(Empty)', pos_id: '', stream_id: '', stream_name: '', stream_type: '' })
					}
					// First position is the IP Stream Output
					if (previewList.length > 0 && previewList[0].label !== '(Empty)') {
						previewList[0].label = `IP Stream Output  ${previewList[0].stream_type || ''}`
					}
					if (previewList.length > 0) {
						previewSourcesArray = previewList
					}

					// Add preview/output streams to CHOICES_STREAMS for gateway push
					previewResult.data.position.forEach((p) => {
						if (p.stream_id && p.stream_id !== '') {
							let existingId = streamsArray.find((s) => s.id === p.stream_id)
							if (!existingId) {
								let outLabel = `Output: ${p.stream_name || p.stream_id}`
								if (p.stream_type) outLabel += `  ${p.stream_type}`
								streamsArray.push({
									id: p.stream_id,
									label: outLabel,
									name: p.stream_name || p.stream_id,
									url: '',
									type: p.stream_type || 'output',
									group: 'Output',
									group_id: '',
								})
							}
						}
					})
				}
			} catch (e) {
				self.log('debug', 'Preview list fetch failed: ' + e.message)
			}

			// Get output list
			try {
				let outputResult = await self.DEVICE.getOutputList()
				if (outputResult && outputResult.data && Array.isArray(outputResult.data)) {
					self.STATE.outputs = outputResult.data
					outputsArray = outputResult.data.map((o) => ({
						id: String(o.id || ''),
						label: o.name || `Output ${o.id}`,
					}))
				}
			} catch (e) {
				self.log('debug', 'Output list fetch failed: ' + e.message)
			}

			// Get output HDMI interfaces
			let hdmiVideoArray = [{ id: 'null', label: '- No HDMI video devices -' }]
			let hdmiAudioArray = [{ id: 'null', label: '- No HDMI audio devices -' }]
			let hdmiVideo1Array = [{ id: 'null', label: '- No HDMI video devices -' }]
			let hdmiAudio1Array = [{ id: 'null', label: '- No HDMI audio devices -' }]
			let hdmiVideo2Array = [{ id: 'null', label: '- No HDMI video devices -' }]
			let hdmiAudio2Array = [{ id: 'null', label: '- No HDMI audio devices -' }]

			async function fetchHdmiInterfaces(outputId) {
				try {
					let videoResult = await self.DEVICE.getOutputInterfaces({ output_id: outputId, type: 'video' })
					let audioResult = await self.DEVICE.getOutputInterfaces({ output_id: outputId, type: 'audio' })
					let videos = []
					let audios = []
					if (videoResult && videoResult.data) {
						let data = Array.isArray(videoResult.data) ? videoResult.data : [videoResult.data]
						data.forEach((iface) => {
							videos.push({
								id: String(iface.id || iface.intf_id || ''),
								label: `${iface.label || 'HDMI'} (Output ${outputId})`,
								_iface: iface,
							})
						})
					}
					if (audioResult && audioResult.data) {
						let data = Array.isArray(audioResult.data) ? audioResult.data : [audioResult.data]
						data.forEach((iface) => {
							audios.push({
								id: String(iface.id || iface.intf_id || ''),
								label: `${iface.label || 'HDMI Audio'} (Output ${outputId})`,
								_iface: iface,
							})
						})
					}
					return { videos, audios }
				} catch (e) {
					return { videos: [], audios: [] }
				}
			}

			try {
				let { videos: v1, audios: a1 } = await fetchHdmiInterfaces('1')
				let { videos: v2, audios: a2 } = await fetchHdmiInterfaces('2')

				let allVideos = [...v1, ...v2]
				let allAudios = [...a1, ...a2]
				if (allVideos.length > 0) hdmiVideoArray = allVideos
				if (allAudios.length > 0) hdmiAudioArray = allAudios
				if (v1.length > 0) hdmiVideo1Array = v1
				if (a1.length > 0) hdmiAudio1Array = a1
				if (v2.length > 0) hdmiVideo2Array = v2
				if (a2.length > 0) hdmiAudio2Array = a2
			} catch (e) {
				self.log('debug', 'HDMI interfaces fetch failed: ' + e.message)
			}

			self.checkVariables()

			if (JSON.stringify(self.CHOICES_STREAMS) !== JSON.stringify(streamsArray)) {
				self.CHOICES_STREAMS = streamsArray
				self.CHOICES_SOURCES = streamsArray.map((s) => ({ id: s.id, url: s.url || '', label: s.label }))
				changed = true
			}

			if (JSON.stringify(self.CHOICES_LAYOUTS) !== JSON.stringify(layoutsArray)) {
				self.CHOICES_LAYOUTS = layoutsArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_GROUPS) !== JSON.stringify(groupsArray)) {
				self.CHOICES_GROUPS = groupsArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_POSITIONS) !== JSON.stringify(positionsArray)) {
				self.CHOICES_POSITIONS = positionsArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_OUTPUTS) !== JSON.stringify(outputsArray)) {
				self.CHOICES_OUTPUTS = outputsArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_GATEWAY_STREAMS) !== JSON.stringify(gatewayStreamsArray)) {
				self.CHOICES_GATEWAY_STREAMS = gatewayStreamsArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_GATEWAY_STREAMINGS) !== JSON.stringify(gatewayStreamingsArray)) {
				self.CHOICES_GATEWAY_STREAMINGS = gatewayStreamingsArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_PREVIEW_SOURCES) !== JSON.stringify(previewSourcesArray)) {
				self.CHOICES_PREVIEW_SOURCES = previewSourcesArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_HDMI_VIDEO) !== JSON.stringify(hdmiVideoArray)) {
				self.CHOICES_HDMI_VIDEO = hdmiVideoArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_HDMI_AUDIO) !== JSON.stringify(hdmiAudioArray)) {
				self.CHOICES_HDMI_AUDIO = hdmiAudioArray
				changed = true
			}

			if (JSON.stringify(self.CHOICES_HDMI_VIDEO1) !== JSON.stringify(hdmiVideo1Array)) {
				self.CHOICES_HDMI_VIDEO1 = hdmiVideo1Array
				changed = true
			}

			if (JSON.stringify(self.CHOICES_HDMI_AUDIO1) !== JSON.stringify(hdmiAudio1Array)) {
				self.CHOICES_HDMI_AUDIO1 = hdmiAudio1Array
				changed = true
			}

			if (JSON.stringify(self.CHOICES_HDMI_VIDEO2) !== JSON.stringify(hdmiVideo2Array)) {
				self.CHOICES_HDMI_VIDEO2 = hdmiVideo2Array
				changed = true
			}

			if (JSON.stringify(self.CHOICES_HDMI_AUDIO2) !== JSON.stringify(hdmiAudio2Array)) {
				self.CHOICES_HDMI_AUDIO2 = hdmiAudio2Array
				changed = true
			}

			if (changed) {
				self.log('info', 'Choices changed. Rebuilding actions.')
				self.initActions()
			}
		} catch (error) {
			self.log('debug', 'Error in checkSources: ' + String(error))
		} finally {
			self._checkSourcesInFlight = false
		}
	},
}
