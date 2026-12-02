// Fish returns one audio file per utterance. Estimate phrase boundaries within
// that file and drive them from the audio clock so pauses never advance text.
export function captionTrack(text) {
	const cues = [];
	let line = "",
		weight = 0;
	function finish() {
		if (!line) return;
		weight += [...line].length + (/[.!?…]$/u.test(line) ? 5 : 1);
		cues.push({ line, end: weight });
		line = "";
	}
	for (const word of text.trim().split(/\s+/u)) {
		if (line && line.length + word.length >= 42) finish();
		line += (line ? " " : "") + word;
		if (/[.!?…][»"']?$/u.test(word)) finish();
	}
	finish();
	let index = 0;
	return (fraction) => {
		while (index < cues.length - 1 && fraction * weight >= cues[index].end)
			index++;
		return cues[index]?.line ?? "";
	};
}
