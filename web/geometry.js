// Works out which part of each photo shows on the card.
//
// Everything is measured on the left photo, from its center, in units of a photo's shorter edge,
// so photos of different sizes can be compared. "view" is the square area that gets printed.
//
// photos is { left, right }, each { width, height } or null. alignment places the right photo over
// the left one: turned clockwise by turn (radians) about its center, then moved by x, y.

const NO_ALIGNMENT = { x: 0, y: 0, turn: 0 };

const shortEdge = (photo) => Math.min (photo.width, photo.height);

function rotatePoint ({ x, y }, angle) {
	const cos = Math.cos (angle);
	const sin = Math.sin (angle);
	return { x: x * cos - y * sin, y: x * sin + y * cos };
}

// The alignment to use once the left and right photos have changed places.
function invertAlignment ({ x, y, turn }) {
	return { ...rotatePoint ({ x: -x, y: -y }, -turn), turn: -turn };
}

// How much larger than itself a square's bounding box gets when the square is turned.
const turnedSize = (angle) => Math.abs (Math.cos (angle)) + Math.abs (Math.sin (angle));

function outlines (photos, alignment) {
	return ["left", "right"].filter ((side) => photos[side]).map ((side) => ({
		side,
		halfWidth: photos[side].width / shortEdge (photos[side]) / 2,
		halfHeight: photos[side].height / shortEdge (photos[side]) / 2,
		...(side === "right" ? alignment : NO_ALIGNMENT)
	}));
}

const toPhoto = (outline, point) => rotatePoint ({ x: point.x - outline.x, y: point.y - outline.y }, -outline.turn);

// The unzoomed view: the largest that fits inside both photos when centered between them.
function fitView (photos, alignment, angle) {
	const center = photos.left && photos.right ? { x: alignment.x / 2, y: alignment.y / 2 } : { x: 0, y: 0 };
	let size = 1;
	for (const outline of outlines (photos, alignment)) {
		const { x, y } = toPhoto (outline, center);
		// Keep a little in hand so that a tilted photo can still be moved along its longer side.
		const lean = Math.abs (Math.sin (outline.turn));
		const across = outline.halfWidth - Math.abs (x) - lean * (outline.halfHeight - 0.5);
		const down = outline.halfHeight - Math.abs (y) - lean * (outline.halfWidth - 0.5);
		size = Math.min (size, 2 * Math.min (across, down) / turnedSize (angle - outline.turn));
	}
	return { center, size };
}

// Where the view's center may go without showing the edge of this photo.
function roomFor (outline, size, angle) {
	const half = size * turnedSize (angle - outline.turn) / 2;
	return { ...outline,
		reachX: Math.max (outline.halfWidth - half, 0), reachY: Math.max (outline.halfHeight - half, 0) };
}

const TOLERANCE = 1e-9;

function isInside (room, point) {
	const { x, y } = toPhoto (room, point);
	return Math.abs (x) <= room.reachX + TOLERANCE && Math.abs (y) <= room.reachY + TOLERANCE;
}

// Cuts away the part of a convex polygon where outside (point) is positive.
function clipPolygon (polygon, outside) {
	return polygon.flatMap ((point, i) => {
		const next = polygon[(i + 1) % polygon.length];
		const a = outside (point) - TOLERANCE;
		const b = outside (next) - TOLERANCE;
		const kept = a <= 0 ? [point] : [];
		if ((a <= 0) !== (b <= 0)) {
			const t = a / (a - b);
			kept.push ({ x: point.x + t * (next.x - point.x), y: point.y + t * (next.y - point.y) });
		}
		return kept;
	});
}

// The closest point to the wanted one that is inside every room.
function nearestInside (rooms, wanted, fallback) {
	if (rooms.every ((room) => isInside (room, wanted))) {
		return wanted;
	}
	const [first, ...others] = rooms;
	let polygon = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map (([x, y]) => {
		const corner = rotatePoint ({ x: x * first.reachX, y: y * first.reachY }, first.turn);
		return { x: corner.x + first.x, y: corner.y + first.y };
	});
	for (const room of others) {
		polygon = clipPolygon (polygon, (point) => toPhoto (room, point).x - room.reachX);
		polygon = clipPolygon (polygon, (point) => -toPhoto (room, point).x - room.reachX);
		polygon = clipPolygon (polygon, (point) => toPhoto (room, point).y - room.reachY);
		polygon = clipPolygon (polygon, (point) => -toPhoto (room, point).y - room.reachY);
	}
	let best = fallback;
	let bestDistance = Infinity;
	polygon.forEach ((a, i) => {
		const b = polygon[(i + 1) % polygon.length];
		const length = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
		const along = length ? ((wanted.x - a.x) * (b.x - a.x) + (wanted.y - a.y) * (b.y - a.y)) / length : 0;
		const t = Math.min (Math.max (along, 0), 1);
		const point = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
		const distance = Math.hypot (wanted.x - point.x, wanted.y - point.y);
		if (distance < bestDistance) {
			best = point;
			bestDistance = distance;
		}
	});
	return best;
}

// Moves a point sideways, stopping early at the edge of the room.
function slide (room, point, distance) {
	const from = toPhoto (room, point);
	const to = toPhoto (room, { x: point.x + distance, y: point.y });
	let t = 1;
	for (const [start, end, reach] of [[from.x, to.x, room.reachX], [from.y, to.y, room.reachY]]) {
		if (Math.abs (end) > reach + TOLERANCE) {
			t = Math.min (t, Math.max ((Math.sign (end) * reach - start) / (end - start), 0));
		}
	}
	return { x: point.x + t * distance, y: point.y };
}

// The most the photos can be zoomed before the coarser one has fewer than minPixels across the view.
function zoomLimit (photos, alignment, minPixels) {
	const edges = Object.values (photos).filter (Boolean).map (shortEdge);
	return edges.length ? Math.max (fitView (photos, alignment, 0).size * Math.min (...edges) / minPixels, 1) : 1;
}

// framing is how far the view has been moved from the middle. Returns the view's size and actual
// framing (it stops at the edges of the photos), and for each photo the numbers needed to draw it:
// scale is output pixels per photo pixel, and x, y is the photo's center relative to the view's.
function placePhotos (photos, alignment, { zoom, separation, angle, framing }, minPixels, outputEdge) {
	const fit = fitView (photos, alignment, angle);
	const edges = Object.values (photos).filter (Boolean).map (shortEdge);
	const size = Math.max (fit.size / zoom, Math.min (fit.size, minPixels / Math.min (...edges)));

	const rooms = outlines (photos, alignment).map ((outline) => roomFor (outline, size, angle));
	const center = nearestInside (rooms, { x: fit.center.x + framing.x, y: fit.center.y + framing.y }, fit.center);

	const result = { size, framing: { x: center.x - fit.center.x, y: center.y - fit.center.y } };
	for (const room of rooms) {
		// Separation is a distance on the photo, so zooming doesn't change how the pictures line up.
		const distance = separation * Math.max (1 / 24, (room.halfWidth - 0.5) / 4);
		const own = slide (room, center, room.side === "left" ? distance : -distance);
		const edge = shortEdge (photos[room.side]);
		result[room.side] = { angle, turn: room.turn, scale: outputEdge / (size * edge),
			x: (room.x - own.x) * edge, y: (room.y - own.y) * edge };
	}
	return result;
}
