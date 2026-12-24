// Finds the alignment (see geometry.js) that lines up a hand-held pair of photos.
//
// Depth moves things sideways between the two photos, by different amounts, but shouldn't move them
// up or down. So small patches of the left photo are looked up in the right one, and the turn and
// height are chosen to cancel the vertical differences. Sideways, the nearest things are lined up,
// which puts them level with the card's frame and everything else behind it.

const PATCH = 7;				// Patches reach this many pixels from their center.

// Draws a photo at the given number of pixels per short edge, moved by the alignment, onto an area
// the shape of the left photo. Returns its brightness, with NaN wherever the photo doesn't reach.
function sampleAligned (photo, frame, unit, { x, y, turn }) {
	const width = Math.round (frame.width / shortEdge (frame) * unit);
	const height = Math.round (frame.height / shortEdge (frame) * unit);
	const canvas = document.createElement ("canvas");
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext ("2d", { willReadFrequently: true });
	context.imageSmoothingQuality = "high";
	context.translate (width / 2 + x * unit, height / 2 + y * unit);
	context.rotate (turn);
	const scale = unit / shortEdge (photo);
	context.drawImage (photo, -photo.width * scale / 2, -photo.height * scale / 2, photo.width * scale, photo.height * scale);
	const pixels = context.getImageData (0, 0, width, height).data;
	const values = new Float32Array (width * height);
	for (let i = 0; i < values.length; i++) {
		const p = i * 4;
		values[i] = pixels[p + 3] < 255 ? NaN : 0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2];
	}
	return { width, height, values };
}

// Subtracts the local average, leaving edges and texture. Unknown pixels become 0.
function sharpen ({ width, height, values }, reach) {
	const result = new Float32Array (values.length);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			let sum = 0;
			let count = 0;
			for (let v = Math.max (y - reach, 0); v <= Math.min (y + reach, height - 1); v++) {
				for (let u = Math.max (x - reach, 0); u <= Math.min (x + reach, width - 1); u++) {
					const value = values[v * width + u];
					if (value === value) {
						sum += value;
						count++;
					}
				}
			}
			const value = values[y * width + x];
			result[y * width + x] = value === value ? value - sum / count : 0;
		}
	}
	return { width, height, values: result };
}

// A first guess: slides tiny versions of the whole photos over each other at several angles.
function guessAlignment (left, right) {
	const unit = 80;
	const reachX = 20;
	const reachY = 16;
	const a = sharpen (sampleAligned (left, left, unit, NO_ALIGNMENT), 4);
	let best = NO_ALIGNMENT;
	let bestScore = -Infinity;
	for (let degrees = -8; degrees <= 8; degrees += 2) {
		const turn = degrees * Math.PI / 180;
		const b = sharpen (sampleAligned (right, left, unit, { x: 0, y: 0, turn }), 4);
		for (let dy = -reachY; dy <= reachY; dy++) {
			for (let dx = -reachX; dx <= reachX; dx++) {
				let ab = 0;
				let aa = 0;
				let bb = 0;
				for (let y = Math.max (dy, 0); y < a.height + Math.min (dy, 0); y++) {
					let i = y * a.width + Math.max (dx, 0);
					let j = (y - dy) * a.width + Math.max (dx, 0) - dx;
					for (let n = a.width - Math.abs (dx); n > 0; n--, i++, j++) {
						ab += a.values[i] * b.values[j];
						aa += a.values[i] * a.values[i];
						bb += b.values[j] * b.values[j];
					}
				}
				const score = ab / Math.sqrt (aa * bb + 1);
				if (score > bestScore) {
					bestScore = score;
					best = { x: dx / unit, y: dy / unit, turn };
				}
			}
		}
	}
	return best;
}

