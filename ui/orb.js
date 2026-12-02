const levels = {
	IDLE: [0.12, 0.07, 0.29],
	LISTENING: [0.38, 0.29, 0.45],
	TRANSCRIBING: [0.47, 0.15, 0.65],
	THINKING: [0.65, 0.18, 0.7],
	PROCESSING: [0.72, 0.23, 0.8],
	OUTPUT: [0.48, 0.18, 0.52],
	SPEAKING: [0.38, 0.46, 0.54],
	SUCCESS: [0.22, 0.19, 0.3],
	ERROR: [0.14, 0.04, 0.22],
	SLEEP: [0.02, 0.02, 0.1],
};

export function animate(canvas, read) {
	const ctx = canvas.getContext("2d");
	if (!ctx)
		return { refresh() {}, point() {}, pulse() {}, release() {}, hit() {} };
	const reduce = matchMedia("(prefers-reduced-motion: reduce)");
	const bands = new Uint8Array(1024),
		samples = new Float32Array(2048);
	const points = Array.from({ length: 1440 }, (_, i) => {
		const y = 1 - (2 * (i + 0.5)) / 1440,
			r = Math.sqrt(1 - y * y),
			a = i * 2.39996323;
		return [
			r * Math.cos(a),
			y,
			r * Math.sin(a),
			Math.sin(a),
			1 + Math.floor((y + 1) * 22),
		];
	});
	const atlas = document.createElement("canvas"),
		tile = 22,
		shades = 32;
	atlas.width = shades * tile;
	atlas.height = tile * 2;
	const ink = atlas.getContext("2d");
	ink.font = "16px Consolas, monospace";
	ink.textAlign = "center";
	for (let shade = 0; shade < shades; shade++) {
		const light = shade / (shades - 1),
			glyph = ".:-=+*#%@";
		for (let row = 0; row < 2; row++) {
			const v = 50 + light * (row ? 86 : 197);
			ink.fillStyle = `rgb(${Math.round(v)} ${Math.round(v)} ${Math.round(v)})`;
			ink.fillText(
				glyph[Math.round(light * (glyph.length - 1))],
				shade * tile + 11,
				row * tile + 15,
			);
		}
	}
	let frame = 0,
		last = 0,
		t = 0.7,
		energy = 0,
		glow = 0.2,
		speed = 0.26,
		force = 0.15,
		dirty = true,
		previousState,
		previousPanel;
	let w = 0,
		h = 0,
		ratio = 1;
	let aimX = 0,
		aimY = 0,
		gazeX = 0,
		gazeY = 0,
		strength = 0,
		rotation = 0,
		momentum = 0,
		pitch = 0;
	let drag;
	const shape = { x: 0, y: 0, r: 0 };
	const ripples = [];
	const focus = { x: 0, y: 0, active: false };
	function hit(x, y) {
		return (
			shape.r > 0 && Math.hypot(x - shape.x, y - shape.y) <= shape.r * 1.08
		);
	}
	function point(x, y, active = true) {
		if (drag && active) {
			const dx = Math.max(-28, Math.min(28, x - drag.x));
			rotation += dx * 0.012;
			momentum = Math.max(-3, Math.min(3, dx * 0.19));
			pitch = Math.max(-0.4, Math.min(0.4, pitch + (y - drag.y) * 0.008));
			drag.x = x;
			drag.y = y;
		}
		focus.x = x;
		focus.y = y;
		focus.active = active;
		const reach = shape.r * 1.85;
		const near =
			active && reach
				? Math.max(0, 1 - Math.hypot(x - shape.x, y - shape.y) / reach)
				: 0;
		aimX = near ? ((x - shape.x) / reach) * near * 4 : 0;
		aimY = near ? ((y - shape.y) / reach) * near * 4 : 0;
		refresh();
		return active && hit(x, y);
	}
	function pulse(x, y) {
		if (!hit(x, y) || reduce.matches) return false;
		point(x, y);
		drag = { x, y };
		momentum = 0;
		ripples.push({
			x: (x - shape.x) / shape.r,
			y: (y - shape.y) / shape.r,
			at: performance.now(),
		});
		if (ripples.length > 3) ripples.shift();
		return true;
	}
	function release() {
		drag = undefined;
	}
	function measure() {
		w = canvas.clientWidth;
		h = canvas.clientHeight;
		ratio = Math.min(devicePixelRatio, 1.75);
		if (w && h) {
			canvas.width = Math.round(w * ratio);
			canvas.height = Math.round(h * ratio);
			ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		}
		dirty = true;
		refresh();
	}
	function refresh() {
		const { visible, state, panel } = read();
		if (previousState !== state || previousPanel !== panel) dirty = true;
		previousState = state;
		previousPanel = panel;
		if (!visible || document.hidden || !w || !h) {
			cancelAnimationFrame(frame);
			frame = 0;
			last = 0;
			return;
		}
		if (!frame && (!reduce.matches || dirty))
			frame = requestAnimationFrame(draw);
	}
	function draw(now) {
		frame = 0;
		const { state, meter, sensitivity, visible, panel = "home" } = read();
		if (!visible || document.hidden) {
			last = 0;
			return;
		}
		const still = reduce.matches;
		const interval =
			state === "SLEEP" && !focus.active
				? 150
				: panel !== "home"
					? 42
					: state === "IDLE" && !focus.active
						? 50
						: 16;
		if (!dirty && now - last < interval) {
			refresh();
			return;
		}
		const dt = Math.min(0.06, (now - last) / 1000);
		last = now;
		dirty = false;
		const [intensity, light, velocity] = levels[state] ?? levels.IDLE;
		let level = 0;
		const signal =
			meter && ["LISTENING", "SPEAKING", "IDLE"].includes(state) && !still;
		if (signal) {
			meter.getFloatTimeDomainData(samples);
			meter.getByteFrequencyData(bands);
			for (let i = 0; i < samples.length; i += 4)
				level += samples[i] * samples[i];
			level = Math.min(
				1,
				Math.sqrt(level / (samples.length / 4)) * 8 * sensitivity,
			);
		}
		energy += (level - energy) * (level > energy ? 0.43 : 0.15);
		glow = still ? light : glow + (light + energy * 0.46 - glow) * 0.13;
		force = still ? intensity : force + (intensity - force) * 0.08;
		speed += (velocity - speed) * 0.12;
		if (!still) t += dt * speed;
		if (!drag) {
			rotation += momentum * dt;
			momentum *= Math.exp(-5 * dt);
			pitch *= Math.exp(-3.2 * dt);
		}
		gazeX += (aimX - gazeX) * 0.13;
		gazeY += (aimY - gazeY) * 0.13;
		strength += (Number(focus.active) - strength) * 0.15;
		while (ripples.length && now - ripples[0].at >= 660) ripples.shift();
		const waves = still
			? []
			: ripples.map(({ x, y, at }) => {
					const age = (now - at) / 660;
					return { x, y, edge: age * 2.75, power: (1 - age) ** 1.7 };
				});
		const burst = (waves.at(-1)?.power ?? 0) * 0.8;
		ctx.clearRect(0, 0, w, h);
		const cx = w / 2 + (still ? 0 : gazeX * 13),
			cy = h * 0.424 + (still ? 0 : gazeY * 11);
		const radius =
			Math.min(w * 0.306, h * 0.268) *
			(1 +
				(still ? 0 : 0.013 * Math.sin(t * 4) + 0.085 * energy + burst * 0.035));
		shape.x = cx;
		shape.y = cy;
		shape.r = radius;
		const angle = t + (still ? 0 : gazeX * 0.48 + rotation);
		const sin = Math.sin(angle),
			cos = Math.cos(angle);
		const shadow = ctx.createRadialGradient(
			cx,
			cy,
			radius * 0.46,
			cx,
			cy,
			radius * 1.64,
		);
		shadow.addColorStop(0, "#020202ff");
		shadow.addColorStop(0.56, "#030303e8");
		shadow.addColorStop(0.77, "#0404049e");
		shadow.addColorStop(1, "#05050500");
		ctx.fillStyle = shadow;
		ctx.fillRect(
			cx - radius * 1.64,
			cy - radius * 1.64,
			radius * 3.28,
			radius * 3.28,
		);
		const halo = ctx.createRadialGradient(
			cx,
			cy,
			radius * 0.14,
			cx,
			cy,
			radius * 1.9,
		);
		halo.addColorStop(0, `rgba(224,224,224,${glow * 0.16 + burst * 0.11})`);
		halo.addColorStop(1, "rgba(224,224,224,0)");
		ctx.fillStyle = halo;
		ctx.fillRect(0, 0, w, h);
		const scanning = ["THINKING", "TRANSCRIBING", "PROCESSING"].includes(state);
		const behindSettings = panel === "settings" ? 0.18 : 0;
		const latitude = Math.sin(t * 3);
		if (!still && (scanning || state === "SPEAKING")) {
			const angle = t * 2 - 0.5,
				sweep = 0.55 + energy * 0.8;
			ctx.lineWidth = 1;
			ctx.strokeStyle = `rgba(230,230,230,${0.14 + energy * 0.43})`;
			ctx.beginPath();
			ctx.arc(cx, cy, radius * 1.055, angle, angle + sweep);
			ctx.stroke();
		}
		const tilt = still ? 0 : Math.sin(t * 0.77) * 0.06 + gazeY * 0.17 + pitch;
		for (const [x, y, z, offset, band] of points) {
			const depth = z * cos - x * sin;
			if (depth < -0.08) continue;
			const u = x * cos + z * sin;
			const wave = still ? 0 : Math.sin(y * 8 + t * 4 + offset);
			const spectral = signal && state === "SPEAKING" ? bands[band] / 255 : 0;
			const warp =
				1 +
				(0.029 + 0.063 * force + energy * 0.1) * wave +
				spectral * energy * 0.07;
			const scan = scanning
				? Math.max(0, 1 - 6 * Math.abs(y - latitude)) * 0.18
				: 0;
			let sx = cx + u * radius * warp,
				sy = cy + (y + tilt * depth) * radius * warp;
			const near = still
				? 0
				: strength *
					Math.max(
						0,
						1 - ((sx - focus.x) ** 2 + (sy - focus.y) ** 2) / 92 ** 2,
					);
			let rippleLight = 0;
			for (const wave of waves) {
				const dx = u - wave.x;
				const dy = y + tilt * depth - wave.y;
				const distance = Math.hypot(dx, dy);
				const crest =
					Math.max(0, 1 - Math.abs(distance - wave.edge) * 8) ** 2 * wave.power;
				rippleLight += crest * 0.43;
				sx += dx * crest * radius * 0.14;
				sy += dy * crest * radius * 0.14;
			}
			const light = Math.max(
				0,
				Math.min(
					1,
					0.3 +
						depth * 0.39 -
						y * 0.24 -
						u * 0.13 +
						glow * 0.38 +
						behindSettings +
						scan +
						near * 0.39 +
						rippleLight +
						burst * 0.2,
				),
			);
			const shade = Math.round(light * (shades - 1));
			ctx.drawImage(
				atlas,
				shade * tile,
				state === "SLEEP" ? tile : 0,
				tile,
				tile,
				sx - 5,
				sy - 6,
				10,
				10,
			);
		}
		refresh();
	}
	const observer = new ResizeObserver(measure);
	observer.observe(canvas);
	window.addEventListener("resize", measure);
	document.addEventListener("visibilitychange", refresh);
	reduce.addEventListener("change", () => {
		release();
		ripples.length = 0;
		dirty = true;
		refresh();
	});
	measure();
	return { refresh, point, pulse, release, hit };
}
