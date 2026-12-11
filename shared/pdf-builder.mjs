/**
 * Builds a valid multi-page PDF 1.4 binary from JPEG-encoded page images
 * using DCTDecode XObjects with zero external dependencies.
 */
export function buildPdfFromJpegPages(pages) {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error('At least one page is required to build a PDF.');
  }

  const encoder = new TextEncoder();
  const chunks = [];
  let byteLength = 0;

  const pushBytes = (bytes) => {
    chunks.push(bytes);
    byteLength += bytes.length;
  };

  const pushText = (text) => {
    pushBytes(encoder.encode(text));
  };

  pushText('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const offsets = [0]; // object 0 unused
  const objectCount = 2 + pages.length * 3;
  // Object 1: Catalog
  // Object 2: Pages
  // For page i (0..N-1):
  //   pageObjId = 3 + i * 3
  //   contentObjId = 4 + i * 3
  //   imageObjId = 5 + i * 3

  const beginObject = (id) => {
    offsets[id] = byteLength;
    pushText(`${id} 0 obj\n`);
  };

  const endObject = () => {
    pushText('endobj\n');
  };

  beginObject(1);
  pushText('<< /Type /Catalog /Pages 2 0 R >>\n');
  endObject();

  const kidsRefs = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  beginObject(2);
  pushText(`<< /Type /Pages /Count ${pages.length} /Kids [ ${kidsRefs} ] >>\n`);
  endObject();

  pages.forEach((page, i) => {
    const pageObjId = 3 + i * 3;
    const contentObjId = 4 + i * 3;
    const imageObjId = 5 + i * 3;

    const pxW = Math.max(1, Math.round(Number(page.width) || 1654));
    const pxH = Math.max(1, Math.round(Number(page.height) || 2339));
    // Standard 595pt width for portrait/standard pages, proportional height
    const ptWidth = 595.28;
    const ptHeight = Math.round((ptWidth * (pxH / pxW)) * 100) / 100;

    const imgBytes =
      page.jpegBytes instanceof Uint8Array
        ? page.jpegBytes
        : new Uint8Array(page.jpegBytes);

    beginObject(pageObjId);
    pushText(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptWidth} ${ptHeight}] /Resources << /XObject << /Im0 ${imageObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\n`
    );
    endObject();

    const streamContent = `q\n${ptWidth} 0 0 ${ptHeight} 0 0 cm\n/Im0 Do\nQ\n`;
    beginObject(contentObjId);
    pushText(`<< /Length ${streamContent.length} >>\nstream\n${streamContent}endstream\n`);
    endObject();

    beginObject(imageObjId);
    pushText(
      `<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${imgBytes.length} >>\nstream\n`
    );
    pushBytes(imgBytes);
    pushText('\nendstream\n');
    endObject();
  });

  const xrefOffset = byteLength;
  pushText(`xref\n0 ${objectCount + 1}\n`);
  pushText('0000000000 65535 f \n');
  for (let id = 1; id <= objectCount; id += 1) {
    const padded = String(offsets[id]).padStart(10, '0');
    pushText(`${padded} 00000 n \n`);
  }

  pushText(`trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const output = new Uint8Array(byteLength);
  let cursor = 0;
  for (const chunk of chunks) {
    output.set(chunk, cursor);
    cursor += chunk.length;
  }
  return output;
}
