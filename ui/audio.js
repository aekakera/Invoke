function wav(chunks, rate) {
	const count = chunks.reduce((n, chunk) => n + chunk.length, 0);
	const buffer = new ArrayBuffer(44 + count * 2),
		view = new DataView(buffer);
	function tag(offset, text) {
		for (const c of text) view.setUint8(offset++, c.charCodeAt(0));
	}
	tag(0, "RIFF");
	view.setUint32(4, 36 + count * 2, true);
	tag(8, "WAVE");
	tag(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	tag(36, "data");
	view.setUint32(40, count * 2, true);
	let offset = 44;
	for (const chunk of chunks)
		for (const sample of chunk) {
			view.setInt16(offset, Math.max(-1, Math.min(1, sample)) * 32767, true);
			offset += 2;
		}
	return buffer;
}

export async function capture(device, signal, mode, onMeter, release) {
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: {
			deviceId: device ? { exact: device } : undefined,
			echoCancellation: true,
			noiseSuppression: true,
			channelCount: 1,
		},
		video: false,
	});
	let context;
	try {
		signal.throwIfAborted();
		context = new AudioContext({ sampleRate: 16000 });
		await context.audioWorklet.addModule("sampler.js");
		signal.throwIfAborted();
		const source = context.createMediaStreamSource(stream),
			sampler = new AudioWorkletNode(context, "sampler"),
			meter = context.createAnalyser();
		source.connect(meter);
		meter.connect(sampler);
		const silent = context.createGain();
		silent.gain.value = 0;
		sampler.connect(silent);
		silent.connect(context.destination);
		await context.resume();
		signal.throwIfAborted();
		onMeter(meter);
		return await new Promise((resolve, reject) => {
			const chunks = [],
				prefix = [];
			let voiced = false,
				lastVoice = 0,
				start = 0,
				floor = 0.002;
			const finish = () =>
				resolve(voiced ? wav(chunks, context.sampleRate) : null);
			const abort = () => reject(new DOMException("Отменено", "AbortError"));
			signal.addEventListener("abort", abort, { once: true });
			release.finish = finish;
			const opened = performance.now();
			sampler.port.onmessage = ({ data }) => {
				let energy = 0;
				for (const n of data) energy += n * n;
				const rms = Math.sqrt(energy / data.length),
					now = performance.now();
				if (rms > Math.max(0.006, floor * 2.7)) {
					if (!voiced) {
						voiced = true;
						start = now;
						chunks.push(...prefix);
					}
					lastVoice = now;
				} else if (!voiced) floor = 0.96 * floor + 0.04 * Math.min(rms, 0.018);
				if (voiced) chunks.push(data);
				else {
					prefix.push(data);
					if (prefix.length > 6) prefix.shift();
				}
				if (
					(voiced &&
						(now - lastVoice > (mode === "wake" ? 400 : 540) ||
							now - start > 22000)) ||
					(!voiced && mode !== "wake" && now - opened > 8500) ||
					release.requested
				)
					finish();
			};
			stream.getAudioTracks()[0].onended = () =>
				reject(new Error("Микрофон отключён."));
		});
	} finally {
		release.finish = null;
		stream.getTracks().forEach((t) => {
			t.stop();
		});
		if (context) await context.close();
		onMeter(null);
	}
}

export async function play(bytes, device, signal, onMeter) {
	const context = new AudioContext();
	try {
		if (device) await context.setSinkId(device);
		const buffer = await context.decodeAudioData(bytes),
			source = context.createBufferSource(),
			meter = context.createAnalyser();
		source.buffer = buffer;
		source.connect(meter);
		meter.connect(context.destination);
		await context.resume();
		signal.throwIfAborted();
		onMeter(meter);
		await new Promise((resolve) => {
			source.onended = resolve;
			signal.addEventListener(
				"abort",
				() => {
					try {
						source.stop();
					} catch {}
				},
				{ once: true },
			);
			source.start();
		});
	} finally {
		onMeter(null);
		await context.close();
	}
}
