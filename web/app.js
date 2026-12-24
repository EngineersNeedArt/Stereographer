const DPI = 450;
const CARD_WIDTH = 7;			// Inches
const CARD_HEIGHT = 3.5;
const PICTURE_EDGE = 3;
const PICTURE_TOP = 0.125;
const PICTURE_X = { left: 0.5, right: 3.5 };

const $ = (id) => document.getElementById (id);
const canvas = $("canvas");
const context = canvas.getContext ("2d");
const sliders = ["pan", "separation", "straighten", "brightness", "contrast", "saturation", "warmth"].map ($);
const checkboxes = [$("match"), $("levels")];
const targets = { left: $("target-left"), right: $("target-right") };
const images = { left: null, right: null };		// ImageBitmaps
const samples = new WeakMap ();					// Small copy of each ImageBitmap's pixels, for measuring color
const mask = new Image ();
let sourceName = "";

// MARK: - Drawing

const clamp = (value, low, high) => Math.min (Math.max (value, low), high);

// Draws the photo to fill a picture-sized square whose top left corner is at x, y (pixels).
function drawPicture (context, image, x, y, pan) {
	const edge = PICTURE_EDGE * DPI;
	const sourceEdge = Math.min (image.width, image.height);
	const angle = $("straighten").valueAsNumber * 0.15;		// Radians

	// Enlarge just enough that the rotated picture still fills the square.
	const scale = (edge / sourceEdge) * (Math.cos (angle) + Math.abs (Math.sin (angle)));
	const slack = Math.max (image.width - image.height, 0) / 2;

	context.save ();
	context.beginPath ();
	context.rect (x, y, edge, edge);
	context.clip ();
	context.translate (x + edge / 2, y + edge / 2);
	context.scale (scale, scale);
	context.rotate (-angle);		// Counterclockwise to the right, as in the Mac app.
	context.drawImage (image, pan * slack - image.width / 2, -image.height / 2);
	context.restore ();
}

// Scaled and cropped photos, kept so that changing a color doesn't mean scaling them again.
const cropped = { left: null, right: null };

function drawAdjustedPicture (side, pan, tables, saturation) {
	const x = PICTURE_X[side] * DPI;
	const y = PICTURE_TOP * DPI;
	const top = Math.floor (y);		// Pixels can only be placed on whole rows.
	const image = images[side];
	const angle = $("straighten").valueAsNumber;

	let crop = cropped[side];
	if (crop?.image !== image || crop.pan !== pan || crop.angle !== angle) {
		const canvas = crop?.canvas ?? document.createElement ("canvas");
		if (!crop) {
			canvas.width = PICTURE_EDGE * DPI;
			canvas.height = PICTURE_EDGE * DPI + 1;
		}
		const context = canvas.getContext ("2d", { willReadFrequently: true });
		context.imageSmoothingQuality = "high";
		context.fillStyle = "white";
		context.fillRect (0, 0, canvas.width, canvas.height);
		drawPicture (context, image, 0, y - top, pan);
		crop = cropped[side] = {
			canvas, image, pan, angle,
			pixels: context.getImageData (0, 0, canvas.width, canvas.height),
			adjusted: crop?.adjusted ?? context.createImageData (canvas.width, canvas.height)
		};
	}
	applyAdjustments (crop.pixels, crop.adjusted, tables, saturation);
	context.putImageData (crop.adjusted, x, top);
}

function drawTitle (text) {
	const setSize = (points) => { context.font = `${points * DPI / 72}px "Special Elite"`; };
	setSize (10);
	const width = context.measureText (text).width;
	const available = (PICTURE_EDGE - 0.1) * DPI;
	if (width > available) {
		setSize (10 * available / width);		// Keep long titles from running into each other.
	}
	context.textAlign = "center";
	const baseline = CARD_HEIGHT - 0.2;
	const draw = (x, y, color) => {
		context.fillStyle = color;
		context.fillText (text, x * DPI, y * DPI);
	};
	// The small sideways offsets make the text float slightly in front of its shadow.
	const offset = 0.003;
	draw (2 - offset, baseline + offset, "rgb(0 0 0 / .25)");
	draw (5 - offset, baseline + offset, "rgb(0 0 0 / .25)");
	draw (2 - offset, baseline, "rgb(0 0 0 / .55)");
	draw (5 + offset, baseline, "rgb(0 0 0 / .55)");
}