// Picks well-defined spots to look for, spread evenly over the picture.
function findSpots ({ width, height, values }, unit) {
	const spots = [];
	const cell = Math.max (Math.round (unit / 16), 8);
	const margin = PATCH + 2;
	for (let top = margin; top < height - margin; top += cell) {
		for (let left = margin; left < width - margin; left += cell) {
			let best = null;
			let bestScore = 60;		// Skips blank areas
			const step = Math.max (Math.round (cell / 10), 1);
			for (let y = top; y < Math.min (top + cell, height - margin); y += step) {
				for (let x = left; x < Math.min (left + cell, width - margin); x += step) {
					// A corner has strong changes in both directions, not just across one edge.
					let xx = 0;
					let yy = 0;
					let xy = 0;
					for (let v = -4; v <= 4; v += 2) {
						for (let u = -4; u <= 4; u += 2) {
							const i = (y + v) * width + x + u;
							const gx = values[i + 1] - values[i - 1];
							const gy = values[i + width] - values[i - width];
							xx += gx * gx;
							yy += gy * gy;
							xy += gx * gy;
						}
					}
					const score = ((xx + yy) / 2 - Math.sqrt (((xx - yy) / 2) ** 2 + xy * xy)) / 25;
					if (score > bestScore) {
						bestScore = score;
						best = { x, y };
					}
				}
			}
			if (best) {
				spots.push (best);
			}
		}
	}
	return spots;
}

// Finds each spot of a in b, within a distance. Returns pairs of points measured from the center.
function matchSpots (a, b, unit, reachX, reachY) {
	const { width, height } = a;
	const side = 2 * PATCH + 1;
	const count = side * side;
	const patch = new Float32Array (count);
	const matches = [];
	const scores = new Float32Array ((2 * reachX + 1) * (2 * reachY + 1));
	for (const { x, y } of findSpots (a, unit)) {
		let sum = 0;
		let squares = 0;
		for (let v = 0, n = 0; v < side; v++) {
			for (let u = 0; u < side; u++, n++) {
				const value = a.values[(y - PATCH + v) * width + x - PATCH + u];
				patch[n] = value;
				sum += value;
				squares += value * value;
			}
		}
		const deviation = Math.sqrt (squares - sum * sum / count);
		scores.fill (-1);
		let best = -1;
		let bestScore = 0.8;
		for (let dy = -reachY, k = 0; dy <= reachY; dy++) {
			for (let dx = -reachX; dx <= reachX; dx++, k++) {
				const left = x + dx - PATCH;
				const top = y + dy - PATCH;
				if (left < 0 || top < 0 || left + side > width || top + side > height) {
					continue;
				}
				let cross = 0;
				let total = 0;
				let power = 0;
				for (let v = 0, n = 0; v < side; v++) {
					let i = (top + v) * width + left;
					for (let u = 0; u < side; u++, n++, i++) {
						const value = b.values[i];
						cross += patch[n] * value;
						total += value;
						power += value * value;
					}
				}
				const score = (cross - sum * total / count) / (deviation * Math.sqrt (power - total * total / count) + 1e-3);
				scores[k] = score;		// NaN if the patch hangs off the photo, which never wins.
				if (score > bestScore) {
					bestScore = score;
					best = k;
				}
			}
		}
		const across = 2 * reachX + 1;
		const row = Math.floor (best / across);
		const column = best % across;
		if (best < 0 || row === 0 || row === 2 * reachY || column === 0 || column === 2 * reachX) {
			continue;		// Not found, or the true match may be outside the search area.
		}
		// Fit a curve through the neighboring scores to place the match between pixels.
		const between = (before, after) => {
			const bend = before - 2 * bestScore + after;
			return bend < 0 ? Math.min (Math.max ((before - after) / (2 * bend), -0.5), 0.5) : 0;
		};
		matches.push ({
			x: (x + 0.5 - width / 2) / unit,
			y: (y + 0.5 - height / 2) / unit,
			dx: (reachX - column - between (scores[best - 1], scores[best + 1])) / unit,
			dy: (reachY - row - between (scores[best - across], scores[best + across])) / unit
		});
	}
	return matches;		// dx, dy is how far the right photo has to move for this spot to line up.
}

// Solves a small set of linear equations, given as rows with the right-hand side last.
function solve (rows) {
	const size = rows.length;
	for (let i = 0; i < size; i++) {
		const pivot = rows.slice (i).reduce ((best, row) => Math.abs (row[i]) > Math.abs (best[i]) ? row : best);
		if (Math.abs (pivot[i]) < 1e-12) {
			return null;
		}
		rows[rows.indexOf (pivot)] = rows[i];
		rows[i] = pivot;
		for (let j = 0; j < size; j++) {
			if (j !== i) {
				const factor = rows[j][i] / pivot[i];
				rows[j] = rows[j].map ((value, k) => value - factor * pivot[k]);
			}
		}
	}
	return rows.map ((row, i) => row[size] / row[i]);
}

