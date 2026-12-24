// Color and tone adjustments, applied to the card only; the source photos are never changed.
//
// Everything except saturation works on one channel at a time, so it is all folded into a
// 256-entry lookup table per channel. Both photos get the same treatment, apart from the
// left/right matching step.

const SAMPLE_EDGE = 256;

// Returns the pixels of a small copy of the photo, for measuring it.
function samplePhoto (bitmap) {
	const scale = Math.min (SAMPLE_EDGE / Math.max (bitmap.width, bitmap.height), 1);
	const canvas = document.createElement ("canvas");
	canvas.width = Math.max (Math.round (bitmap.width * scale), 1);
	canvas.height = Math.max (Math.round (bitmap.height * scale), 1);
	const context = canvas.getContext ("2d", { willReadFrequently: true });
	context.imageSmoothingQuality = "high";
	context.drawImage (bitmap, 0, 0, canvas.width, canvas.height);
	return context.getImageData (0, 0, canvas.width, canvas.height).data;
}

function channelStats (samples, channel) {
	const count = samples.length / 4;
	let sum = 0;
	let squares = 0;
	for (let i = channel; i < samples.length; i += 4) {
		sum += samples[i];
		squares += samples[i] * samples[i];
	}
	const mean = sum / count;
	return { mean, deviation: Math.sqrt (Math.max (squares / count - mean * mean, 0)) };
}

// For each channel, finds the gain and offset that bring both photos to the average of the two.
function matchPhotos (left, right) {
	const result = { left: [], right: [] };
	for (let channel = 0; channel < 3; channel++) {
		const stats = { left: channelStats (left, channel), right: channelStats (right, channel) };
		const mean = (stats.left.mean + stats.right.mean) / 2;
		const deviation = (stats.left.deviation + stats.right.deviation) / 2;
		for (const side of ["left", "right"]) {
			const gain = Math.min (Math.max (deviation / Math.max (stats[side].deviation, 1), 0.5), 2);
			result[side].push ({ gain, offset: mean - stats[side].mean * gain });
		}
	}
	return result;
}

// Finds the darkest and lightest levels across all the photos, ignoring the extreme 0.5% at each end.
function findLevels (photos) {
	const histogram = new Uint32Array (256);
	let total = 0;
	for (const { samples, match } of photos) {
		for (let i = 0; i < samples.length; i++) {
			if (i % 4 !== 3) {
				const { gain, offset } = match[i % 4];
				histogram[Math.round (Math.min (Math.max (samples[i] * gain + offset, 0), 255))]++;
				total++;
			}
		}
	}
	const ignore = total * 0.005;
	let low = 0;
	let high = 255;
	for (let sum = histogram[low]; sum <= ignore && low < 255; sum += histogram[++low]);
	for (let sum = histogram[high]; sum <= ignore && high > 0; sum += histogram[--high]);
	return high - low < 32 ? { low: 0, high: 255 } : { low, high };		// Leave nearly blank images alone.
}

// samples is { left, right }, either of which may be missing. Slider settings run from -1 to 1.
// Returns { left, right, saturation }, with three lookup tables per side, or null if there is nothing to do.
function planAdjustments (samples, settings) {
	const { brightness, contrast, saturation, warmth, match, levels } = settings;
	if (!brightness && !contrast && !saturation && !warmth && !match && !levels) {
		return null;
	}

	const unchanged = [0, 1, 2].map (() => ({ gain: 1, offset: 0 }));
	const matched = (match && samples.left && samples.right) ? matchPhotos (samples.left, samples.right)
		: { left: unchanged, right: unchanged };
	const sides = ["left", "right"].filter ((side) => samples[side]);
	const { low, high } = levels ? findLevels (sides.map ((side) => ({ samples: samples[side], match: matched[side] })))
		: { low: 0, high: 255 };

	const warmthGain = [1 + 0.15 * warmth, 1, 1 - 0.15 * warmth];
	const gamma = 2 ** -brightness;				// Lifts or lowers midtones; black and white stay put.
	const contrastGain = 2 ** (0.8 * contrast);

	const plan = { saturation: 1 + saturation };
	for (const side of sides) {
		plan[side] = matched[side].map (({ gain, offset }, channel) => {
			const table = new Uint8ClampedArray (256);
			for (let i = 0; i < 256; i++) {
				let value = (i * gain + offset - low) / (high - low) * warmthGain[channel];
				value = Math.max (value, 0) ** gamma;
				table[i] = ((value - 0.5) * contrastGain + 0.5) * 255;
			}
			return table;
		});
	}
	return plan;
}

// Fills target (an ImageData of the same size) from source.
function applyAdjustments (source, target, [red, green, blue], saturation) {
	const from = source.data;
	const to = target.data;
	for (let i = 0; i < from.length; i += 4) {
		const r = red[from[i]];
		const g = green[from[i + 1]];
		const b = blue[from[i + 2]];
		if (saturation === 1) {
			to[i] = r;
			to[i + 1] = g;
			to[i + 2] = b;
		} else {
			const gray = (0.2126 * r + 0.7152 * g + 0.0722 * b) * (1 - saturation);
			to[i] = gray + r * saturation;
			to[i + 1] = gray + g * saturation;
			to[i + 2] = gray + b * saturation;
		}
		to[i + 3] = 255;
	}
}
