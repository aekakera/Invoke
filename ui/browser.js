const $ = (id) => document.getElementById(id);
const api = window.assistantBrowser;
function show({ address, back }) {
	if (document.activeElement !== $("address")) $("address").value = address;
	$("back").disabled = !back;
	$("reload").disabled = !address;
}
async function run(command, value) {
	$("error").hidden = true;
	try {
		show(await api.control(command, value));
	} catch (error) {
		$("error").textContent = String(error.message).replace(
			/^.*?Error invoking remote method '[^']+': (Error: )?/u,
			"",
		);
		$("error").hidden = false;
	}
}
$("bar").onsubmit = (event) => {
	event.preventDefault();
	const input = $("address");
	const query = input.value.trim();
	if (query) {
		input.blur();
		void run("go", query);
	}
};
$("back").onclick = () => void run("back");
$("reload").onclick = () => void run("reload");
api.onState(show);
void run("initial");