function render () {
	const pan = $("pan").valueAsNumber;
	const separation = $("separation").valueAsNumber / 4;

	context.imageSmoothingQuality = "high";
	context.fillStyle = "white";
	context.fillRect (0, 0, canvas.width, canvas.height);
	const pans = { left: clamp (pan - separation, -1, 1), right: clamp (pan + separation, -1, 1) };
	const plan = planAdjustments ({ left: samples.get (images.left), right: samples.get (images.right) }, {
		brightness: $("brightness").valueAsNumber,
		contrast: $("contrast").valueAsNumber,
		saturation: $("saturation").valueAsNumber,
		warmth: $("warmth").valueAsNumber,
		match: $("match").checked,
		levels: $("levels").checked
	});
	for (const side of ["left", "right"]) {
		if (!images[side]) {
			continue;
		}
		if (plan) {
			drawAdjustedPicture (side, pans[side], plan[side], plan.saturation);
		} else {
			drawPicture (context, images[side], PICTURE_X[side] * DPI, PICTURE_TOP * DPI, pans[side]);
		}
	}
	if (mask.complete && mask.naturalWidth) {
		context.drawImage (mask, 0, 0, canvas.width, canvas.height);
	}
	drawTitle ($("title").value);
}

let renderPending = false;
function scheduleRender () {
	if (!renderPending) {
		renderPending = true;
		requestAnimationFrame (() => {
			renderPending = false;
			render ();
		});
	}
}

// MARK: - Loading

function showMessage (text, isError = false) {
	$("message").textContent = text;
	$("message").classList.toggle ("error", isError);
}

function updateState () {
	for (const side of ["left", "right"]) {
		const empty = !images[side];
		targets[side].classList.toggle ("empty", empty);
		targets[side].firstElementChild.textContent = empty ? `Drop ${side} image or MPO` : "";
		targets[side].setAttribute ("aria-label", `${empty ? "Choose" : "Replace"} ${side} image`);
		targets[side].title = empty ? "" : `Replace ${side} image`;
	}
	$("export").disabled = !(images.left && images.right);
	$("swap").disabled = !(images.left || images.right);
	scheduleRender ();
}

function setImage (side, bitmap) {
	images[side]?.close ();
	images[side] = bitmap;
	samples.set (bitmap, samplePhoto (bitmap));
}

// Returns one bitmap for an ordinary image, or two for a stereo file.
async function decodeFile (file) {
	const isMPO = /\.mpo$/i.test (file.name);
	const pair = extractStereoPair (await file.arrayBuffer (), isMPO);
	if (isMPO && !pair) {
		throw new Error (`Couldn't find a left and right image in ${file.name}.`);
	}
	try {
		return await Promise.all ((pair ?? [file]).map ((blob) => createImageBitmap (blob)));
	} catch (error) {
		throw new Error (`This browser can't read ${file.name}. Try a JPEG or PNG version.`);
	}
}

// side is null when the files weren't aimed at a particular half of the card.
async function loadFiles (fileList, side) {
	const files = [...fileList].sort ((a, b) => a.name.localeCompare (b.name, undefined, { numeric: true }));
	if (files.length === 0) {
		return;
	}
	showMessage ("Loading…");
	try {
		const first = await decodeFile (files[0]);
		let used = files.slice (0, 1);
		if (first.length === 2) {
			setImage ("left", first[0]);
			setImage ("right", first[1]);
		} else if (files.length > 1) {
			const second = await decodeFile (files[1]);
			setImage ("left", first[0]);
			setImage ("right", second[0]);
			used = files.slice (0, 2);
		} else {
			setImage (side ?? (images.left && !images.right ? "right" : "left"), first[0]);
		}
		sourceName = files[0].name.replace (/\.[^.]+$/, "");
		showMessage (used.map ((file) => file.name).join (" (left), ") + (used.length === 2 ? " (right)" : ""));
	} catch (error) {
		showMessage (error.message, true);
	}
	updateState ();
}

// MARK: - Export

// Browsers don't record a print resolution in the JPEGs they make, so replace whatever header
// was written with a JFIF one that does. Without it the card won't open at 7 inches wide.
function setJPEGDensity (buffer, dpi) {
	const bytes = new Uint8Array (buffer);
	const header = new Uint8Array ([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1,
		1, dpi >> 8, dpi & 0xFF, dpi >> 8, dpi & 0xFF, 0, 0]);
	let position = 2;
	while (bytes[position] === 0xFF && (bytes[position + 1] === 0xE0 || bytes[position + 1] === 0xE1)) {
		position += 2 + (bytes[position + 2] << 8 | bytes[position + 3]);
	}
	return new Blob ([header, bytes.subarray (position)], { type: "image/jpeg" });
}

