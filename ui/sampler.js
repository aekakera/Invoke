class Sampler extends AudioWorkletProcessor {
	constructor() {
		super();
		this.chunk = new Float32Array(2048);
		this.offset = 0;
	}
	process(inputs) {
		const data = inputs[0]?.[0];
		if (data)
			for (const sample of data) {
				this.chunk[this.offset++] = sample;
				if (this.offset === this.chunk.length) {
					this.port.postMessage(this.chunk, [this.chunk.buffer]);
					this.chunk = new Float32Array(2048);
					this.offset = 0;
				}
			}
		return true;
	}
}
registerProcessor("sampler", Sampler);
