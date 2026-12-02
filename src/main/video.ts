const youtubeNames =
	/(?:\b(?:youtube|you tube)\b|(?<!\p{L})(?:ютуб|ютуп|утуп|ютьюб)[аеуы]?(?!\p{L}))/iu;
const youtubeSuffix =
	/(?:^|\s+)(?:(?:на|в|on)\s+)?(?:youtube|you tube|ютуб|ютуп|утуп|ютьюб)[аеуы]?[\s.!?]*$/iu;
const videoNoun = "(?:видео|ролик|клип|video)(?![\\p{L}\\p{N}])";
const videoWord = new RegExp(`(?<![\\p{L}\\p{N}])${videoNoun}`, "iu");
const recommendation =
	/(?:из|среди|в)\s+(?:(?:моих|моей|моём|моем|своих)\s+)?(?:р[еэ]к[оа]м+[еиэ]нд\p{L}*|лент[ые])|\b(?:my|home)\s+recommendations?\b/iu;
const videoId = /^[\w-]{11}$/u;
const publicVideo = "jNQXAC9IVRw"; // "Me at the zoo", a short, public video.
export const youtubeHome = "https://www.youtube.com/";
const watchUrl = (id: string) =>
	new URL(`https://www.youtube.com/watch?v=${id}`);

export function youtubeWatch(id: string) {
	return videoId.test(id) ? watchUrl(id).href : undefined;
}

export function youtubeLink(value: string) {
	if (!URL.canParse(value)) return;
	const url = new URL(value);
	if (
		!["https:", "http:"].includes(url.protocol) ||
		url.username ||
		url.password
	)
		return;
	const [, path, id] = url.pathname.split("/");
	if (url.hostname === "youtu.be" && videoId.test(path)) return watchUrl(path);
	if (
		!["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)
	)
		return;
	const candidate =
		path === "watch"
			? url.searchParams.get("v")
			: path === "shorts" || path === "live"
				? id
				: null;
	if (candidate && videoId.test(candidate)) return watchUrl(candidate);
}

export function videoIntent(command: string):
	| {
			action:
				| "play_video"
				| "play_recommendation"
				| "search_video"
				| "open_site";
			argument: string;
	  }
	| undefined {
	const parts = command.match(
		/^(открой|откройте|включи|покажи|найди|поищи|запусти|посмотри|play|open|watch|find|search for)\s+(.+)$/iu,
	);
	if (!parts) return;
	const requested = parts[2].replace(/^(?:мне|для меня|me)\s+/iu, "");
	if (
		videoWord.test(requested) &&
		(recommendation.test(requested) ||
			(youtubeNames.test(requested) &&
				/(?:на|с)\s+главно(?:й|ю)(?!\p{L})/iu.test(requested)))
	)
		return { action: "play_recommendation", argument: "" };
	const head = requested.replace(
		/^(?:на|в|on)\s+(?:youtube|ютубе?|ютупе?|утупе?|ютьюбе?)\s+/iu,
		"",
	);
	const direct = youtubeLink(head);
	if (direct) return { action: "play_video", argument: direct.href };
	if (
		/^(?:youtube|you tube|ютуб|ютуп|утуп|ютьюб)(?:\.com)?$/iu.test(head) &&
		/^(открой|откройте|open|запусти)$/iu.test(parts[1])
	)
		return { action: "open_site", argument: youtubeHome };
	const match = head.match(
		new RegExp(
			`^(?:(любое|любой|первое|первый|any|a)\\s+)?${videoNoun}\\s*(.*)$`,
			"iu",
		),
	);
	const search = /^(найди|поищи|find|search)/iu.test(parts[1]);
	if (!match) {
		if (!youtubeNames.test(requested) || !search) return;
		const topic = head
			.replace(youtubeSuffix, "")
			.replace(/^(?:на|в|on)\s+(?:youtube|ютубе?)\s+/iu, "")
			.trim();
		if (topic && topic !== requested)
			return { action: "search_video", argument: topic };
		return;
	}
	const argument = match[2]
		.replace(youtubeSuffix, "")
		.replace(/^(?:на имя|по запросу|на тему|про|о|about|of)\s+/iu, "")
		.replace(/^[\s"'«».,:–-]+|[\s"'«».,!?]+$/gu, "")
		.trim();
	return {
		action: search && !match[1] && argument ? "search_video" : "play_video",
		argument,
	};
}

export function videoSearch(query: string) {
	const url = new URL("https://www.youtube.com/results");
	url.searchParams.set("search_query", query.trim() || "видео");
	return url;
}

export function firstVideo(html: string): string | undefined {
	const source = html.match(
		/(?:\bvar\s+ytInitialData\s*=\s*|window\s*\[\s*["']ytInitialData["']\s*\]\s*=\s*)(\{[\s\S]*?\});?\s*<\/script>/u,
	)?.[1];
	if (!source) return;
	try {
		const data = JSON.parse(source);
		const roots = data?.contents;
		const pending = [
			roots?.twoColumnSearchResultsRenderer?.primaryContents ??
				roots?.sectionListRenderer ??
				roots?.singleColumnSearchResultsRenderer ??
				roots,
		];
		for (let visited = 0; pending.length && visited < 3000; visited++) {
			const node = pending.shift();
			if (!node || typeof node !== "object") continue;
			const card = node.lockupViewModel;
			const id =
				node.videoRenderer?.videoId ??
				node.compactVideoRenderer?.videoId ??
				node.videoWithContextRenderer?.videoId ??
				(card?.contentType === "LOCKUP_CONTENT_TYPE_VIDEO"
					? card.contentId
					: undefined);
			if (typeof id === "string" && videoId.test(id)) return id;
			for (const key of [
				"contents",
				"content",
				"items",
				"sectionListRenderer",
				"itemSectionRenderer",
			])
				if (Array.isArray(node[key])) pending.push(...node[key].slice(0, 200));
				else if (node[key]) pending.push(node[key]);
		}
	} catch {
		/* YouTube may return an interstitial instead of results. */
	}
}

export async function resolveVideo(query: string, signal: AbortSignal) {
	signal.throwIfAborted();
	const direct = youtubeLink(query);
	if (direct) return { url: direct.href, fallback: false };
	if (!query.trim())
		return { url: watchUrl(publicVideo).href, fallback: false };

	const search = videoSearch(query);
	for (const host of ["www.youtube.com", "m.youtube.com"]) {
		try {
			const url = new URL(search);
			url.hostname = host;
			const res = await fetch(url, {
				signal: AbortSignal.any([signal, AbortSignal.timeout(2200)]),
				headers: { "Accept-Language": "ru,en;q=0.8" },
			});
			if (res.ok) {
				const id = firstVideo(await res.text());
				if (id) return { url: watchUrl(id).href, fallback: false };
			} else void res.body?.cancel().catch(() => {});
		} catch {
			signal.throwIfAborted();
		}
	}
	signal.throwIfAborted();
	return { url: search.href, fallback: true };
}
