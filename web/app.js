const DPI = 450;
const CARD_WIDTH = 7;			// Inches
const CARD_HEIGHT = 3.5;
const PICTURE_EDGE = 3;
const MIN_PHOTO_DPI = 300;		// Zooming stops when the photo's own pixels get this coarse in print.
const PICTURE_TOP = 0.125;
const PICTURE_X = { left: 0.5, right: 3.5 };

const $ = (id) => document.getElementById (id);
const canvas = $("canvas");
const context = canvas.getContext ("2d");
const sliders = ["zoom", "separation", "straighten", "shadows", "highlights", "saturation", "warmth"].map ($);
const targets = { left: $("target-left"), right: $("target-right") };
const images = { left: null, right: null };		// ImageBitmaps
let framing = { x: 0, y: 0 };					// Set by dragging on the card; see geometry.js
let alignment = NO_ALIGNMENT;					// Set in the Align dialog
const samples = new WeakMap ();					// Small copy of each ImageBitmap's pixels, for measuring color
const mask = new Image ();
const NEUTRAL_LEVELS = { low: 0, midtones: 0, high: 255 };
const levels = { ...NEUTRAL_LEVELS };
let enhanced = { sliders: {}, levels: {} };		// What the Auto enhance button chose
let sourceName = "";

// MARK: - Drawing

const clamp = (value, low, high) => Math.min (Math.max (value, low), high);

const MIN_PIXELS = PICTURE_EDGE * MIN_PHOTO_DPI;

function currentPlacement () {
	return placePhotos (images, alignment, {
		zoom: $("zoom").valueAsNumber,
		separation: $("separation").valueAsNumber,
		angle: $("straighten").valueAsNumber * 0.15,		// Radians
		framing
	}, MIN_PIXELS, PICTURE_EDGE * DPI);
}

// Draws the photo to fill a picture-sized square whose top left corner is at x, y (pixels).
function drawPicture (context, image, x, y, place) {
	const edge = PICTURE_EDGE * DPI;

	context.save ();
	context.beginPath ();
	context.rect (x, y, edge, edge);
	context.clip ();
	context.translate (x + edge / 2, y + edge / 2);
	context.scale (place.scale, place.scale);
	context.rotate (-place.angle);		// Counterclockwise to the right, as in the Mac app.
	context.translate (place.x, place.y);
	context.rotate (place.turn);
	context.drawImage (image, -image.width / 2, -image.height / 2);
	context.restore ();
}

// Scaled and cropped photos, kept so that changing a color doesn't mean scaling them again.
const cropped = { left: null, right: null };

