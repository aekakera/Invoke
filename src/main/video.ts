const platform =
	/(?:на\s+|on\s+)?(?:ютуб[а-я]*|ютуп[а-я]*|утуп[а-я]*|ютьюб[а-я]*|youtube)/giu;

export function videoQuery(text: string): string | undefined {
	if (
		!/(?:видео|ролик|клип|video|ютуб|youtube|утуп)/iu.test(text) ||
		!/(?:откр|включ|покаж|найди|запусти|play|open|watch|любое видео)/iu.test(
			text,
		)
	)
		return;
	const query = text
		.replace(platform, " ")
		.replace(
			/^(?:пожалуйста[, ]*)?(?:открой|открыть|включи|покажи|найди|запусти|play|open|watch)\s*/iu,
			"",
		)
		.replace(
			/(?:любое|любой|первое|первый|any|a)\s+(?=видео|ролик|клип|video)/giu,
			"",
		)
		.replace(
			/^(?:видео|ролик|клип|video)\s*(?:на имя|по запросу|про|о|about|of)?\s*/iu,
			"",
		)
		.replace(/^[\s"'«».,:–-]+|[\s"'«».,!?]+$/gu, "")
		.trim();
	return query || undefined;
}

export function firstVideo(html: string): string | undefined {
	const payload = html.match(
		/(?:var\s+ytInitialData\s*=\s*|window\["ytInitialData"\]\s*=\s*)(\{[^\n]*?\});\s*<\/script>/u,
	)?.[1];
	if (!payload) return;
	const rows =
		JSON.parse(payload)?.contents?.twoColumnSearchResultsRenderer
			?.primaryContents?.sectionListRenderer?.contents;
	for (const group of Array.isArray(rows) ? rows : []) {
		for (const item of group.itemSectionRenderer?.contents || []) {
			const card = item.lockupViewModel;
			const id =
				item.videoRenderer?.videoId ??
				(card?.contentType === "LOCKUP_CONTENT_TYPE_VIDEO"
					? card.contentId
					: undefined);
			if (typeof id === "string" && /^[\w-]{11}$/u.test(id)) return id;
		}
	}
}

export async function resolveVideo(query: string, signal: AbortSignal) {
	const search = new URL("https://www.youtube.com/results");
	search.searchParams.set("search_query", query);
	for (const host of ["www.youtube.com", "m.youtube.com"]) {
		try {
			const url = new URL(search);
			url.hostname = host;
			const res = await fetch(url, {
				signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
				headers: { "Accept-Language": "ru,en;q=0.8" },
			});
			if (res.ok) {
				const html = await res.text();
				const id = firstVideo(html);
				if (id)
					return {
						url: `https://www.youtube.com/watch?v=${id}`,
						text: "Видео открыто.",
					};
			}
		} catch {
			signal.throwIfAborted();
		}
	}
	return {
		url: search.href,
		text: "Открыл результаты поиска. Прямую ссылку получить не удалось.",
	};
}