// What a spot's vertical error is made of: height, turn, a difference in size (from stepping
// forward), and keystoning (from turning the camera). Only the first two can be corrected; the
// others are included so that they aren't mistaken for them.
const verticalTerms = ({ x, y }) => [1, x, y, x * y];

function fitVertical (matches, weights, terms) {
	const rows = Array.from ({ length: terms }, () => new Array (terms + 1).fill (0));
	matches.forEach ((match, n) => {
		const values = verticalTerms (match);
		for (let i = 0; i < terms; i++) {
			for (let j = 0; j < terms; j++) {
				rows[i][j] += weights[n] * values[i] * values[j];
			}
			rows[i][terms] += weights[n] * values[i] * match.dy;
		}
	});
	return solve (rows);
}

// Finds the fit most of the matches agree on, ignoring the wrong ones. Returns null if too few agree.
function agreeOnVertical (matches, tolerance) {
	if (matches.length < 12) {
		return null;
	}
	const error = (fit, match) =>
		Math.abs (fit.reduce ((sum, value, i) => sum + value * verticalTerms (match)[i], 0) - match.dy);
	let seed = 1;		// The same photos should always give the same answer.
	const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
	let best = null;
	let bestCount = 0;
	for (let i = 0; i < 400; i++) {
		const trio = [0, 1, 2].map (() => matches[Math.floor (random () * matches.length)]);
		const fit = fitVertical (trio, [1, 1, 1], 3);
		if (!fit || Math.abs (fit[1]) > 0.2 || Math.abs (fit[2]) > 0.1) {
			continue;
		}
		const count = matches.filter ((match) => error (fit, match) < tolerance).length;
		if (count > bestCount) {
			best = fit;
			bestCount = count;
		}
	}
	if (bestCount < Math.max (12, matches.length * 0.3)) {
		return null;
	}
	for (let i = 0; i < 10; i++) {
		const weights = matches.map ((match) => Math.max (1 - (error (best, match) / (2 * tolerance)) ** 2, 0) ** 2);
		best = fitVertical (matches, weights, 4) ?? best;
	}
	const agreeing = matches.filter ((match) => error (best, match) < tolerance);
	return { height: best[0], turn: Math.atan2 (best[1], 1 - best[2]), agreeing };
}

// Improves an alignment in steps, looking at finer detail each time. Returns null if the photos
// can't be matched up.
function refineAlignment (left, right, start) {
	let alignment = start;
	const steps = [
		{ unit: 240, reachX: 0.09, reachY: 0.05, tolerance: 0.008 },
		{ unit: 480, reachX: 0.09, reachY: 0.02, tolerance: 0.004 },
		{ unit: 800, reachX: 0.09, reachY: 0.01, tolerance: 0.002 }
	];
	let found;
	for (const { unit, reachX, reachY, tolerance } of steps) {
		const a = sampleAligned (left, left, unit, NO_ALIGNMENT);
		const b = sampleAligned (right, left, unit, alignment);
		found = agreeOnVertical (matchSpots (a, b, unit, Math.round (reachX * unit), Math.round (reachY * unit)), tolerance);
		if (!found) {
			return null;
		}
		const moved = rotatePoint (alignment, found.turn);
		alignment = { x: moved.x, y: moved.y + found.height, turn: alignment.turn + found.turn };
	}
	// Turning the photo that last little bit also moved things sideways.
	const sideways = found.agreeing.map (({ y, dx }) => dx + y * found.turn).sort ((a, b) => a - b);
	const nearest = sideways[Math.floor (sideways.length * 0.9)];		// Not the very nearest, which may be a mistake.
	return { alignment: { ...alignment, x: alignment.x + nearest }, count: found.agreeing.length };
}

// current is used as a starting point if the photos are too far apart to be matched from scratch.
function autoAlign (left, right, current) {
	return refineAlignment (left, right, guessAlignment (left, right)) ?? refineAlignment (left, right, current);
}