function drawAdjustedPicture (side, place, tables, saturation) {
	const x = PICTURE_X[side] * DPI;
	const y = PICTURE_TOP * DPI;
	const top = Math.floor (y);		// Pixels can only be placed on whole rows.
	const image = images[side];

	let crop = cropped[side];
	if (crop?.image !== image || Object.keys (place).some ((key) => crop.place[key] !== place[key])) {
		const canvas = crop?.canvas ?? document.createElement ("canvas");
		if (!crop) {
			canvas.width = PICTURE_EDGE * DPI;
			canvas.height = PICTURE_EDGE * DPI + 1;
		}
		const context = canvas.getContext ("2d", { willReadFrequently: true });
		context.imageSmoothingQuality = "high";
		context.fillStyle = "white";
		context.fillRect (0, 0, canvas.width, canvas.height);
		drawPicture (context, image, 0, y - top, place);
		crop = cropped[side] = {
			canvas, image, place,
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

const currentSamples = () => ({ left: samples.get (images.left), right: samples.get (images.right) });

function render () {
	context.imageSmoothingQuality = "high";
	context.fillStyle = "white";
	context.fillRect (0, 0, canvas.width, canvas.height);
	const placement = currentPlacement ();
	const plan = planAdjustments (currentSamples (), {
		shadows: $("shadows").valueAsNumber,
		highlights: $("highlights").valueAsNumber,
		saturation: $("saturation").valueAsNumber,
		warmth: $("warmth").valueAsNumber,
		match: $("match").checked,
		levels
	});
	for (const side of ["left", "right"]) {
		if (!images[side]) {
			continue;
		}
		if (plan) {
			drawAdjustedPicture (side, placement[side], plan[side], plan.saturation);
		} else {
			drawPicture (context, images[side], PICTURE_X[side] * DPI, PICTURE_TOP * DPI, placement[side]);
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

// MARK: - Levels

const LEVELS_GAP = 8;			// Closest the black and white points may get
const thumbs = { low: $("level-low"), midtones: $("level-midtones"), high: $("level-high") };

function drawHistogram () {
	const counts = countLevels (photosToMeasure (currentSamples (), $("match").checked));
	// Average neighbors, since matching the photos can leave gaps between levels.
	const smooth = Array.from (counts, (count, i) => ((counts[i - 1] ?? count) + count + (counts[i + 1] ?? count)) / 3);
	// Pure black and white often tower over the rest, so they don't set the scale.
	const peak = Math.max (...smooth.slice (2, -2), 1);
	const points = smooth.map ((count, i) => `L${i} ${(100 - 96 * Math.min (count / peak, 1)).toFixed (1)}`);
	$("histogram-shape").setAttribute ("d", `M0 100${points.join ("")}L255 100Z`);
}

// Where a thumb sits, from 0 to 255. The middle one marks the level that will become mid-gray.
function thumbLevel (name) {
	const { low, high, midtones } = levels;
	return name === "midtones" ? low + (high - low) * 0.5 ** (2 ** midtones) : levels[name];
}

function moveThumb (name, level) {
	const { low, high } = levels;
	if (name === "low") {
		levels.low = Math.round (clamp (level, 0, high - LEVELS_GAP));
	} else if (name === "high") {
		levels.high = Math.round (clamp (level, low + LEVELS_GAP, 255));
	} else {
		const position = clamp ((level - low) / (high - low), 0.001, 0.999);
		levels.midtones = clamp (Math.log2 (Math.log (position) / Math.log (0.5)), -2, 2);
	}
	updateLevels ();
}

function updateLevels () {
	for (const [name, thumb] of Object.entries (thumbs)) {
		const level = thumbLevel (name);
		thumb.style.left = `${100 * level / 255}%`;
		thumb.setAttribute ("aria-valuenow", Math.round (level));
	}
	$("clipped-low").setAttribute ("width", levels.low);
	$("clipped-high").setAttribute ("x", levels.high);
	$("clipped-high").setAttribute ("width", 255 - levels.high);
	scheduleRender ();
}

// The strip handles the pointer for all three thumbs, so that the nearest one is picked up
// even when they are close together.
$("level-thumbs").addEventListener ("pointerdown", (event) => {
	if (event.button !== 0) {
		return;
	}
	const strip = $("level-thumbs");
	const bounds = strip.getBoundingClientRect ();
	const levelAt = (event) => 255 * (event.clientX - bounds.left) / bounds.width;
	const start = levelAt (event);
	const distance = (name) => Math.abs (thumbLevel (name) - start);
	const name = Object.keys (thumbs).reduce ((a, b) => distance (b) < distance (a) ? b : a);
	if (distance (name) * bounds.width / 255 > 18) {
		return;
	}
	event.preventDefault ();
	thumbs[name].focus ({ focusVisible: false });
	strip.setPointerCapture (event.pointerId);
	const offset = thumbLevel (name) - start;
	const move = (event) => moveThumb (name, levelAt (event) + offset);
	strip.addEventListener ("pointermove", move);
	strip.addEventListener ("lostpointercapture", () => strip.removeEventListener ("pointermove", move), { once: true });
});

for (const [name, thumb] of Object.entries (thumbs)) {
	thumb.addEventListener ("keydown", (event) => {
		const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10,
			Home: -255, End: 255 }[event.key];
		if (step) {
			event.preventDefault ();
			moveThumb (name, thumbLevel (name) + step * (event.shiftKey ? 10 : 1));
		}
	});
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
		targets[side].setAttribute ("aria-label", empty ? `Choose ${side} image`
			: `Replace ${side} image, or use the arrow keys to reposition both`);
		targets[side].title = empty ? "" : `Drag to reposition. Click to replace the ${side} image.`;
	}
	$("export").disabled = !(images.left && images.right);
	$("swap").disabled = $("enhance").disabled = !(images.left || images.right);
	$("align").disabled = !(images.left && images.right);
	const limit = zoomLimit (images, alignment, MIN_PIXELS);
	$("zoom").max = Math.max (limit, 1.01);		// A slider with no range would draw its thumb in the middle.
	$("zoom").disabled = limit < 1.01;
	if ($("zoom").disabled) {
		$("zoom").value = 1;
	}
	drawHistogram ();
	updateLevels ();
}

// Undoes Auto enhance, which was measured from the photos on the card at the time. Anything
// moved by hand since then is left where it is.
function forgetEnhancement () {
	for (const [id, value] of Object.entries (enhanced.sliders)) {
		if ($(id).value === value) {
			$(id).value = 0;
		}
	}
	for (const [name, value] of Object.entries (enhanced.levels)) {
		if (levels[name] === value) {
			levels[name] = NEUTRAL_LEVELS[name];
		}
	}
	enhanced = { sliders: {}, levels: {} };
}

function setImage (side, bitmap) {
	images[side]?.close ();
	images[side] = bitmap;
	samples.set (bitmap, samplePhoto (bitmap));
	forgetEnhancement ();
	framing = { x: 0, y: 0 };
	alignment = NO_ALIGNMENT;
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

// MARK: - Align dialog

const MAX_OFFSET = 0.35;		// Of a photo's shorter edge
let draft = NO_ALIGNMENT;		// The alignment being edited, until Done
let stageUnit = 1;				// Screen pixels per shorter edge

function openAlign () {
	draft = alignment;
	$("align-message").textContent = "";
	$("align-dialog").showModal ();
	updateAlign ();
}

function updateAlign () {
	const degrees = draft.turn * 180 / Math.PI;
	$("align-turn").value = degrees;
	$("align-degrees").textContent = `${(Math.round (degrees * 100) / 100 || 0).toFixed (2)}°`;
	requestAnimationFrame (drawAlign);
}

// Shows the whole left photo, with the right one half transparent on top.
function drawAlign () {
	if (!$("align-dialog").open) {
		return;
	}
	const stage = $("align-stage");
	const { left, right } = images;
	const fit = Math.min ($("align-dialog").clientWidth - 40, 900) / left.width;
	const scale = Math.min (fit, Math.max (innerHeight - 330, 200) / left.height);
	const width = left.width * scale;
	const height = left.height * scale;
	stage.style.width = `${width}px`;
	stage.style.height = `${height}px`;
	stage.width = Math.round (width * devicePixelRatio);
	stage.height = Math.round (height * devicePixelRatio);
	stageUnit = shortEdge (left) * scale;

	const context = stage.getContext ("2d");
	context.imageSmoothingQuality = "high";
	context.scale (devicePixelRatio, devicePixelRatio);
	context.drawImage (left, 0, 0, width, height);
	context.globalAlpha = 0.5;
	context.translate (width / 2 + draft.x * stageUnit, height / 2 + draft.y * stageUnit);
	context.rotate (draft.turn);
	const rightScale = stageUnit / shortEdge (right);
	context.drawImage (right, -right.width * rightScale / 2, -right.height * rightScale / 2,
		right.width * rightScale, right.height * rightScale);
}

// x and y are in screen pixels.
function moveDraft (start, x, y) {
	draft = { ...draft, x: clamp (start.x + x / stageUnit, -MAX_OFFSET, MAX_OFFSET),
		y: clamp (start.y + y / stageUnit, -MAX_OFFSET, MAX_OFFSET) };
	updateAlign ();
}

$("align").addEventListener ("click", openAlign);
$("align-turn").addEventListener ("input", () => {
	// Turn about the middle of the picture on screen, not of the right photo, which may have moved.
	const turn = $("align-turn").valueAsNumber * Math.PI / 180;
	draft = { ...rotatePoint (draft, turn - draft.turn), turn };
	updateAlign ();
});
$("align-stage").addEventListener ("pointerdown", (event) => {
	if (event.button !== 0) {
		return;
	}
	const stage = $("align-stage");
	const start = draft;
	const move = ({ clientX, clientY }) => moveDraft (start, clientX - event.clientX, clientY - event.clientY);
	stage.setPointerCapture (event.pointerId);
	stage.addEventListener ("pointermove", move);
	stage.addEventListener ("lostpointercapture", () => stage.removeEventListener ("pointermove", move), { once: true });
});
$("align-stage").addEventListener ("keydown", (event) => {
	const arrow = ARROWS[event.key];
	if (arrow) {
		event.preventDefault ();
		const step = event.shiftKey ? 10 : 1;
		moveDraft (draft, arrow.x * step, arrow.y * step);
	}
});
$("align-auto").addEventListener ("click", () => {
	$("align-auto").disabled = true;
	$("align-message").textContent = "Matching the photos…";
	// Matching keeps the browser busy for a moment, so let it show the message first.
	requestAnimationFrame (() => setTimeout (() => {
		const result = autoAlign (images.left, images.right, draft);
		if (result) {
			const { x, y, turn } = result.alignment;
			const maxTurn = $("align-turn").max * Math.PI / 180;
			draft = { x: clamp (x, -MAX_OFFSET, MAX_OFFSET), y: clamp (y, -MAX_OFFSET, MAX_OFFSET), turn: clamp (turn, -maxTurn, maxTurn) };
			$("align-message").textContent = `Matched ${result.count} details. Adjust by hand if it doesn't look right.`;
			updateAlign ();
		} else {
			$("align-message").textContent = "Couldn't match these photos. Line them up roughly by hand, then try again.";
		}
		$("align-auto").disabled = false;
	}));
});
$("align-reset").addEventListener ("click", () => {
	draft = NO_ALIGNMENT;
	updateAlign ();
});
$("align-cancel").addEventListener ("click", () => $("align-dialog").close ());
$("align-done").addEventListener ("click", () => {
	alignment = draft;
	$("align-dialog").close ();
	updateState ();
});
window.addEventListener ("resize", drawAlign);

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
	// Count real screen pixels: a Retina display has two for each of the page's pixels.
	$("ppi-value").textContent = `${Math.round (ppi * devicePixelRatio)} pixels per inch`;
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
	target.addEventListener ("click", () => {
		if (!wasDragged) {
			chooseFiles (target.dataset.side);
		}
	});
	target.addEventListener ("pointerdown", (event) => startFraming (event, target));
	target.addEventListener ("keydown", (event) => {
		const arrow = ARROWS[event.key];
		if (arrow && images[target.dataset.side]) {
			event.preventDefault ();
			moveFraming (currentPlacement (), arrow.x * (event.shiftKey ? 50 : 5), arrow.y * (event.shiftKey ? 50 : 5));
		}
	});
}

const ARROWS = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };

// Moves both photos by a distance in card pixels, starting from an earlier placement.
function moveFraming (start, x, y) {
	const unit = start.size / (PICTURE_EDGE * DPI);
	const move = rotatePoint ({ x: x * unit, y: y * unit }, $("straighten").valueAsNumber * 0.15);
	framing = { x: start.framing.x - move.x, y: start.framing.y - move.y };
	framing = currentPlacement ().framing;		// Stop at the edge, rather than remembering how far past it we went.
	scheduleRender ();
}

let wasDragged = false;		// Tells the click that ends a drag from a real one
function startFraming (event, target) {
	wasDragged = false;
	if (event.button !== 0 || !images[target.dataset.side]) {
		return;
	}
	const start = currentPlacement ();
	const cardPixels = canvas.width / canvas.clientWidth;
	const move = ({ clientX, clientY }) => {
		const x = clientX - event.clientX;
		const y = clientY - event.clientY;
		if (!wasDragged && Math.hypot (x, y) < 4) {
			return;
		}
		wasDragged = true;
		target.classList.add ("dragging");
		moveFraming (start, x * cardPixels, y * cardPixels);
	};
	target.setPointerCapture (event.pointerId);
	target.addEventListener ("pointermove", move);
	target.addEventListener ("lostpointercapture", () => {
		target.removeEventListener ("pointermove", move);
		target.classList.remove ("dragging");
	}, { once: true });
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
		if ($("align-dialog").open) {
			return;
		}
		loadFiles (event.dataTransfer.files, targetAt (event)?.dataset.side ?? null);
	}
});

for (const input of [...sliders, $("match"), $("title")]) {
	input.addEventListener ("input", scheduleRender);
}
$("match").addEventListener ("input", drawHistogram);
$("swap").addEventListener ("click", () => {
	[images.left, images.right] = [images.right, images.left];
	alignment = invertAlignment (alignment);
	updateState ();
});
$("enhance").addEventListener ("click", () => {
	const result = enhance (currentSamples (), $("match").checked);
	Object.assign (levels, result.levels);
	enhanced = { sliders: {}, levels: result.levels };
	for (const [id, value] of Object.entries (result.sliders)) {
		$(id).value = value;
		enhanced.sliders[id] = $(id).value;		// As rounded by the slider.
	}
	showMessage ("Enhanced. Move any control to fine-tune.");
	updateLevels ();
});
$("reset").addEventListener ("click", () => {
	sliders.forEach ((slider) => { slider.value = 0; });
	$("match").checked = false;
	framing = { x: 0, y: 0 };		// The alignment stays: it corrects the photos, and has its own Reset.
	enhanced = { sliders: {}, levels: {} };
	Object.assign (levels, NEUTRAL_LEVELS);
	drawHistogram ();
	updateLevels ();
});
$("export").addEventListener ("click", exportCard);

mask.src = CARD_MASK_URL;
const ready = Promise.all ([mask.decode (), document.fonts.load ('20px "Special Elite"')]);
ready.then (scheduleRender, () => showMessage ("Couldn't load the card artwork. Try reloading the page.", true));
updateSize ();
updateState ();
