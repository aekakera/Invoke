import test from "node:test";
import assert from "node:assert/strict";
import { videoQuery, firstVideo, resolveVideo } from "../dist/main/video.js";
const query = "Открой любое видео на имя Максима на утупе";
test("spoken YouTube request retains the subject", () => {
	assert.equal(videoQuery(query), "Максима");
	assert.equal(videoQuery("открой youtube"), undefined);
	assert.equal(videoQuery("что такое видео"), undefined);
});
test("search opens a watch URL for the first video, skipping playlists", async (t) => {
	const data = {
		contents: {
			twoColumnSearchResultsRenderer: {
				primaryContents: {
					sectionListRenderer: {
						contents: [
							{
								itemSectionRenderer: {
									contents: [
										{
											lockupViewModel: {
												contentId: "playlist123",
												contentType: "LOCKUP_CONTENT_TYPE_PLAYLIST",
											},
										},
										{
											lockupViewModel: {
												contentId: "abc12345678",
												contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
											},
										},
									],
								},
							},
						],
					},
				},
			},
		},
	};
	const html = `<script>var ytInitialData = ${JSON.stringify(data)};</script>`;
	assert.equal(firstVideo(html), "abc12345678");
	t.mock.method(globalThis, "fetch", async (url) => {
		assert.equal(url.searchParams.get("search_query"), "Максима");
		return new Response(html);
	});
	assert.equal(
		(await resolveVideo(videoQuery(query), new AbortController().signal)).url,
		"https://www.youtube.com/watch?v=abc12345678",
	);
});
