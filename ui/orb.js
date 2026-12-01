export function animate(canvas, read) {
	const ctx = canvas.getContext("2d"),
		glyphs = " .:-=+*#%@",
		bands = new Uint8Array(1024),
		samples = new Float32Array(2048);
	const points = Array.from({ length: 1650 }, (_, i) => {
		const y = 1 - (2 * (i + 0.5)) / 1650,
			r = Math.sqrt(1 - y * y),
			a = i * 2.39996323;
		return [r * Math.cos(a), y, r * Math.sin(a), Math.sin(a % 6.28)];
	});
	// Rasterize each shade once. Rotating particles reuse these glyphs.
	const atlas = document.createElement("canvas");
	const tile = 24;
	atlas.width = 32 * tile;
	atlas.height = tile * 2;
	const ink = atlas.getContext("2d");
	ink.font = "16px Consolas, monospace";
	ink.textAlign = "center";
	for (let shade = 0; shade < 32; shade++) {
		const light = shade / 31;
		for (let row = 0; row < 2; row++) {
			const tone = Math.floor(50 + light * (row ? 70 : 200));
			ink.fillStyle = `rgb(${tone} ${tone} ${tone})`;
			ink.fillText(
				glyphs[Math.max(1, Math.round(light * 9))],
				shade * tile + 12,
				row * tile + 16,
			);
		}
	}
	let last = 0,
		t = 0,
		intensity = 0,
		speed = 0,
		energy = 0;
	function frame(now) {
		requestAnimationFrame(frame);
		const { state, meter, sensitivity } = read();
		if (
			document.hidden ||
			canvas.offsetWidth === 0 ||
			now - last < (state === "SLEEP" ? 180 : 16)
		)
			return;
		const dt = Math.min(0.06, (now - last) / 1000);
		last = now;
		let rms = 0,
			low = 0;
		if (meter) {
			meter.getFloatTimeDomainData(samples);
			meter.getByteFrequencyData(bands);
			for (const n of samples) rms += n * n;
			rms = Math.sqrt(rms / samples.length);
			for (let i = 1; i <= 12; i++) low += bands[i] / 3060;
		}
		energy += (Math.min(1, rms * 8 * sensitivity + low * 0.25) - energy) * 0.25;
		intensity +=
			(({
				THINKING: 0.75,
				PROCESSING: 0.85,
				ERROR: 1,
				SUCCESS: 0.5,
				LISTENING: 0.28,
				SPEAKING: 0.35,
			}[state] || 0.12) -
				intensity) *
			0.045;
		speed +=
			((state === "SLEEP" ? 0.06 : 0.28 + intensity * 0.8) - speed) * 0.04;
		t += dt * speed;
		const w = canvas.clientWidth,
			h = canvas.clientHeight,
			dpr = Math.min(devicePixelRatio, 2);
		if (
			canvas.width !== Math.round(w * dpr) ||
			canvas.height !== Math.round(h * dpr)
		) {
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round(h * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);
		const radius =
				Math.min(w * 0.38, h * 0.405) *
				(1 + 0.018 * Math.sin(t * 3) + energy * 0.12),
			cos = Math.cos(t),
			sin = Math.sin(t);
		for (const [x, y, z, wave] of points) {
			const depth = z * cos - x * sin;
			if (depth < -0.14) continue;
			const warp =
				1 +
				(0.043 + 0.09 * intensity + energy * 0.14) *
					Math.sin(y * 7 + t * 4 + wave) +
				0.023 * Math.cos(x * 7 + t);
			const u = x * cos + z * sin,
				light = Math.max(
					0.08,
					Math.min(
						1,
						0.34 +
							depth * 0.4 -
							y * 0.28 -
							u * 0.18 +
							0.09 * Math.sin(10 * y + 2 * t),
					),
				);
			ctx.drawImage(
				atlas,
				Math.round(light * 31) * tile,
				state === "SLEEP" ? tile : 0,
				tile,
				tile,
				w / 2 + u * radius * warp - 6,
				h / 2 + y * radius * warp - 8,
				12,
				12,
			);
		}
	}
	requestAnimationFrame(frame);
}
