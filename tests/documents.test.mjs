import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { readDocument, resolveDocument } from "../dist/main/documents.js";

const signal = new AbortController().signal;

function pdf(objects) {
	const chunks = [Buffer.from("%PDF-1.4\n")];
	let current = chunks[0].length;
	const offsets = [];
	for (const [index, value] of objects.entries()) {
		offsets.push(current);
		const row = Buffer.concat([
			Buffer.from(`${index + 1} 0 obj\n`),
			Buffer.from(value),
			Buffer.from("\nendobj\n"),
		]);
		chunks.push(row);
		current += row.length;
	}
	chunks.push(
		Buffer.from(
			[
				`xref\n0 ${objects.length + 1}`,
				"0000000000 65535 f ",
				...offsets.map(
					(offset) => `${String(offset).padStart(10, "0")} 00000 n `,
				),
				`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${current}\n%%EOF\n`,
			].join("\n"),
		),
	);
	return Buffer.concat(chunks);
}

function stream(data, options = "") {
	return Buffer.concat([
		Buffer.from(
			`<< /Length ${Buffer.byteLength(data)} ${options} >>\nstream\n`,
		),
		Buffer.from(data),
		Buffer.from("\nendstream"),
	]);
}

test("reads DOCX, PDF text and a scanned PDF by extracting the first page image", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "assistant-documents-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const catalog = "<< /Type /Catalog /Pages 2 0 R >>";
	const pages = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
	const textPdf = join(dir, "contract.pdf");
	await writeFile(
		textPdf,
		pdf([
			catalog,
			pages,
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
			stream("BT /F1 18 Tf 20 85 Td (TEST VALUE 4827) Tj ET"),
			"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		]),
	);
	assert.match(
		(await readDocument(textPdf, [], signal)).text,
		/TEST VALUE 4827/u,
	);

	const canvas = createCanvas(300, 150);
	const pen = canvas.getContext("2d");
	pen.fillStyle = "#fff";
	pen.fillRect(0, 0, 300, 150);
	pen.fillStyle = "#000";
	pen.font = "22px Arial";
	pen.fillText("SCAN 4827", 50, 70);
	const scanned = join(dir, "scan.pdf");
	await writeFile(
		scanned,
		pdf([
			catalog,
			pages,
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>",
			stream("q 300 0 0 150 0 0 cm /Im1 Do Q"),
			stream(
				canvas.toBuffer("image/jpeg"),
				"/Type /XObject /Subtype /Image /Width 300 /Height 150 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
			),
		]),
	);
	const image = await readDocument(scanned, [], signal);
	assert.match(image.text, /страницы 1 из 1/u);
	assert.match(image.image, /^data:image\/jpeg;base64,/u);
	assert.equal(image.source.title, "scan.pdf");

	const rootRequire = createRequire(import.meta.url);
	const Zip = createRequire(rootRequire.resolve("mammoth/package.json"))(
		"jszip",
	);
	const zip = new Zip();
	zip.file(
		"[Content_Types].xml",
		'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
	);
	zip.file(
		"_rels/.rels",
		'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
	);
	zip.file(
		"word/document.xml",
		'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>ОТЧЁТ 4827</w:t></w:r></w:p></w:body></w:document>',
	);
	const word = join(dir, "отчёт.docx");
	await writeFile(word, await zip.generateAsync({ type: "nodebuffer" }));
	assert.match((await readDocument(word, [], signal)).text, /ОТЧЁТ 4827/u);
});

test("finds named files and refuses ambiguous matches and connection secrets", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "assistant-paths-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const nested = join(dir, "проекты");
	await mkdir(nested);
	await writeFile(join(nested, "отчёт.txt"), "текст");
	assert.equal(
		await resolveDocument("«отчёт.txt»", [dir], signal),
		await realpath(join(nested, "отчёт.txt")),
	);
	const other = join(dir, "другая папка");
	await mkdir(other);
	await writeFile(join(other, "отчёт.txt"), "копия");
	await assert.rejects(
		resolveDocument("отчёт.txt", [dir], signal),
		/несколько файлов/u,
	);
	await assert.rejects(
		readDocument(
			join(nested, "отчёт.txt"),
			[join(nested, "отчёт.txt")],
			signal,
		),
		/настройки подключения/u,
	);
});