async function makeCard () {
	await ready;
	render ();
	const blob = await new Promise ((resolve) => canvas.toBlob (resolve, "image/jpeg", 1));
	if (!blob) {
		throw new Error ("The browser couldn't create the image.");
	}
	return setJPEGDensity (await blob.arrayBuffer (), DPI);
}

async function exportCard () {
	try {
		const url = URL.createObjectURL (await makeCard ());
		const link = document.createElement ("a");
		const name = ($("title").value.trim () || sourceName || "Stereo card").replace (/[\/\\:*?"<>|]/g, "-");
		link.href = url;
		link.download = `${name}.jpg`;
		link.click ();
		setTimeout (() => URL.revokeObjectURL (url), 60000);
		showMessage (`Exported ${link.download}: 7 × 3½ inches at ${DPI} DPI.`);
	} catch (error) {
		showMessage (`Export failed. ${error.message}`, true);
	}
}

// MARK: - Actual size

// Stored in physical pixels per inch, so zooming the page doesn't upset the calibration.
const PPI_KEY = "stereographer.physicalPPI";
let physicalPPI = null;
try {
	physicalPPI = parseFloat (localStorage.getItem (PPI_KEY)) || null;
} catch (error) {
	// Storage can be blocked; calibration then lasts only for this visit.
}

function updateSize () {
	const ppi = physicalPPI ? physicalPPI / devicePixelRatio : 96;
	const available = $("card").parentElement.clientWidth - 32;
	const wanted = CARD_WIDTH * ppi;
	const width = Math.min (wanted, available);
	$("card").style.width = `${width}px`;
	$("ppi").value = ppi;
	$("credit-card").style.width = `${3.370 * ppi}px`;
	$("credit-card").style.height = `${2.125 * ppi}px`;
	$("size-status").textContent = !physicalPPI ? "not calibrated for this screen"
		: wanted > available ? `window too narrow, showing ${Math.round (100 * width / wanted)}%` : "calibrated";
}

$("ppi").addEventListener ("input", () => {
	physicalPPI = $("ppi").valueAsNumber * devicePixelRatio;
	try {
		localStorage.setItem (PPI_KEY, physicalPPI);
	} catch (error) {
		// As above.
	}
	updateSize ();
});
window.addEventListener ("resize", updateSize);

// MARK: - Events

let chosenSide = null;
function chooseFiles (side) {
	chosenSide = side;
	$("file").value = "";		// So that choosing the same file again still counts as a change.
	$("file").click ();
}
$("file").addEventListener ("change", () => loadFiles ($("file").files, chosenSide));
$("open").addEventListener ("click", () => chooseFiles (null));
for (const target of Object.values (targets)) {
	target.addEventListener ("click", () => chooseFiles (target.dataset.side));
}

// Listen on the whole window so a near miss doesn't make the browser navigate to the photo.
const targetAt = (event) => event.target.closest?.(".target") ?? null;
function highlight (over) {
	for (const target of Object.values (targets)) {
		target.classList.toggle ("over", target === over);
	}
}
window.addEventListener ("dragover", (event) => {
	if (event.dataTransfer.types.includes ("Files")) {
		event.preventDefault ();
		event.dataTransfer.dropEffect = "copy";
		highlight (targetAt (event));
	}
});
window.addEventListener ("dragleave", (event) => {
	if (!event.relatedTarget) {
		highlight (null);
	}
});
window.addEventListener ("drop", (event) => {
	highlight (null);
	if (event.dataTransfer.types.includes ("Files")) {
		event.preventDefault ();
		loadFiles (event.dataTransfer.files, targetAt (event)?.dataset.side ?? null);
	}
});

for (const input of [...sliders, ...checkboxes, $("title")]) {
	input.addEventListener ("input", scheduleRender);
}
$("swap").addEventListener ("click", () => {
	[images.left, images.right] = [images.right, images.left];
	updateState ();
});
$("reset").addEventListener ("click", () => {
	sliders.forEach ((slider) => { slider.value = 0; });
	checkboxes.forEach ((checkbox) => { checkbox.checked = false; });
	scheduleRender ();
});
$("export").addEventListener ("click", exportCard);

mask.src = CARD_MASK_URL;
const ready = Promise.all ([mask.decode (), document.fonts.load ('20px "Special Elite"')]);
ready.then (scheduleRender, () => showMessage ("Couldn't load the card artwork. Try reloading the page.", true));
updateSize ();
updateState ();
