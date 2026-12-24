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

// Pairs up each photo's samples with its left/right matching, for the functions below.
function photosToMeasure (samples, match) {
	const matched = matchSides (samples, match);
	return ["left", "right"].filter ((side) => samples[side])
		.map ((side) => ({ samples: samples[side], match: matched[side] }));
}

// Counts how often each level from 0 to 255 occurs, over all the photos and channels.
function countLevels (photos) {
	const histogram = new Uint32Array (256);
	for (const { samples, match } of photos) {
		for (let i = 0; i < samples.length; i++) {
			if (i % 4 !== 3) {
				const { gain, offset } = match[i % 4];
				histogram[Math.round (Math.min (Math.max (samples[i] * gain + offset, 0), 255))]++;
			}
		}
	}
	return histogram;
}

// Finds the darkest and lightest levels, ignoring the extreme 0.5% at each end.
function findLevels (photos) {
	const histogram = countLevels (photos);
	const total = histogram.reduce ((sum, count) => sum + count, 0);
	const ignore = total * 0.005;
	let low = 0;
	let high = 255;
	for (let sum = histogram[low]; sum <= ignore && low < 255; sum += histogram[++low]);
	for (let sum = histogram[high]; sum <= ignore && high > 0; sum += histogram[--high]);
	return high - low < 32 ? { low: 0, high: 255 } : { low, high };		// Leave nearly blank images alone.
}

// Chooses settings for the photos: levels, as { low, high, midtones }, and slider positions.
// Both photos are measured together, so they always get the same settings. The numbers are
// deliberately timid: a dark, moody photo should be nudged, not turned into daylight.
function enhance (samples, match) {
	const photos = photosToMeasure (samples, match);
	const levels = findLevels (photos);

	// Brightness of every sample once the levels are applied.
	const tones = [];
	for (const { samples, match } of photos) {
		const level = (i, channel) => {
			const value = samples[i + channel] * match[channel].gain + match[channel].offset;
			return Math.min (Math.max ((value - levels.low) / (levels.high - levels.low), 0), 1);
		};
		for (let i = 0; i < samples.length; i += 4) {
			tones.push (0.2126 * level (i, 0) + 0.7152 * level (i, 1) + 0.0722 * level (i, 2));
		}
	}
	const share = (test) => tones.filter (test).length / tones.length;
	const limit = (value, low, high) => Math.min (Math.max (value, low), high);

	// Move the average halfway to a pleasing middle.
	const average = limit (tones.reduce ((sum, tone) => sum + tone, 0) / tones.length, 0.02, 0.98);
	const midtones = limit (-0.5 * Math.log2 (Math.log (0.5) / Math.log (average)), -0.35, 0.35);

	// Then ease whichever ends are still crowded. Pure white has no detail to bring back, so it doesn't count.
	const gamma = 2 ** -midtones;
	const dark = share ((tone) => tone ** gamma < 0.25);
	const bright = share ((tone) => tone ** gamma > 0.8 && tone < 0.99);
	const shadows = limit (1.5 * (dark - 0.1), 0, 0.5);
	const highlights = -limit (1.5 * (bright - 0.1), 0, 0.5);

	// Bending the ends dulls colors a little.
	const saturation = 0.2 * (shadows - highlights);
	return { levels: { ...levels, midtones }, sliders: { shadows, highlights, saturation } };
}

// Bends the lower part of the range by shadows and the upper part by highlights. Black and white
// stay put. The limits keep the curve rising everywhere, so tones never swap order; there is more
// room for the rescuing directions (lighter shadows, darker highlights) than for the opposite ones.
function toneCurve (value, shadows, highlights) {
	const shadowAmount = shadows * (shadows > 0 ? 1.4 : 0.8);
	const highlightAmount = highlights * (highlights < 0 ? 1.4 : 0.8);
	const rest = 1 - value;
	return value + shadowAmount * value * rest ** 3 + highlightAmount * value ** 3 * rest;
}

function matchSides (samples, match) {
	if (match && samples.left && samples.right) {
		return matchPhotos (samples.left, samples.right);
	}
	const unchanged = [0, 1, 2].map (() => ({ gain: 1, offset: 0 }));
	return { left: unchanged, right: unchanged };
}

// samples is { left, right }, either of which may be missing. Slider settings run from -1 to 1;
// levels is { low, high, midtones }, with midtones running from -2 to 2.
// Returns { left, right, saturation }, with three lookup tables per side, or null if there is nothing to do.
function planAdjustments (samples, settings) {
	const { shadows, highlights, saturation, warmth, match } = settings;
	const { low, high, midtones } = settings.levels;
	if (!shadows && !midtones && !highlights && !saturation && !warmth && !match && low === 0 && high === 255) {
		return null;
	}

	const matched = matchSides (samples, match);
	const sides = ["left", "right"].filter ((side) => samples[side]);

	const warmthGain = [1 + 0.15 * warmth, 1, 1 - 0.15 * warmth];
	const gamma = 2 ** -midtones;				// Lifts or lowers midtones; black and white stay put.

	const plan = { saturation: 1 + saturation };
	for (const side of sides) {
		plan[side] = matched[side].map (({ gain, offset }, channel) => {
			const table = new Uint8ClampedArray (256);
			for (let i = 0; i < 256; i++) {
				let value = (i * gain + offset - low) / (high - low) * warmthGain[channel];
				value = Math.min (Math.max (value, 0), 1) ** gamma;
				table[i] = toneCurve (value, shadows, highlights) * 255;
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
