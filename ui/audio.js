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

export async function openRecorder(
	device,
	signal,
	waitingForName = () => false,
) {
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: {
			deviceId: device ? { exact: device } : undefined,
			echoCancellation: true,
			noiseSuppression: true,
			autoGainControl: true,
			channelCount: 1,
		},
		video: false,
	});
	let context, sampler, waiter, failure;
	const queue = [];
	let chunks = [],
		prefix = [],
		voiced = 0,
		silence = 0,
		floor = 0.002;
	let stopped = false;
	const reset = () => {
		chunks = [];
		prefix = [];
		voiced = 0;
		silence = 0;
	};
	const close = () => {
		if (stopped) return;
		stopped = true;
		signal.removeEventListener("abort", close);
		waiter?.reject(failure || new DOMException("Отменено", "AbortError"));
		queue.length = 0;
		reset();
		if (sampler) sampler.port.onmessage = null;
		for (const track of stream.getTracks()) track.stop();
		if (context) void context.close().catch(() => {});
	};
	try {
		signal.throwIfAborted();
		signal.addEventListener("abort", close, { once: true });
		context = new AudioContext({ sampleRate: 16000 });
		await context.audioWorklet.addModule("sampler.js");
		signal.throwIfAborted();
		const meter = context.createAnalyser(),
			source = context.createMediaStreamSource(stream),
			gain = context.createGain();
		sampler = new AudioWorkletNode(context, "sampler");
		gain.gain.value = 0;
		source.connect(meter);
		meter.connect(sampler);
		sampler.connect(gain);
		gain.connect(context.destination);
		const finish = () => {
			const audio = voiced >= 64 ? wav(chunks, context.sampleRate) : null;
			reset();
			if (waiter) waiter.resolve(audio);
			else if (audio) {
				queue.push({ audio, at: performance.now() });
				if (queue.length > 3) queue.shift();
			}
		};
		sampler.port.onmessage = ({ data }) => {
			const ms = (data.length * 1000) / context.sampleRate;
			let energy = 0;
			for (const sample of data) energy += sample * sample;
			const rms = Math.sqrt(energy / data.length);
			if (rms > Math.max(0.005, floor * 2.7)) {
				if (!voiced) chunks.push(...prefix);
				voiced += ms;
				silence = 0;
			} else if (voiced) silence += ms;
			else floor = 0.96 * floor + 0.04 * Math.min(rms, 0.018);
			if (voiced) {
				chunks.push(data);
				if (
					silence >=
						(waitingForName() && voiced < 1200
							? 430
							: voiced < 460
								? 560
								: 720) ||
					chunks.length * ms >= 22000
				)
					finish();
			} else {
				prefix.push(data);
				if (prefix.length > 10) prefix.shift();
			}
		};
		stream.getAudioTracks()[0].onended = () => {
			failure = new Error("Микрофон отключён.");
			close();
		};
		await context.resume();
		signal.throwIfAborted();
		return {
			meter,
			close,
			pending: () => queue.length > 0 || voiced >= 96,
			next(timeout, release) {
				if (stopped)
					return Promise.reject(
						failure || new DOMException("Отменено", "AbortError"),
					);
				while (queue.length && performance.now() - queue[0].at > 12000)
					queue.shift();
				if (queue.length) return Promise.resolve(queue.shift().audio);
				return new Promise((resolve, reject) => {
					const timer = timeout
						? setTimeout(() => {
								if (!voiced) settle(resolve, null);
								else if (voiced < 64) finish();
							}, timeout)
						: null;
					function settle(callback, value) {
						clearTimeout(timer);
						waiter = null;
						release.finish = null;
						callback(value);
					}
					waiter = {
						resolve: (value) => settle(resolve, value),
						reject: (error) => settle(reject, error),
					};
					release.finish = finish;
					if (release.requested) finish();
				});
			},
		};
	} catch (error) {
		close();
		throw error;
	}
}

export async function play(bytes, device, signal, onMeter, onPosition) {
	const context = new AudioContext();
	let ticker;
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
			const stop = () => source.stop();
			source.onended = () => {
				signal.removeEventListener("abort", stop);
				resolve();
			};
			signal.addEventListener("abort", stop, { once: true });
			const start = context.currentTime;
			source.start();
			if (onPosition) {
				onPosition(0);
				ticker = setInterval(
					() => onPosition((context.currentTime - start) / buffer.duration),
					75,
				);
			}
		});
	} finally {
		clearInterval(ticker);
		onMeter(null);
		await context.close();
	}
}
