// Finding the images inside an MPO file.
//
// An MPO is two or more complete JPEGs back to back. The first one carries an "MPF" index
// (a small TIFF-style table in an APP2 segment) giving the type, offset and size of each image.

// Returns [{ type, start, size }], or [] when the file has no readable index.
function readMPIndex (buffer) {
	const view = new DataView (buffer);
	const entries = [];
	try {
		if (view.getUint16 (0) !== 0xFFD8) {
			return [];
		}
		let position = 2;
		while (view.getUint8 (position) === 0xFF) {
			const marker = view.getUint8 (position + 1);
			if (marker === 0xDA) {
				break;		// Start of image data: no index found.
			}
			if (marker === 0xE2 && view.getUint32 (position + 4) === 0x4D504600) {		// "MPF\0"
				const base = position + 8;		// Offsets in the index are relative to here.
				const little = view.getUint16 (base) === 0x4949;
				const directory = base + view.getUint32 (base + 4, little);
				const fieldCount = view.getUint16 (directory, little);
				for (let i = 0; i < fieldCount; i++) {
					const field = directory + 2 + i * 12;
					if (view.getUint16 (field, little) !== 0xB002) {		// MP Entry table
						continue;
					}
					const count = Math.floor (view.getUint32 (field + 4, little) / 16);
					const table = base + view.getUint32 (field + 8, little);
					for (let j = 0; j < count; j++) {
						const entry = table + j * 16;
						const offset = view.getUint32 (entry + 8, little);
						entries.push ({
							type: view.getUint32 (entry, little) & 0xFFFFFF,
							size: view.getUint32 (entry + 4, little),
							start: offset === 0 ? 0 : base + offset		// The first image is stored as 0.
						});
					}
				}
				break;
			}
			position += 2 + view.getUint16 (position + 2);
		}
	} catch (error) {
		return [];		// Ran off the end of a damaged file.
	}
	const valid = entries.every (({ start, size }) =>
		size > 4 && start + size <= buffer.byteLength && view.getUint16 (start) === 0xFFD8);
	return valid ? entries : [];
}

// Returns the offset just past the JPEG that begins at start. Embedded thumbnails sit inside
// segments, so they are stepped over.
function findJPEGEnd (bytes, start) {
	let position = start + 2;
	while (position + 3 < bytes.length && bytes[position] === 0xFF) {
		const marker = bytes[position + 1];
		if (marker === 0xD9) {
			return position + 2;
		}
		if (marker === 0xFF) {
			position++;		// Fill byte
			continue;
		}
		position += 2 + (bytes[position + 2] << 8 | bytes[position + 3]);
		if (marker === 0xDA) {
			// Compressed data runs until a marker that is neither a stuffed zero nor a restart.
			while (position + 1 < bytes.length && !(bytes[position] === 0xFF && bytes[position + 1] !== 0
					&& !(bytes[position + 1] >= 0xD0 && bytes[position + 1] <= 0xD7))) {
				position++;
			}
		}
	}
	return Math.min (position + 2, bytes.length);
}

// Fallback for a missing or damaged index: walk the file one JPEG at a time.
function scanForJPEGs (buffer) {
	const bytes = new Uint8Array (buffer);
	const found = [];
	let position = 0;
	while (position + 2 < bytes.length) {
		if (bytes[position] === 0xFF && bytes[position + 1] === 0xD8 && bytes[position + 2] === 0xFF) {
			const end = findJPEGEnd (bytes, position);
			found.push ({ start: position, size: end - position });
			position = end;
		} else {
			position++;
		}
	}
	return found;
}

// Returns the left and right images as two JPEG Blobs, or null if this isn't a stereo file.
// Phones also use the MPF index, to attach HDR data to ordinary JPEGs, so unless the file is
// named .mpo only images marked as stereo views count.
function extractStereoPair (buffer, isMPO) {
	const STEREO_VIEW = 0x020002;
	const isThumbnail = (entry) => (entry.type >> 16) === 1;

	const index = readMPIndex (buffer);
	let images = index.filter ((entry) => entry.type === STEREO_VIEW);
	if (images.length < 2 && isMPO) {
		images = index.filter ((entry) => !isThumbnail (entry));
		if (images.length < 2) {
			// The two photos are far larger than any stray preview, so take the two biggest, in file order.
			images = scanForJPEGs (buffer).sort ((a, b) => b.size - a.size).slice (0, 2).sort ((a, b) => a.start - b.start);
		}
	}
	if (images.length < 2) {
		return null;
	}
	return images.slice (0, 2).map (({ start, size }) =>
		new Blob ([new Uint8Array (buffer, start, size)], { type: "image/jpeg" }));
}
